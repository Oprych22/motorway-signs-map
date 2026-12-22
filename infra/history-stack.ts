import { fileURLToPath } from 'node:url';
import { Duration, Stack, TimeZone } from 'aws-cdk-lib';
import { CfnWorkGroup } from 'aws-cdk-lib/aws-athena';
import { Alarm, type AlarmProps, ComparisonOperator, Metric, Stats, TreatMissingData } from 'aws-cdk-lib/aws-cloudwatch';
import { SnsAction } from 'aws-cdk-lib/aws-cloudwatch-actions';
import { CfnDatabase, CfnTable } from 'aws-cdk-lib/aws-glue';
import { PolicyStatement } from 'aws-cdk-lib/aws-iam';
import type { IBucket } from 'aws-cdk-lib/aws-s3';
import { Schedule, ScheduleExpression } from 'aws-cdk-lib/aws-scheduler';
import { LambdaInvoke } from 'aws-cdk-lib/aws-scheduler-targets';
import type { ITopic } from 'aws-cdk-lib/aws-sns';
import type { Construct } from 'constructs';
import { NAMESPACE } from '../src/metrics.ts';
import { awsEnv, names, PROJECT, tagStack, type EnvConfig } from './config.ts';
import type { DataStack } from './data-stack.ts';
import { lambda } from './lambda.ts';

/** The first UTC day with snapshots in production. */
const FIRST_DAY = '2026-12-18';
/** What the history job reads of the raw bucket: the files of replay's sources, and the kept flood outlines. */
const READS = ['raw/signs/*', 'raw/closures-planned/*', 'raw/closures-unplanned/*', 'raw/floods/*', 'raw/weather/*', 'cache/flood-areas/*'];

/**
 * The past: a Lambda that makes this hour and the one before from the raw snapshots, every 15 minutes, and one that adds
 * the days up with Athena every night. Both only write files, under history/, that can be made again.
 */
