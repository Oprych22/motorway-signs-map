import { Match, Template } from 'aws-cdk-lib/assertions';
import { describe, expect, test } from 'vitest';
import { production, staging, type EnvConfig } from '../../infra/config.ts';
import { DataStack } from '../../infra/data-stack.ts';
import { PipelineStack } from '../../infra/pipeline-stack.ts';
import { SiteStack } from '../../infra/site-stack.ts';
import { expectTagged, statementsOf, testApp } from './helpers.ts';

function build(config: EnvConfig) {
  const app = testApp({ synthOnly: 'true' });
  const site = config.site ? new SiteStack(app, config, config.site) : undefined;
  const stack = new PipelineStack(app, config, { data: new DataStack(app, config), siteBucket: site?.bucket, alertEmail: 'a@example.com' });
  return { stack, template: Template.fromStack(stack) };
}

const envs = { staging: build(staging), production: build(production) };
/** Production as it was until 2026-12-18: collection off, only floods and bank holidays. */
const productionOff = build({ ...production, scheduleEnabled: false, sources: ['floods', 'holidays'] });
const KEY_ARN = 'arn:aws:ssm:eu-north-1:<AWS::AccountId>:parameter/motorway-signs/production/nh-api-key';

const alarm = (env: keyof typeof envs, name: string) => {
  const found = envs[env].template.findResources('AWS::CloudWatch::Alarm', {
    Properties: { AlarmName: `motorway-signs-${env}-${name}` },
  });
  return Object.values(found)[0]?.Properties;
};

describe.each([staging, production])('collector in $name', config => {
  const { stack, template } = envs[config.name];

  test('runs on Node 24, arm64, 1024 MB, under a minute, without retries', () => {
    expect(stack.stackName).toBe(`motorway-signs-${config.name}-pipeline`);
    template.hasResourceProperties('AWS::Lambda::Function', {
      FunctionName: `motorway-signs-${config.name}-collector`,
      Runtime: 'nodejs24.x', Architectures: ['arm64'], MemorySize: 1024, Timeout: 50,
    });
    for (const config of Object.values(template.findResources('AWS::Lambda::EventInvokeConfig')))
      expect(config.Properties.MaximumRetryAttempts).toBe(0);
  });

  test('every Lambda has its own log group, kept 14 days', () => {
    const lambdas = Object.values(template.findResources('AWS::Lambda::Function'));
    const groups = Object.values(template.findResources('AWS::Logs::LogGroup'));
    expect(groups).toHaveLength(lambdas.length);
    for (const g of groups) expect(g.Properties.RetentionInDays).toBe(14);
    for (const l of lambdas) expect(l.Properties.LoggingConfig.LogGroup).toBeDefined();
  });

  test('schedule runs every minute only where collection is on', () => {
    template.hasResourceProperties('AWS::Scheduler::Schedule', {
      Name: `motorway-signs-${config.name}-collect`,
      ScheduleExpression: 'rate(1 minute)',
      State: config.scheduleEnabled ? 'ENABLED' : 'DISABLED',
      Target: { RetryPolicy: { MaximumRetryAttempts: 0 } },
    });
  });

  test('no role uses a managed policy, and no statement covers everything', () => {
    for (const role of Object.values(template.findResources('AWS::IAM::Role')))
      expect(role.Properties.ManagedPolicyArns).toBeUndefined();
    for (const role of ['CollectorRole', 'ContractRole'])
      for (const s of statementsOf(template, role)) {
        expect(s.resources).not.toContain('*');
        expect(s.actions.join()).not.toContain('*');
      }
  });

  test('errors in 3 of 5 minutes raise an alarm', () => {
    expect(alarm(config.name, 'collector-errors')).toMatchObject({
      Namespace: 'AWS/Lambda', MetricName: 'Errors', Statistic: 'Sum', Period: 60,
      Threshold: 1, ComparisonOperator: 'GreaterThanOrEqualToThreshold',
      EvaluationPeriods: 5, DatapointsToAlarm: 3, TreatMissingData: 'notBreaching',
    });
  });

  test('more than 15 stale daytime minutes, or no word from the collector, raises an alarm', () => {
    expect(alarm(config.name, 'stale')).toMatchObject({
      Namespace: 'MotorwaySigns', MetricName: 'DaytimeStaleMinutes', Statistic: 'Maximum',
      Dimensions: [{ Name: 'Environment', Value: config.name }],
      Threshold: 15, ComparisonOperator: 'GreaterThanThreshold',
      // While collection is off silence is normal. Already red at switch-on, it could never send an email.
      TreatMissingData: config.scheduleEnabled ? 'breaching' : 'notBreaching',
    });
  });

  test('alarms email when they start and when they clear; the nightly one only when it starts', () => {
    template.hasResourceProperties('AWS::SNS::Subscription', { Protocol: 'email', Endpoint: 'a@example.com' });
    for (const a of Object.values(template.findResources('AWS::CloudWatch::Alarm'))) {
      expect(a.Properties.AlarmActions).toHaveLength(1);
      // With one run a night, the alarm clears by itself minutes later. Nothing has been checked again by then.
      if (a.Properties.AlarmName.endsWith('contract-errors')) expect(a.Properties.OKActions).toBeUndefined();
      else expect(a.Properties.OKActions).toEqual(a.Properties.AlarmActions);
    }
  });

  test('the collector name is an output', () => {
    template.hasOutput('CollectorName', { Value: Match.anyValue() });
  });

  test('everything is tagged', () => { expectTagged(template, config.name); });
});

