import { Match, Template } from 'aws-cdk-lib/assertions';
import { describe, expect, test } from 'vitest';
import { production, staging, type EnvConfig } from '../../infra/config.ts';
import { DataStack } from '../../infra/data-stack.ts';
import { PipelineStack } from '../../infra/pipeline-stack.ts';
import { SourcesStack } from '../../infra/sources-stack.ts';
import { SOURCE_NAMES } from '../../src/events/registry.ts';
import { expectTagged, statementsOf, testApp } from './helpers.ts';

function build(config: EnvConfig) {
  const app = testApp();
  const data = new DataStack(app, config);
  const { alerts } = new PipelineStack(app, config, { data, alertEmail: 'a@example.com' });
  const stack = new SourcesStack(app, config, { data, alerts });
  return { stack, template: Template.fromStack(stack) };
}

/** Production as it will be once everything is switched on. */
const allOn: EnvConfig = { ...production, sources: SOURCE_NAMES, scheduleEnabled: true };
const envs = { staging: build(staging), production: build(allOn) };
const ENVS = ['staging', 'production'] as const;
type Env = typeof ENVS[number];

const byName = (template: Template, type: string, key: string): Record<string, any> => Object.fromEntries(
  Object.values(template.findResources(type)).map(r => [r.Properties[key], r.Properties]));
const lambdas = (template: Template) => byName(template, 'AWS::Lambda::Function', 'FunctionName');
const schedules = (template: Template) => byName(template, 'AWS::Scheduler::Schedule', 'Name');
const role = (name: string) => `${name.split('-').map(w => w[0]!.toUpperCase() + w.slice(1)).join('')}Role`;
/** What a Lambda may do apart from writing its log. */
const allowed = (env: Env, name: string) => statementsOf(envs[env].template, role(name))
  .filter(s => !s.actions.every(a => a.startsWith('logs:')));

test('production as shipped runs closures, speed limits, floods, bank holidays and their checker; only the first two read the key', () => {
  const { stack, template } = build(production);
  expect(stack.stackName).toBe('motorway-signs-production-sources');
  const expected = ['check', 'closures-planned', 'closures-unplanned', 'floods', 'holidays', 'speed-limits-planned', 'speed-limits-unplanned']
    .map(n => `motorway-signs-production-source-${n}`);
  expect(Object.keys(lambdas(template)).sort()).toEqual(expected);
  expect(Object.keys(schedules(template)).sort()).toEqual(expected);
  template.resourceCountIs('AWS::CloudWatch::Alarm', 1);
  const withKey = Object.entries(lambdas(template)).filter(([, l]) => l.Environment.Variables.NH_KEY_PARAM).map(([n]) => n);
  expect(withKey.sort()).toEqual(expected.filter(n => /closures|speed-limits/.test(n)));
});

test('production with collection off has no closures and no key', () => {
  const { template } = build({ ...production, scheduleEnabled: false, sources: ['floods', 'holidays'] });
  expect(Object.keys(lambdas(template)).sort()).toEqual(['check', 'floods', 'holidays'].map(n => `motorway-signs-production-source-${n}`));
  expect(JSON.stringify(template.toJSON())).not.toContain('nh-api-key');
});

test('without any source there is the table and nothing else', () => {
  const { template } = build({ ...production, sources: [] });
  expect(Object.values(template.toJSON().Resources).map((r: any) => r.Type)).toEqual(['AWS::DynamoDB::Table']);
});

describe.each(ENVS)('the table in %s', env => {
  test('is on demand, recoverable and retained', () => {
    envs[env].template.hasResource('AWS::DynamoDB::Table', {
      DeletionPolicy: 'Retain',
      UpdateReplacePolicy: 'Retain',
      Properties: {
        TableName: `motorway-signs-${env}-sources`,
        KeySchema: [{ AttributeName: 'pk', KeyType: 'HASH' }, { AttributeName: 'sk', KeyType: 'RANGE' }],
        AttributeDefinitions: [{ AttributeName: 'pk', AttributeType: 'S' }, { AttributeName: 'sk', AttributeType: 'S' }],
        BillingMode: 'PAY_PER_REQUEST',
        PointInTimeRecoverySpecification: { PointInTimeRecoveryEnabled: true },
      },
    });
  });
});

test('production closures need both their names in the list and the signs switched on', () => {
  const made = (over: Partial<EnvConfig>) => {
    const functions = lambdas(build({ ...production, scheduleEnabled: false, ...over }).template);
    const prefix = 'motorway-signs-production-source-';
    const checked = functions[`${prefix}check`]?.Environment.Variables.SOURCES;
    return { functions: Object.keys(functions).map(n => n.replace(prefix, '')).sort(), checked };
  };
  expect(made({ sources: ['closures-planned', 'closures-unplanned', 'floods'] }))
    .toEqual({ functions: ['check', 'floods'], checked: 'floods' });
  expect(made({ sources: ['floods'], scheduleEnabled: true })).toEqual({ functions: ['check', 'floods'], checked: 'floods' });
  expect(made({ sources: ['closures-planned', 'floods'], scheduleEnabled: true }))
    .toEqual({ functions: ['check', 'closures-planned', 'floods'], checked: 'closures-planned,floods' });
  // Named but held back, and nothing else: no checker that would wait for them either.
  expect(made({ sources: ['closures-planned'] })).toEqual({ functions: [], checked: undefined });
});

