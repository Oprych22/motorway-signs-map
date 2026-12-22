import { Match, Template } from 'aws-cdk-lib/assertions';
import { describe, expect, test } from 'vitest';
import { production, staging, type EnvConfig } from '../../infra/config.ts';
import { DataStack } from '../../infra/data-stack.ts';
import { PipelineStack } from '../../infra/pipeline-stack.ts';
import { SiteStack } from '../../infra/site-stack.ts';
import { SourcesStack } from '../../infra/sources-stack.ts';
import { expectTagged, statementsOf, testApp } from './helpers.ts';

function build(config: EnvConfig) {
  const app = testApp({ synthOnly: 'true' });
  const data = new DataStack(app, config);
  const site = config.site ? new SiteStack(app, config, config.site) : undefined;
  const { alerts } = new PipelineStack(app, config, { data, siteBucket: site?.bucket, alertEmail: 'a@example.com' });
  return Template.fromStack(new SourcesStack(app, config, { data, alerts, siteBucket: site?.bucket }));
}

const s = build(staging);
/** An environment without a website: production was one until 2026-12-18. */
const p = build({ ...production, site: null });

describe('issues reader in staging', () => {
  test('the sources table has a stream of new images', () => {
    s.hasResourceProperties('AWS::DynamoDB::Table', { StreamSpecification: { StreamViewType: 'NEW_IMAGE' } });
  });

  test('a pipe sends changes to events, and nothing else, from the stream to the queue', () => {
    s.hasResourceProperties('AWS::Pipes::Pipe', {
      Name: 'motorway-signs-staging-issues',
      Source: { 'Fn::GetAtt': [Match.stringLikeRegexp('^SourcesTable'), 'StreamArn'] },
      Target: { 'Fn::GetAtt': [Match.stringLikeRegexp('^IssuesQueue'), 'Arn'] },
      SourceParameters: {
        DynamoDBStreamParameters: { StartingPosition: 'LATEST', MaximumBatchingWindowInSeconds: 30, MaximumRetryAttempts: 3 },
        FilterCriteria: { Filters: [{ Pattern: JSON.stringify({ dynamodb: { Keys: { sk: { S: [{ prefix: 'EVENT#' }] } } } }) }] },
      },
    });
  });

  test('the pipe may read the stream and send to the queue, nothing more', () => {
    const own = statementsOf(s, 'IssuesPipeRole');
    expect(own.flatMap(st => st.actions).sort()).toEqual([
      'dynamodb:DescribeStream', 'dynamodb:GetRecords', 'dynamodb:GetShardIterator', 'dynamodb:ListStreams', 'sqs:SendMessage',
    ]);
  });

  test('a schedule puts a message on the queue every 5 minutes', () => {
    s.hasResourceProperties('AWS::Scheduler::Schedule', {
      Name: 'motorway-signs-staging-issues',
      ScheduleExpression: 'rate(5 minutes)',
      Target: Match.objectLike({ Arn: { 'Fn::GetAtt': [Match.stringLikeRegexp('^IssuesQueue'), 'Arn'] } }),
    });
  });

  test('the queue gives up after 3 tries to a dead-letter queue kept 14 days; both encrypted, SSL only', () => {
    s.hasResourceProperties('AWS::SQS::Queue', {
      QueueName: 'motorway-signs-staging-issues', VisibilityTimeout: 300, SqsManagedSseEnabled: true,
      RedrivePolicy: { maxReceiveCount: 3, deadLetterTargetArn: { 'Fn::GetAtt': [Match.stringLikeRegexp('^IssuesDeadLetters'), 'Arn'] } },
    });
    s.hasResourceProperties('AWS::SQS::Queue', {
      QueueName: 'motorway-signs-staging-issues-dead', MessageRetentionPeriod: 14 * 24 * 3600, SqsManagedSseEnabled: true,
    });
    const sslOnly = Object.values(s.findResources('AWS::SQS::QueuePolicy'))
      .flatMap(q => q.Properties.PolicyDocument.Statement)
      .filter((st: any) => st.Effect === 'Deny' && st.Condition?.Bool?.['aws:SecureTransport'] === 'false');
    expect(sslOnly).toHaveLength(2);
  });

  test('the reader: batches of 10, at most 2 at once, 50 s, with its settings', () => {
    s.hasResourceProperties('AWS::Lambda::Function', {
      FunctionName: 'motorway-signs-staging-issues', Runtime: 'nodejs24.x', Architectures: ['arm64'], Timeout: 50,
      Environment: { Variables: {
        ENVIRONMENT: 'staging', SITE_BUCKET: Match.anyValue(), RAW_BUCKET: Match.anyValue(), SOURCES_TABLE: Match.anyValue(),
        CLOSURES_REPLAY_OF: '2026-12-15',
      } },
    });
    s.hasResourceProperties('AWS::Lambda::EventSourceMapping', {
      EventSourceArn: { 'Fn::GetAtt': [Match.stringLikeRegexp('^IssuesQueue'), 'Arn'] },
      BatchSize: 10, ScalingConfig: { MaximumConcurrency: 2 },
    });
  });

  test('the reader may read the store, the weather and its outline cache, and write issues.json only', () => {
    const own = statementsOf(s, 'IssuesReaderRole').filter(st => !st.actions.every(a => a.startsWith('logs:') || a.startsWith('sqs:')));
    expect(own).toEqual(expect.arrayContaining([
      { effect: 'Allow', actions: ['dynamodb:GetItem', 'dynamodb:Query'], resources: [expect.stringMatching(/SourcesTable/)] },
      {
        effect: 'Allow', actions: ['s3:ListBucket'], resources: [expect.stringMatching(/RawBucket/)],
        condition: { StringLike: { 's3:prefix': ['raw/weather/*', 'cache/flood-areas/*'] } },
      },
      { effect: 'Allow', actions: ['s3:GetObject'], resources: [expect.stringMatching(/RawBucket.*\/raw\/weather\/\*$/)] },
      { effect: 'Allow', actions: ['s3:GetObject', 's3:PutObject'], resources: [expect.stringMatching(/RawBucket.*\/cache\/flood-areas\/\*$/)] },
      { effect: 'Allow', actions: ['s3:PutObject'], resources: [expect.stringMatching(/SiteBucket.*\/live\/issues\.json$/)] },
    ]));
    expect(own).toHaveLength(5);
  });

  test('alarms on dead letters and on reader errors, to the alerts topic, with the all-clear too', () => {
    s.hasResourceProperties('AWS::CloudWatch::Alarm', {
      AlarmName: 'motorway-signs-staging-issues-dead-letters', MetricName: 'ApproximateNumberOfMessagesVisible',
      Threshold: 1, ComparisonOperator: 'GreaterThanOrEqualToThreshold', Period: 300, ActionsEnabled: true,
      AlarmActions: [Match.anyValue()], OKActions: [Match.anyValue()],
    });
    s.hasResourceProperties('AWS::CloudWatch::Alarm', {
      AlarmName: 'motorway-signs-staging-issues-errors', MetricName: 'Errors',
      Threshold: 3, ComparisonOperator: 'GreaterThanOrEqualToThreshold', Period: 1800, ActionsEnabled: true,
      AlarmActions: [Match.anyValue()], OKActions: [Match.anyValue()],
    });
  });

  test('everything is tagged', () => {
    expectTagged(s, 'staging');
  });
});

test('an environment with no site has no stream, pipe, queue, schedule or reader', () => {
  const [table] = Object.values(p.findResources('AWS::DynamoDB::Table'));
  expect(table!['Properties'].StreamSpecification).toBeUndefined();
  for (const type of ['AWS::Pipes::Pipe', 'AWS::SQS::Queue']) expect(Object.keys(p.findResources(type))).toEqual([]);
  p.resourcePropertiesCountIs('AWS::Scheduler::Schedule', { Name: 'motorway-signs-production-issues' }, 0);
  p.resourcePropertiesCountIs('AWS::Lambda::Function', { FunctionName: 'motorway-signs-production-issues' }, 0);
});