describe('what the collector may do', () => {
  const allowed = (env: keyof typeof envs, action: string) =>
    statementsOf(envs[env].template, 'CollectorRole').filter(s => s.actions.includes(action));

  test.each(['staging', 'production'] as const)('%s writes only raw files and live files, and uses only its own table', env => {
    const puts = allowed(env, 's3:PutObject');
    expect(puts).toHaveLength(1);
    expect(puts[0]!.resources).toEqual([
      expect.stringMatching(/RawBucket.*\/raw\/\*$/),
      expect.stringMatching(new RegExp(`${env}-site\\..*/live/\\*$`)),
    ]);
    // Nothing else there: no reading, listing or deleting.
    const onSite = statementsOf(envs[env].template, 'CollectorRole').filter(s => s.resources.some(r => r.includes('-site')));
    expect(onSite.flatMap(s => s.actions)).toEqual(['s3:PutObject']);
    const table = statementsOf(envs[env].template, 'CollectorRole').filter(s => s.actions.some(a => a.startsWith('dynamodb:')));
    expect(table).toHaveLength(1);
    expect(table[0]!.actions.toSorted()).toEqual(['dynamodb:BatchWriteItem', 'dynamodb:GetItem', 'dynamodb:PutItem', 'dynamodb:Scan']);
    expect(table[0]!.resources).toEqual([expect.stringMatching(/StateTable/)]);
  });

  test('production reads the one key parameter and nothing from S3', () => {
    expect(allowed('production', 'ssm:GetParameter').map(s => s.resources)).toEqual([[KEY_ARN]]);
    expect(allowed('production', 's3:GetObject')).toEqual([]);
    expect(allowed('production', 's3:ListBucket')).toEqual([]);
  });

  test('staging reads only seed/ and has no way to the key', () => {
    expect(allowed('staging', 's3:GetObject').map(s => s.resources)).toEqual([[expect.stringMatching(/RawBucket.*\/seed\/\*$/)]]);
    expect(allowed('staging', 's3:ListBucket').map(s => s.condition)).toEqual([{ StringLike: { 's3:prefix': 'seed/*' } }]);
    expect(JSON.stringify(envs.staging.template.toJSON())).not.toMatch(/ssm:|nh-api-key/);
  });
});

test('collector settings name the source of each environment', () => {
  const settings = (env: keyof typeof envs) => Object.values(envs[env].template.findResources('AWS::Lambda::Function', {
    Properties: { FunctionName: `motorway-signs-${env}-collector` },
  }))[0]!.Properties.Environment.Variables;
  expect(settings('staging')).toMatchObject({ ENVIRONMENT: 'staging', SOURCE: 'replay', REPLAY_PREFIX: 'seed/', SITE_BUCKET: expect.anything() });
  expect(settings('production')).toMatchObject({
    ENVIRONMENT: 'production', SOURCE: 'nh', NH_KEY_PARAM: '/motorway-signs/production/nh-api-key', SITE_BUCKET: expect.anything(),
  });
});