describe.each(ENVS)('schedules in %s', env => {
  test('match the plan, in UTC, without retries', () => {
    const all = schedules(envs[env].template);
    expect(Object.fromEntries(Object.entries(all).map(([n, s]) => [n, s.ScheduleExpression]))).toEqual(Object.fromEntries(
      Object.entries({
        'closures-unplanned': 'cron(1/2 * * * ? *)',
        'closures-planned': 'cron(30 * * * ? *)',
        'speed-limits-unplanned': 'cron(0,2,4,6,8,10,12,14,16,18,20,22,24,26,28,32,34,36,38,40,42,46,48,50,52,54,56,58 * * * ? *)',
        'speed-limits-planned': 'cron(44 * * * ? *)',
        weather: env === 'production' ? 'cron(7/30 * * * ? *)' : 'cron(7 0/3 * * ? *)',
        warnings: 'cron(0/10 * * * ? *)',
        floods: 'cron(0/15 * * * ? *)',
        tfl: 'cron(0/5 * * * ? *)',
        holidays: 'cron(0 4 * * ? *)',
        check: 'cron(7/15 * * * ? *)',
      }).map(([n, s]) => [`motorway-signs-${env}-source-${n}`, s])));
    for (const s of Object.values(all)) {
      expect(s.State).toBe('ENABLED');
      expect(s.ScheduleExpressionTimezone).toBe('Etc/UTC');
      expect(s.Target.RetryPolicy.MaximumRetryAttempts).toBe(0);
    }
  });

  test('each starts the Lambda of the same name', () => {
    const { template } = envs[env];
    const functions = template.findResources('AWS::Lambda::Function');
    for (const [name, s] of Object.entries(schedules(template)))
      expect(functions[s.Target.Arn['Fn::GetAtt'][0]]!.Properties.FunctionName).toBe(name);
  });
});

describe.each(ENVS)('the Lambdas in %s', env => {
  const { template } = envs[env];

  test('run under a minute, without retries, and keep their logs 14 days', () => {
    expect(Object.keys(lambdas(template))).toHaveLength(10);
    for (const l of Object.values(lambdas(template))) {
      expect(l.Timeout).toBe(50);
      expect(l.LoggingConfig.LogGroup).toBeDefined();
    }
    const groups = Object.values(template.findResources('AWS::Logs::LogGroup'));
    expect(groups).toHaveLength(10);
    for (const g of groups) expect(g.Properties.RetentionInDays).toBe(14);
    const invokes = Object.values(template.findResources('AWS::Lambda::EventInvokeConfig'));
    expect(invokes).toHaveLength(10);
    for (const i of invokes) expect(i.Properties.MaximumRetryAttempts).toBe(0);
  });

  test.each(SOURCE_NAMES)('%s drops a start that has waited over a minute, in the scheduler or in the Lambda queue', name => {
    const full = `motorway-signs-${env}-source-${name}`;
    const invoke = Object.values(template.findResources('AWS::Lambda::EventInvokeConfig'))
      .find(i => i.Properties.FunctionName.Ref === Object.entries(template.findResources('AWS::Lambda::Function'))
        .find(([, l]) => l.Properties.FunctionName === full)![0]);
    expect(invoke!.Properties.MaximumEventAgeInSeconds).toBe(60);
    expect(schedules(template)[full].Target.RetryPolicy.MaximumEventAgeInSeconds).toBe(60);
  });

  test.each(SOURCE_NAMES)('%s writes only its own raw files and the sources table', name => {
    const writes = allowed(env, name).filter(s => s.actions.some(a => !/^(s3:(Get|List)|ssm:)/.test(a)));
    expect(writes).toEqual([
      { effect: 'Allow', actions: ['s3:PutObject'], resources: [expect.stringMatching(new RegExp(`RawBucket.*/raw/${name}/\\*$`))] },
      {
        effect: 'Allow', actions: [
          'dynamodb:BatchWriteItem',
          // To keep count of the calls to National Highways, where they are made.
          ...(env === 'production' && /^(closures|speed-limits)-/.test(name) ? ['dynamodb:GetItem'] : []),
          'dynamodb:PutItem', 'dynamodb:Query',
        ],
        resources: [expect.stringMatching(/^<SourcesTable.*\.Arn>$/)],
      },
    ]);
    expect(lambdas(template)[`motorway-signs-${env}-source-${name}`].Environment.Variables).toMatchObject({
      SOURCE_NAME: name, RAW_BUCKET: expect.anything(), SOURCES_TABLE: { Ref: expect.stringMatching(/^SourcesTable/) },
    });
  });

  test('the checker only reads the table, and expects every source', () => {
    expect(allowed(env, 'check')).toEqual([
      { effect: 'Allow', actions: ['dynamodb:GetItem'], resources: [expect.stringMatching(/^<SourcesTable.*\.Arn>$/)] },
    ]);
    expect(lambdas(template)[`motorway-signs-${env}-source-check`].Environment.Variables).toMatchObject({
      ENVIRONMENT: env, SOURCES: SOURCE_NAMES.join(','),
    });
  });

  test('no role uses a managed policy, and no statement covers everything', () => {
    for (const r of Object.values(template.findResources('AWS::IAM::Role')))
      expect(r.Properties.ManagedPolicyArns).toBeUndefined();
    for (const p of Object.values(template.findResources('AWS::IAM::Policy')))
      for (const s of p.Properties.PolicyDocument.Statement) {
        expect([s.Resource].flat()).not.toContain('*');
        expect([s.Action].flat().join()).not.toContain('*');
      }
  });

  test('everything is tagged', () => { expectTagged(template, env); });
});

