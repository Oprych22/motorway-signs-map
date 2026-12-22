import { Match, Template } from 'aws-cdk-lib/assertions';
import { describe, expect, test } from 'vitest';
import { production, staging, type EnvConfig } from '../../infra/config.ts';
import { DataStack } from '../../infra/data-stack.ts';
import { HistoryStack } from '../../infra/history-stack.ts';
import { PipelineStack } from '../../infra/pipeline-stack.ts';
import { SiteStack } from '../../infra/site-stack.ts';
import { expectTagged, plain, statementsOf, testApp } from './helpers.ts';

function build(config: EnvConfig) {
  const app = testApp({ synthOnly: 'true' });
  const data = new DataStack(app, config);
  const { bucket } = new SiteStack(app, config, config.site!);
  const { alerts } = new PipelineStack(app, config, { data, siteBucket: bucket, alertEmail: 'a@example.com' });
  return Template.fromStack(new HistoryStack(app, config, { data, alerts, siteBucket: bucket }));
}
const [s, p] = [build(staging), build(production)];

describe.each([['staging', s], ['production', p]] as const)('history in %s', (env, template) => {
  const name = `motorway-signs-${env}`;

  test('the history job runs 4, 19, 34 and 49 minutes past, with room for an hour of snapshots', () => {
    template.hasResourceProperties('AWS::Lambda::Function', {
      FunctionName: `${name}-history`, MemorySize: 2048, Timeout: 300,
      Environment: { Variables: Match.objectLike({ ENVIRONMENT: env, RAW_BUCKET: Match.anyValue(), SITE_BUCKET: Match.anyValue(), SOURCE: env === 'staging' ? 'replay' : 'nh' }) },
    });
    template.hasResourceProperties('AWS::Scheduler::Schedule', { Name: `${name}-history`, ScheduleExpression: 'cron(4/15 * * * ? *)' });
  });

  test('the nightly job runs at 04:30 UK time', () => {
    template.hasResourceProperties('AWS::Lambda::Function', {
      FunctionName: `${name}-nightly`, Timeout: 600,
      Environment: { Variables: Match.objectLike({ HISTORY_DATABASE: `motorway_signs_${env}`, HISTORY_WORKGROUP: `${name}-history` }) },
    });
    template.hasResourceProperties('AWS::Scheduler::Schedule', {
      Name: `${name}-nightly`, ScheduleExpression: 'cron(30 4 * * ? *)', ScheduleExpressionTimezone: 'Europe/London',
    });
  });

  test.each([
    ['spans', { stretch: 'string', state: 'string', source: 'string', cause: 'string', start: 'string', end: 'string' }],
    ['coverage', { hour: 'string', known_minutes: 'int' }],
  ])('the table %s finds its days by their names', (table, columns) => {
    const found = Object.values(template.findResources('AWS::Glue::Table')).map(t => t['Properties']).find(t => t.TableInput.Name === table)!;
    expect(found.TableInput.PartitionKeys).toEqual([{ Name: 'day', Type: 'string' }]);
    const { StorageDescriptor: storage, Parameters: parameters } = found.TableInput;
    expect(Object.fromEntries(storage.Columns.map((c: { Name: string; Type: string }) => [c.Name, c.Type]))).toEqual(columns);
    expect(storage.SerdeInfo.SerializationLibrary).toBe('org.openx.data.jsonserde.JsonSerDe');
    expect(plain(storage.Location)).toMatch(new RegExp(`^s3://.*/history/${table}/$`));
    expect(plain(parameters['storage.location.template'])).toMatch(new RegExp(`^s3://.*/history/${table}/day=\\$\\{day\\}/$`));
    expect(parameters).toMatchObject({
      'projection.enabled': 'true', 'projection.day.type': 'date', 'projection.day.format': 'yyyy-MM-dd', 'projection.day.range': '2026-12-18,NOW',
    });
  });

  test('the workgroup enforces its own settings: 1 GB a query at most, answers under athena-results/', () => {
    const [group] = Object.values(template.findResources('AWS::Athena::WorkGroup')).map(g => g['Properties']);
    expect(group!.Name).toBe(`${name}-history`);
    expect(group!.WorkGroupConfiguration).toMatchObject({ EnforceWorkGroupConfiguration: true, BytesScannedCutoffPerQuery: 1_000_000_000 });
    expect(plain(group!.WorkGroupConfiguration.ResultConfiguration.OutputLocation)).toMatch(/^s3:\/\/.*\/athena-results\/$/);
  });

  test('the history job reads what it needs and writes only under history/', () => {
    const own = statementsOf(template, 'HistoryRole').filter(st => !st.actions.every(a => a.startsWith('logs:')));
    const resources = (action: string) => own.filter(st => st.actions.includes(action)).flatMap(st => st.resources.map(r => r.replace(/^.*?(?=\/)/, ''))).sort();
    expect(resources('s3:GetObject')).toEqual([
      '/cache/flood-areas/*', '/history/days.json', '/raw/closures-planned/*', '/raw/closures-unplanned/*', '/raw/floods/*', '/raw/signs/*', '/raw/weather/*',
    ]);
    expect(resources('s3:PutObject')).toEqual(['/history/*', '/history/*']);
    expect(new Set(own.flatMap(st => st.actions))).toEqual(new Set(['s3:GetObject', 's3:PutObject', 's3:ListBucket']));
    expect(own.find(st => st.condition)!.condition).toEqual({ StringLike: { 's3:prefix': [
      'raw/signs/*', 'raw/closures-planned/*', 'raw/closures-unplanned/*', 'raw/floods/*', 'raw/weather/*', 'cache/flood-areas/*', 'raw/checks/*',
    ] } });
  });

  test('the nightly job may not read raw signs, and writes two files and the answers of Athena', () => {
    const own = statementsOf(template, 'NightlyRole').filter(st => !st.actions.every(a => a.startsWith('logs:')));
    const keys = (action: string) => own.filter(st => st.actions.includes(action)).flatMap(st => st.resources.map(r => r.replace(/^.*?(?=\/)/, ''))).sort();
    expect(keys('s3:GetObject')).toEqual(['/athena-results/*', '/history/*', '/raw/holidays/*']);
    expect(own.find(st => st.actions.includes('s3:ListBucket'))!.condition).toEqual({ StringLike: { 's3:prefix': ['history/*', 'athena-results/*', 'raw/holidays/*'] } });
    expect(keys('s3:PutObject')).toEqual(['/athena-results/*', '/history/areas.json', '/history/week.json']);
    const athena = own.find(st => st.actions.some(a => a.startsWith('athena:')))!;
    expect(athena.resources).toEqual([expect.stringMatching(new RegExp(`workgroup/${name}-history$`))]);
    const glue = own.find(st => st.actions.some(a => a.startsWith('glue:')))!;
    expect(glue.actions.every(a => a.startsWith('glue:Get'))).toBe(true);
    expect(glue.resources.map(r => r.split(':').at(-1))).toEqual(['catalog', `database/motorway_signs_${env}`, `table/motorway_signs_${env}/*`]);
  });

  test('an email when no history was written for an hour, and when the nightly job fails', () => {
    template.hasResourceProperties('AWS::CloudWatch::Alarm', {
      AlarmName: `${name}-history-late`, Namespace: 'MotorwaySigns', MetricName: 'HistoryHours', Dimensions: [{ Name: 'Environment', Value: env }],
      Period: 900, EvaluationPeriods: 4, DatapointsToAlarm: 4, Threshold: 1, ComparisonOperator: 'LessThanThreshold', TreatMissingData: 'breaching',
      AlarmActions: [Match.anyValue()], OKActions: [Match.anyValue()],
    });
    template.hasResourceProperties('AWS::CloudWatch::Alarm', {
      AlarmName: `${name}-history-nightly`, MetricName: 'Errors', Threshold: 1, TreatMissingData: 'notBreaching', AlarmActions: [Match.anyValue()],
    });
  });

  test('everything is tagged', () => { expectTagged(template, env); });
});

test('only staging says which day its closures are replayed from', () => {
  const variables = (t: Template, name: string) => Object.values(t.findResources('AWS::Lambda::Function', { Properties: { FunctionName: name } }))[0]!['Properties'].Environment.Variables;
  expect(variables(s, 'motorway-signs-staging-history').CLOSURES_REPLAY_OF).toBe('2026-12-15');
  expect(variables(p, 'motorway-signs-production-history')).not.toHaveProperty('CLOSURES_REPLAY_OF');
});