describe('nightly contract test', () => {
  test('exists in production only, at 03:00 UK time', () => {
    envs.production.template.hasResourceProperties('AWS::Scheduler::Schedule', {
      ScheduleExpression: 'cron(0 3 * * ? *)', ScheduleExpressionTimezone: 'Europe/London', State: 'ENABLED',
      Target: { RetryPolicy: { MaximumRetryAttempts: 0 } },
    });
    // The collector, the contract test, and the traffic reader that comes with the site.
    envs.production.template.resourceCountIs('AWS::Lambda::Function', 3);
    envs.staging.template.resourcePropertiesCountIs('AWS::Lambda::Function', { FunctionName: 'motorway-signs-staging-contract' }, 0);
    envs.staging.template.resourceCountIs('AWS::Scheduler::Schedule', 1);
  });

  test('the closures are checked by the same Lambda at 03:10, away from the minute of the signs', () => {
    const schedule = (name: string) => Object.values(envs.production.template.findResources('AWS::Scheduler::Schedule', {
      Properties: { Name: name },
    }))[0]!.Properties;
    const closures = schedule('motorway-signs-production-contract-closures');
    expect(closures).toMatchObject({
      ScheduleExpression: 'cron(10 3 * * ? *)', ScheduleExpressionTimezone: 'Europe/London', State: 'ENABLED',
      Target: { Input: '{"check":"closures"}', RetryPolicy: { MaximumRetryAttempts: 0 } },
    });
    expect(closures.Target.Arn).toEqual(schedule('motorway-signs-production-contract').Target.Arn);
    envs.production.template.resourceCountIs('AWS::Scheduler::Schedule', 4);
  });

  test('the speed limits at 03:20, only where they are collected, as that check never asks', () => {
    envs.production.template.hasResourceProperties('AWS::Scheduler::Schedule', {
      Name: 'motorway-signs-production-contract-limits', ScheduleExpression: 'cron(20 3 * * ? *)', ScheduleExpressionTimezone: 'Europe/London',
      Target: { Input: '{"check":"limits"}', RetryPolicy: { MaximumRetryAttempts: 0 } },
    });
    const names = Object.values(productionOff.template.findResources('AWS::Scheduler::Schedule')).map(s => s.Properties.Name as string);
    expect(names.filter(n => n.includes('limits'))).toEqual([]);
  });

  test('with collection off, can read the key and write its log, nothing else', () => {
    const statements = statementsOf(productionOff.template, 'ContractRole');
    expect(statements.flatMap(s => s.actions).toSorted()).toEqual(['logs:CreateLogStream', 'logs:PutLogEvents', 'ssm:GetParameter']);
    expect(statements.find(s => s.actions.includes('ssm:GetParameter'))!.resources).toEqual([KEY_ARN]);
  });

  describe('while production collects', () => {
    const settingsOf = (template: Template) => Object.values(template.findResources('AWS::Lambda::Function', {
      Properties: { FunctionName: 'motorway-signs-production-contract' },
    }))[0]!.Properties.Environment.Variables;
    const collecting = (sources: EnvConfig['sources']) => build({ ...production, scheduleEnabled: true, sources }).template;

    test('it reads the copies the collector kept, not National Highways', () => {
      const template = collecting(production.sources);
      expect(settingsOf(template)).toMatchObject({ READS_STORED: 'signs,closures,limits', RAW_BUCKET: expect.anything() });
      const reads = statementsOf(template, 'ContractRole').filter(st => /^s3:/.test(st.actions[0]!));
      // CDK may merge statements, so compare what is allowed, one line each.
      const allowed = reads.flatMap(st => st.actions.flatMap(action => st.resources.map(r =>
        `${action} ${r.replace(/^.*RawBucket[^/]*/, '')} ${st.condition?.StringLike['s3:prefix'] ?? ''}`.trim())));
      expect(allowed.toSorted()).toEqual([
        'raw/signs/', 'raw/closures-planned/', 'raw/closures-unplanned/', 'raw/speed-limits-planned/', 'raw/speed-limits-unplanned/',
      ].flatMap(prefix => [
        `s3:GetObject /${prefix}*`, `s3:ListBucket  ${prefix}*`,
      ]).toSorted());
    });

    test('closures and speed limits only once they are collected', () => {
      const template = collecting(['floods', 'holidays']);
      expect(settingsOf(template).READS_STORED).toBe('signs');
      expect(statementsOf(template, 'ContractRole').flatMap(st => st.resources).join(' ')).not.toMatch(/closures|limits/);
    });

    test('and none of it while collection is off', () => {
      expect(settingsOf(productionOff.template).READS_STORED).toBeUndefined();
    });
  });

  test('one failure raises an alarm', () => {
    expect(alarm('production', 'contract-errors')).toMatchObject({
      Namespace: 'AWS/Lambda', MetricName: 'Errors', Threshold: 1, EvaluationPeriods: 1, TreatMissingData: 'notBreaching',
    });
    expect(alarm('production', 'contract-errors')!.AlarmDescription).toMatch(/signs at 03:00.*closures at 03:10.*limits at 03:20.*log/);
    expect(alarm('staging', 'contract-errors')).toBeUndefined();
  });
});

test('alarms stay quiet while collection is off, except the contract alarm', () => {
  const on = (env: keyof typeof envs, name: string) => alarm(env, name)!.ActionsEnabled;
  expect([on('staging', 'collector-errors'), on('staging', 'stale')]).toEqual([true, true]);
  expect([on('production', 'collector-errors'), on('production', 'stale')]).toEqual([true, true]);
  const offAlarm = (name: string) => Object.values(productionOff.template.findResources('AWS::CloudWatch::Alarm', {
    Properties: { AlarmName: `motorway-signs-production-${name}` },
  }))[0]!.Properties.ActionsEnabled;
  expect([offAlarm('collector-errors'), offAlarm('stale'), offAlarm('contract-errors')]).toEqual([false, false, true]);
});
