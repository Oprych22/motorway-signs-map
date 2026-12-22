import { Stack } from 'aws-cdk-lib';
import { Template } from 'aws-cdk-lib/assertions';
import { expect, test } from 'vitest';
import { lambda } from '../../infra/lambda.ts';
import { statementsOf, testApp } from './helpers.ts';

test('makes a Lambda that may write its own log and nothing else', () => {
  const stack = new Stack(testApp(), 'stack');
  lambda(stack, 'Collector', 'a-name', 'collect.ts', { SETTING: 'b' });
  const template = Template.fromStack(stack);

  template.hasResourceProperties('AWS::Lambda::Function', {
    FunctionName: 'a-name', Runtime: 'nodejs24.x', Architectures: ['arm64'], MemorySize: 1024, Timeout: 50,
    Environment: { Variables: { SETTING: 'b', NODE_OPTIONS: '--enable-source-maps' } },
  });
  template.hasResourceProperties('AWS::Lambda::EventInvokeConfig', { MaximumRetryAttempts: 0 });
  template.hasResource('AWS::Logs::LogGroup', {
    DeletionPolicy: 'Delete', Properties: { LogGroupName: '/aws/lambda/a-name', RetentionInDays: 14 },
  });
  expect(statementsOf(template, 'CollectorRole')).toEqual([{
    effect: 'Allow', actions: ['logs:CreateLogStream', 'logs:PutLogEvents'],
    resources: [expect.stringMatching(/^<CollectorLogs.*\.Arn>$/)],
  }]);
});
