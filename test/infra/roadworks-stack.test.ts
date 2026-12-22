import { Match, Template } from 'aws-cdk-lib/assertions';
import { expect, test } from 'vitest';
import { staging } from '../../infra/config.ts';
import { DataStack } from '../../infra/data-stack.ts';
import { PipelineStack } from '../../infra/pipeline-stack.ts';
import { RoadworksStack } from '../../infra/roadworks-stack.ts';
import { SiteStack } from '../../infra/site-stack.ts';
import { expectTagged, statementsOf, testApp } from './helpers.ts';

const app = testApp({ synthOnly: 'true' });
const data = new DataStack(app, staging);
const site = new SiteStack(app, staging, staging.site!);
const { alerts } = new PipelineStack(app, staging, { data, siteBucket: site.bucket, alertEmail: 'a@example.com' });
const t = Template.fromStack(new RoadworksStack(app, staging, { siteBucket: site.bucket, alerts }));
const own = (role: string) => statementsOf(t, role).filter(s => !s.actions.every(a => a.startsWith('logs:')));

test('the receiver has an open address and a share of its own, and may only put messages on the queue', () => {
  t.hasResourceProperties('AWS::Lambda::Url', { AuthType: 'NONE' });
  t.hasResourceProperties('AWS::Lambda::Function', { FunctionName: 'motorway-signs-staging-roadworks-receive', ReservedConcurrentExecutions: 20, Timeout: 14 });
  expect(own('ReceiveRole')).toEqual([{ effect: 'Allow', actions: ['sqs:SendMessage'], resources: [expect.stringMatching(/^<Queue/)] }]);
  t.hasOutput('ReceiverUrl', {});
});

test('the store reads the queue in batches, hands back only what failed, and may only put items', () => {
  t.hasResourceProperties('AWS::Lambda::EventSourceMapping', {
    BatchSize: 100, MaximumBatchingWindowInSeconds: 30, ScalingConfig: { MaximumConcurrency: 2 }, FunctionResponseTypes: ['ReportBatchItemFailures'],
  });
  expect(own('StoreRole').filter(s => !s.actions[0]!.startsWith('sqs:'))).toEqual([
    { effect: 'Allow', actions: ['dynamodb:PutItem'], resources: [expect.stringMatching(/^<Table[^/]*>$/)] },
  ]);
});

test('the publisher reads the works that go on, and writes only their files', () => {
  expect(own('PublishRole')).toEqual([
    { effect: 'Allow', actions: ['dynamodb:GetItem'], resources: [expect.stringMatching(/^<Table[^/]*>$/)] },
    { effect: 'Allow', actions: ['dynamodb:Scan'], resources: [expect.stringMatching(/\/index\/going-on$/)] },
    { effect: 'Allow', actions: ['s3:GetObject', 's3:PutObject'], resources: [expect.stringMatching(/\/live\/roadworks\/\*$/)] },
    { effect: 'Allow', actions: ['s3:ListBucket'], resources: [expect.anything()] },
  ]);
  t.hasResourceProperties('AWS::Scheduler::Schedule', { Name: 'motorway-signs-staging-roadworks-publish', ScheduleExpression: 'cron(3/15 * * * ? *)' });
});

test('the table is kept, forgets ended works, and can be put back', () => {
  t.hasResource('AWS::DynamoDB::Table', {
    DeletionPolicy: 'Retain',
    Properties: { TimeToLiveSpecification: { AttributeName: 'expires', Enabled: true }, PointInTimeRecoverySpecification: { PointInTimeRecoveryEnabled: true } },
  });
});

test('messages that fail 3 times are kept 14 days', () => {
  t.hasResourceProperties('AWS::SQS::Queue', { QueueName: 'motorway-signs-staging-roadworks', RedrivePolicy: Match.objectLike({ maxReceiveCount: 3 }) });
  t.hasResourceProperties('AWS::SQS::Queue', { QueueName: 'motorway-signs-staging-roadworks-dead', MessageRetentionPeriod: 14 * 24 * 3600 });
});

test('three alarms tell when it breaks and when it works again', () => {
  const alarms = Object.values(t.findResources('AWS::CloudWatch::Alarm')).map(a => a['Properties']);
  expect(alarms.map(a => a.AlarmName).sort()).toEqual(['dead-letters', 'receive-errors', 'silent'].map(n => `motorway-signs-staging-roadworks-${n}`));
  for (const a of alarms) expect([a.AlarmActions.length, a.OKActions.length]).toEqual([1, 1]);
});

test('everything is tagged', () => { expectTagged(t, 'staging'); });