describe('who may reach National Highways', () => {
  const reading = (env: Env, pattern: RegExp) =>
    SOURCE_NAMES.filter(n => allowed(env, n).some(s => s.actions.some(a => pattern.test(a))));

  const FROM_NH = ['closures-unplanned', 'closures-planned', 'speed-limits-unplanned', 'speed-limits-planned'] as const;

  test('in production only the closures and speed limits read the one key parameter, and nothing reads S3', () => {
    expect(reading('production', /^ssm:/)).toEqual(FROM_NH);
    expect(reading('production', /^s3:(Get|List)/)).toEqual([]);
    for (const name of FROM_NH) {
      expect(allowed('production', name)).toContainEqual({
        effect: 'Allow', actions: ['ssm:GetParameter'],
        resources: ['arn:aws:ssm:eu-north-1:<AWS::AccountId>:parameter/motorway-signs/production/nh-api-key'],
      });
      expect(lambdas(envs.production.template)[`motorway-signs-production-source-${name}`].Environment.Variables)
        .toMatchObject({ SOURCE: 'nh', NH_KEY_PARAM: '/motorway-signs/production/nh-api-key' });
    }
    const withKey = Object.entries(lambdas(envs.production.template)).filter(([, l]) => l.Environment.Variables.NH_KEY_PARAM);
    expect(withKey).toHaveLength(4);
  });

  test('staging has no way to the key; its closures and speed limits read only their own captures', () => {
    expect(JSON.stringify(envs.staging.template.toJSON())).not.toMatch(/ssm:|nh-api-key|NH_KEY/);
    expect(reading('staging', /^s3:(Get|List)/)).toEqual(FROM_NH);
    for (const name of FROM_NH) {
      const prefix = `seed-${name.replace('speed-', '').replace('-', '/')}/`;
      const reads = allowed('staging', name).filter(s => /^s3:(Get|List)/.test(s.actions[0]!));
      expect(reads).toEqual([
        { effect: 'Allow', actions: ['s3:GetObject'], resources: [expect.stringMatching(new RegExp(`RawBucket.*/${prefix}\\*$`))] },
        {
          effect: 'Allow', actions: ['s3:ListBucket'], resources: [expect.stringMatching(/RawBucket[^/]*$/)],
          condition: { StringLike: { 's3:prefix': `${prefix}*` } },
        },
      ]);
      expect(lambdas(envs.staging.template)[`motorway-signs-staging-source-${name}`].Environment.Variables)
        .toMatchObject({ SOURCE: 'replay', REPLAY_PREFIX: prefix });
    }
  });
});

test.each(ENVS)('the one alarm in %s fires when the checker fails or is silent for half an hour', env => {
  const { template } = envs[env];
  template.resourceCountIs('AWS::CloudWatch::Alarm', 1);
  template.resourceCountIs('AWS::SNS::Topic', 0);
  template.hasResourceProperties('AWS::CloudWatch::Alarm', {
    AlarmName: `motorway-signs-${env}-sources-late`,
    Namespace: 'AWS/Lambda', MetricName: 'Errors', Statistic: 'Sum', Period: 900,
    Dimensions: [{ Name: 'FunctionName', Value: { Ref: Match.stringLikeRegexp('^Check') } }],
    Threshold: 1, ComparisonOperator: 'GreaterThanOrEqualToThreshold',
    EvaluationPeriods: 2, DatapointsToAlarm: 2, TreatMissingData: 'breaching', ActionsEnabled: true,
  });
  const [alarm] = Object.values(template.findResources('AWS::CloudWatch::Alarm'));
  expect(alarm!.Properties.AlarmActions).toHaveLength(1);
  expect(JSON.stringify(alarm!.Properties.AlarmActions)).toMatch(/Alerts/);
  expect(alarm!.Properties.OKActions).toEqual(alarm!.Properties.AlarmActions);
});