export class HistoryStack extends Stack {
  constructor(scope: Construct, config: EnvConfig, props: { data: DataStack; siteBucket: IBucket; alerts: ITopic }) {
    const name = names(config.name);
    super(scope, name.historyStack, { env: awsEnv, description: `Motorway signs ${config.name} - history, replay and problem areas` });
    const { siteBucket } = props;
    const { rawBucket } = props.data;

    const history = lambda(this, 'History', name.history, 'history.ts', {
      ENVIRONMENT: config.name,
      RAW_BUCKET: rawBucket.bucketName,
      SITE_BUCKET: siteBucket.bucketName,
      SOURCE: config.source,
      ...(config.closuresReplayOf ? { CLOSURES_REPLAY_OF: config.closuresReplayOf } : {}),
    }, {
      timeout: Duration.minutes(5), memorySize: 2048,
      copyFiles: [fileURLToPath(new URL('../data/network.json.gz', import.meta.url))],
    });
    history.addToRolePolicy(new PolicyStatement({
      actions: ['s3:ListBucket'], resources: [rawBucket.bucketArn],
      // Of a check only the name matters, so those are listed and never read.
      conditions: { StringLike: { 's3:prefix': [...READS, 'raw/checks/*'] } },
    }));
    history.addToRolePolicy(new PolicyStatement({ actions: ['s3:GetObject'], resources: READS.map(k => rawBucket.arnForObjects(k)) }));
    history.addToRolePolicy(new PolicyStatement({ actions: ['s3:PutObject'], resources: [rawBucket.arnForObjects('history/*')] }));
    history.addToRolePolicy(new PolicyStatement({ actions: ['s3:PutObject'], resources: [siteBucket.arnForObjects('history/*')] }));
    history.addToRolePolicy(new PolicyStatement({ actions: ['s3:GetObject'], resources: [siteBucket.arnForObjects('history/days.json')] }));
    // As for the traffic reader: without it a days.json that is not there yet reads as "access denied".
    history.addToRolePolicy(new PolicyStatement({ actions: ['s3:ListBucket'], resources: [siteBucket.bucketArn] }));
    new Schedule(this, 'HistorySchedule', {
      scheduleName: name.history,
      description: `Makes the last two hours of history again (${config.name})`,
      schedule: ScheduleExpression.expression('cron(4/15 * * * ? *)'),
      target: new LambdaInvoke(history, { retryAttempts: 0, maxEventAge: Duration.minutes(1) }),
    });

    const database = new CfnDatabase(this, 'Database', {
      catalogId: this.account,
      databaseInput: { name: name.historyDatabase, description: `Motorway signs ${config.name} - history` },
    });
    this.table(database, name.historyDatabase, rawBucket, 'spans', 'One stretch in one state, cut at the hour', {
      stretch: 'string', state: 'string', source: 'string', cause: 'string', start: 'string', end: 'string',
    });
    this.table(database, name.historyDatabase, rawBucket, 'coverage', 'How much of each hour is known', { hour: 'string', known_minutes: 'int' });

    const workgroup = new CfnWorkGroup(this, 'Workgroup', {
      name: name.historyWorkgroup,
      description: `Queries of the nightly history job (${config.name})`,
      recursiveDeleteOption: true,
      workGroupConfiguration: {
        enforceWorkGroupConfiguration: true,
        publishCloudWatchMetricsEnabled: false,
        // A year of history is far less. This stops a query gone wrong before it costs anything.
        bytesScannedCutoffPerQuery: 1_000_000_000,
        resultConfiguration: {
          outputLocation: `s3://${rawBucket.bucketName}/athena-results/`,
          encryptionConfiguration: { encryptionOption: 'SSE_S3' },
        },
      },
    });

    const nightly = lambda(this, 'Nightly', name.nightly, 'nightly.ts', {
      ENVIRONMENT: config.name,
      RAW_BUCKET: rawBucket.bucketName,
      SITE_BUCKET: siteBucket.bucketName,
      HISTORY_DATABASE: name.historyDatabase,
      HISTORY_WORKGROUP: name.historyWorkgroup,
      SOURCE: config.source,
    }, { timeout: Duration.minutes(10) });
    nightly.node.addDependency(workgroup);
    nightly.addToRolePolicy(new PolicyStatement({
      actions: ['athena:StartQueryExecution', 'athena:GetQueryExecution', 'athena:GetQueryResults', 'athena:StopQueryExecution'],
      resources: [`arn:aws:athena:${this.region}:${this.account}:workgroup/${name.historyWorkgroup}`],
    }));
    nightly.addToRolePolicy(new PolicyStatement({
      actions: ['glue:GetDatabase', 'glue:GetTable', 'glue:GetPartitions'],
      resources: ['catalog', `database/${name.historyDatabase}`, `table/${name.historyDatabase}/*`].map(r => `arn:aws:glue:${this.region}:${this.account}:${r}`),
    }));
    // Athena reads and writes S3 as whoever asks it.
    nightly.addToRolePolicy(new PolicyStatement({ actions: ['s3:GetBucketLocation'], resources: [rawBucket.bucketArn] }));
    nightly.addToRolePolicy(new PolicyStatement({
      actions: ['s3:ListBucket'], resources: [rawBucket.bucketArn],
      conditions: { StringLike: { 's3:prefix': ['history/*', 'athena-results/*', 'raw/holidays/*'] } },
    }));
    nightly.addToRolePolicy(new PolicyStatement({
      actions: ['s3:GetObject'], resources: ['history/*', 'raw/holidays/*'].map(k => rawBucket.arnForObjects(k)),
    }));
    nightly.addToRolePolicy(new PolicyStatement({
      actions: ['s3:GetObject', 's3:PutObject', 's3:AbortMultipartUpload'], resources: [rawBucket.arnForObjects('athena-results/*')],
    }));
    nightly.addToRolePolicy(new PolicyStatement({
      actions: ['s3:PutObject'], resources: ['history/areas.json', 'history/week.json'].map(k => siteBucket.arnForObjects(k)),
    }));
    new Schedule(this, 'NightlySchedule', {
      scheduleName: name.nightly,
      description: `Adds up the history every night (${config.name})`,
      schedule: ScheduleExpression.cron({ minute: '30', hour: '4', timeZone: TimeZone.EUROPE_LONDON }),
      target: new LambdaInvoke(nightly, { retryAttempts: 0 }),
    });

    const alarm = (id: string, shortName: string, alarmProps: Omit<AlarmProps, 'alarmName'>, allClear = true) => {
      const created = new Alarm(this, id, { alarmName: `${PROJECT}-${config.name}-${shortName}`, actionsEnabled: true, ...alarmProps });
      created.addAlarmAction(new SnsAction(props.alerts));
      if (allClear) created.addOkAction(new SnsAction(props.alerts));
    };
    alarm('HistoryLateAlarm', 'history-late', {
      alarmDescription: 'No history was written for an hour. The live map is not touched by this. See RUNBOOK, history.',
      metric: new Metric({
        namespace: NAMESPACE, metricName: 'HistoryHours', dimensionsMap: { Environment: config.name }, period: Duration.minutes(15), statistic: Stats.SUM,
      }),
      threshold: 1,
      comparisonOperator: ComparisonOperator.LESS_THAN_THRESHOLD,
      evaluationPeriods: 4,
      datapointsToAlarm: 4,
      treatMissingData: TreatMissingData.BREACHING,
    });
    alarm('HistoryNightlyAlarm', 'history-nightly', {
      alarmDescription: 'The nightly history job failed, so the problem areas and "busier than usual" stay as they were. See RUNBOOK, history.',
      metric: nightly.metricErrors({ period: Duration.minutes(5), statistic: Stats.SUM }),
      threshold: 1,
      comparisonOperator: ComparisonOperator.GREATER_THAN_OR_EQUAL_TO_THRESHOLD,
      evaluationPeriods: 1,
      treatMissingData: TreatMissingData.NOT_BREACHING,
      // It clears by itself minutes later, long before the next night, so an all-clear would mean nothing.
    }, false);

    tagStack(this, config.name);
  }

  /** A table over history/<name>/day=2026-12-18/. Athena works out the folders from the dates, so nothing has to add them. */
  private table(database: CfnDatabase, databaseName: string, bucket: IBucket, name: string, description: string, columns: Record<string, string>): void {
    const location = `s3://${bucket.bucketName}/history/${name}/`;
    const table = new CfnTable(this, `${name[0]!.toUpperCase()}${name.slice(1)}Table`, {
      catalogId: this.account,
      databaseName,
      tableInput: {
        name,
        description,
        tableType: 'EXTERNAL_TABLE',
        partitionKeys: [{ name: 'day', type: 'string' }],
        parameters: {
          'projection.enabled': 'true',
          'projection.day.type': 'date',
          'projection.day.format': 'yyyy-MM-dd',
          'projection.day.range': `${FIRST_DAY},NOW`,
          'projection.day.interval': '1',
          'projection.day.interval.unit': 'DAYS',
          'storage.location.template': `${location}day=\${day}/`,
        },
        storageDescriptor: {
          columns: Object.entries(columns).map(([column, type]) => ({ name: column, type })),
          location,
          inputFormat: 'org.apache.hadoop.mapred.TextInputFormat',
          outputFormat: 'org.apache.hadoop.hive.ql.io.HiveIgnoreKeyTextOutputFormat',
          serdeInfo: { serializationLibrary: 'org.openx.data.jsonserde.JsonSerDe' },
        },
      },
    });
    table.addResourceDependency(database);
  }
}
