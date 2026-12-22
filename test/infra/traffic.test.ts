import { Match, Template } from 'aws-cdk-lib/assertions';
import { describe, expect, test } from 'vitest';
import { production, staging, type EnvConfig } from '../../infra/config.ts';
import { DataStack } from '../../infra/data-stack.ts';
import { copyFiles } from '../../infra/lambda.ts';
import { PipelineStack } from '../../infra/pipeline-stack.ts';
import { SiteStack } from '../../infra/site-stack.ts';
import { expectTagged, statementsOf, testApp } from './helpers.ts';

function build(config: EnvConfig) {
  const app = testApp({ synthOnly: 'true' });
  const site = config.site ? new SiteStack(app, config, config.site) : undefined;
  const stack = new PipelineStack(app, config, { data: new DataStack(app, config), siteBucket: site?.bucket, alertEmail: 'a@example.com' });
  return { template: Template.fromStack(stack), site: site && Template.fromStack(site) };
}

const s = build(staging);
/** An environment without a website: production was one until 2026-12-18. */
const p = build({ ...production, site: null });

describe('traffic reader in staging', () => {
  test('an EventBridge rule sends new live/latest.json objects to the queue', () => {
    s.template.hasResourceProperties('AWS::Events::Rule', {
      Name: 'motorway-signs-staging-traffic',
      EventPattern: {
        source: ['aws.s3'], 'detail-type': ['Object Created'],
        detail: { bucket: { name: [Match.anyValue()] }, object: { key: ['live/latest.json'] } },
      },
      Targets: [Match.objectLike({ Arn: { 'Fn::GetAtt': [Match.stringLikeRegexp('^TrafficQueue'), 'Arn'] } })],
    });
  });

  test('the queue gives up after 3 tries to a dead-letter queue kept 14 days; both encrypted', () => {
    s.template.hasResourceProperties('AWS::SQS::Queue', {
      QueueName: 'motorway-signs-staging-traffic', VisibilityTimeout: 300, SqsManagedSseEnabled: true,
      RedrivePolicy: { maxReceiveCount: 3, deadLetterTargetArn: { 'Fn::GetAtt': [Match.stringLikeRegexp('^TrafficDeadLetters'), 'Arn'] } },
    });
    s.template.hasResourceProperties('AWS::SQS::Queue', {
      QueueName: 'motorway-signs-staging-traffic-dead', MessageRetentionPeriod: 14 * 24 * 3600, SqsManagedSseEnabled: true,
    });
  });

  test('the reader takes batches of 10, at most 2 at once, all or nothing', () => {
    s.template.hasResourceProperties('AWS::Lambda::Function', {
      FunctionName: 'motorway-signs-staging-traffic', Runtime: 'nodejs24.x', Architectures: ['arm64'],
      Environment: { Variables: Match.objectLike({ ENVIRONMENT: 'staging', SITE_BUCKET: Match.anyValue() }) },
    });
    s.template.hasResourceProperties('AWS::Lambda::EventSourceMapping', {
      BatchSize: 10, ScalingConfig: { MaximumConcurrency: 2 }, FunctionResponseTypes: Match.absent(),
    });
  });

  test('the reader may read the live files it needs and write traffic.json only', () => {
    const own = statementsOf(s.template, 'TrafficReaderRole').filter(st => st.actions.some(a => a.startsWith('s3:')));
    expect(own).toEqual(expect.arrayContaining([
      { effect: 'Allow', actions: ['s3:GetObject'], resources: [expect.stringMatching(/\/live\/latest\.json$/), expect.stringMatching(/\/live\/signs-\*$/), expect.stringMatching(/\/live\/traffic\.json$/)] },
      { effect: 'Allow', actions: ['s3:PutObject'], resources: [expect.stringMatching(/\/live\/traffic\.json$/)] },
      // Without a condition: S3's check on a GetObject of a missing key carries no prefix, so one would refuse it.
      { effect: 'Allow', actions: ['s3:ListBucket'], resources: [expect.stringMatching(/SiteBucket/)] },
    ]));
    expect(own).toHaveLength(3);
    expect(own.flatMap(st => st.resources).every(r => r.includes('SiteBucket'))).toBe(true);
  });

  test('alarms on dead letters and on reader errors, to the alerts topic', () => {
    s.template.hasResourceProperties('AWS::CloudWatch::Alarm', {
      AlarmName: 'motorway-signs-staging-traffic-dead-letters', MetricName: 'ApproximateNumberOfMessagesVisible',
      Threshold: 1, ComparisonOperator: 'GreaterThanOrEqualToThreshold', Period: 300, ActionsEnabled: true,
      AlarmActions: [{ Ref: Match.stringLikeRegexp('^Alerts') }],
    });
    s.template.hasResourceProperties('AWS::CloudWatch::Alarm', {
      AlarmName: 'motorway-signs-staging-traffic-errors', MetricName: 'Errors',
      Threshold: 3, ComparisonOperator: 'GreaterThanOrEqualToThreshold', Period: 900, ActionsEnabled: true,
      AlarmActions: [{ Ref: Match.stringLikeRegexp('^Alerts') }],
    });
  });

  test('everything is tagged', () => {
    expectTagged(s.template, 'staging');
  });

  test('the site bucket sends its events to EventBridge, without a helper Lambda', () => {
    s.site!.hasResourceProperties('AWS::S3::Bucket', { NotificationConfiguration: { EventBridgeConfiguration: { EventBridgeEnabled: true } } });
    expect(Object.keys(s.site!.findResources('Custom::S3BucketNotifications'))).toEqual([]);
  });
});

test('an environment with no site has no queue, rule or reader', () => {
  expect(Object.keys(p.template.findResources('AWS::SQS::Queue'))).toEqual([]);
  expect(Object.keys(p.template.findResources('AWS::Events::Rule'))).toEqual([]);
  p.template.resourcePropertiesCountIs('AWS::Lambda::Function', { FunctionName: 'motorway-signs-production-traffic' }, 0);
});

test('copyFiles copies files into the bundle after bundling', () => {
  const hooks = copyFiles(['/repo/data/network.json.gz']);
  expect(hooks.afterBundling('/in', '/out')).toEqual(['cp "/repo/data/network.json.gz" "/out/"']);
  expect(hooks.beforeBundling('/in', '/out')).toEqual([]);
  expect(hooks.beforeInstall('/in', '/out')).toEqual([]);
});
