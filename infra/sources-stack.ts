import { fileURLToPath } from 'node:url';
import { Duration, RemovalPolicy, Stack } from 'aws-cdk-lib';
import { Alarm, type AlarmProps, ComparisonOperator, Stats, TreatMissingData } from 'aws-cdk-lib/aws-cloudwatch';
import { SnsAction } from 'aws-cdk-lib/aws-cloudwatch-actions';
import { AttributeType, BillingMode, StreamViewType, Table } from 'aws-cdk-lib/aws-dynamodb';
import { PolicyStatement, Role, ServicePrincipal } from 'aws-cdk-lib/aws-iam';
import type { IFunction } from 'aws-cdk-lib/aws-lambda';
import { SqsEventSource } from 'aws-cdk-lib/aws-lambda-event-sources';
import { CfnPipe } from 'aws-cdk-lib/aws-pipes';
import type { IBucket } from 'aws-cdk-lib/aws-s3';
import { Schedule, ScheduleExpression } from 'aws-cdk-lib/aws-scheduler';
import { LambdaInvoke, SqsSendMessage } from 'aws-cdk-lib/aws-scheduler-targets';
import type { ITopic } from 'aws-cdk-lib/aws-sns';
import { Queue, QueueEncryption } from 'aws-cdk-lib/aws-sqs';
import type { Construct } from 'constructs';
import { timing } from '../src/events/registry.ts';
import type { SourceName } from '../src/events/types.ts';
import { activeSources, awsEnv, needsNationalHighways, KEY_PARAM, names, PROJECT, tagStack, type EnvConfig } from './config.ts';
import type { DataStack } from './data-stack.ts';
import { lambda, readCaptures, readKey } from './lambda.ts';

/** Saved answers of National Highways that staging plays back. Not under seed/, where the signs replay would find them. */
const REPLAY_PREFIX: Partial<Record<SourceName, string>> = {
  'closures-planned': 'seed-closures/planned/',
  'closures-unplanned': 'seed-closures/unplanned/',
  'speed-limits-planned': 'seed-limits/planned/',
  'speed-limits-unplanned': 'seed-limits/unplanned/',
};

/**
 * How long a start may wait, both in the scheduler and in Lambda's own queue, where a throttled one could
 * otherwise sit for hours. Late closures would have to wait for the next source's calls to National Highways.
 */
const MAX_WAIT = Duration.minutes(1);

/** 'closures-planned' -> 'ClosuresPlanned' */
const constructId = (name: SourceName) => name.split('-').map(word => word[0]!.toUpperCase() + word.slice(1)).join('');

/** Every source besides the signs: their table, a Lambda and a schedule each, and one alarm for all of them. */
export class SourcesStack extends Stack {
  constructor(scope: Construct, config: EnvConfig, props: { data: DataStack; alerts: ITopic; siteBucket?: IBucket | undefined }) {
    const name = names(config.name);
    super(scope, name.sourcesStack, {
      env: awsEnv,
      description: `Motorway signs ${config.name} - closures, weather and other sources`,
    });
    const { rawBucket } = props.data;

    const table = new Table(this, 'SourcesTable', {
      tableName: name.sourcesTable,
      partitionKey: { name: 'pk', type: AttributeType.STRING },
      sortKey: { name: 'sk', type: AttributeType.STRING },
      billingMode: BillingMode.PAY_PER_REQUEST,
      pointInTimeRecoverySpecification: { pointInTimeRecoveryEnabled: true },
      removalPolicy: RemovalPolicy.RETAIN,
      // Read by the issues reader's pipe, so only where there is a site (and so a reader); turning it on later is an
      // update in place.
      ...(props.siteBucket ? { stream: StreamViewType.NEW_IMAGE } : {}),
    });
    tagStack(this, config.name);

    if (props.siteBucket) this.issuesReader(config, table, rawBucket, props.siteBucket, props.alerts);

    const sources = activeSources(config);
    if (sources.length === 0) return;

    /** Starts a Lambda on a UTC cron expression, under the Lambda's own name. */
    const schedule = (id: string, scheduleName: string, expression: string, target: IFunction, description: string) =>
      new Schedule(this, `${id}Schedule`, {
        scheduleName,
        description,
        schedule: ScheduleExpression.expression(expression),
        target: new LambdaInvoke(target, { retryAttempts: 0, maxEventAge: MAX_WAIT }),
      });

    for (const source of sources) {
      const id = constructId(source);
      const replayPrefix = REPLAY_PREFIX[source];
      const fromNh = needsNationalHighways(source) && config.source === 'nh';
      const collector = lambda(this, id, name.source(source), 'source.ts', {
        SOURCE_NAME: source,
        RAW_BUCKET: rawBucket.bucketName,
        SOURCES_TABLE: table.tableName,
        ...(fromNh ? { SOURCE: 'nh', NH_KEY_PARAM: KEY_PARAM } : {}),
        ...(!fromNh && replayPrefix ? { SOURCE: 'replay', REPLAY_PREFIX: replayPrefix } : {}),
      }, { maxEventAge: MAX_WAIT });
      collector.addToRolePolicy(new PolicyStatement({
        actions: ['s3:PutObject'],
        resources: [rawBucket.arnForObjects(`raw/${source}/*`)],
      }));
      collector.addToRolePolicy(new PolicyStatement({
        actions: [
          'dynamodb:Query', 'dynamodb:PutItem', 'dynamodb:BatchWriteItem',
          // The calls these sources have made, so that together they stay within the key's 10 a minute.
          ...(fromNh ? ['dynamodb:GetItem'] : []),
        ],
        resources: [table.tableArn],
      }));
      if (fromNh) collector.addToRolePolicy(readKey(this));
      else if (replayPrefix) readCaptures(rawBucket, replayPrefix).forEach(s => { collector.addToRolePolicy(s); });

      schedule(id, name.source(source), timing(source, config.name).schedule, collector, `Collects ${source} (${config.name})`);
    }

    const checker = lambda(this, 'Check', name.sourceCheck, 'source-check.ts', {
      ENVIRONMENT: config.name,
      SOURCES: sources.join(','),
      SOURCES_TABLE: table.tableName,
    });
    checker.addToRolePolicy(new PolicyStatement({ actions: ['dynamodb:GetItem'], resources: [table.tableArn] }));
    // Away from the edges of the alarm's 15-minute periods, so that each period holds one check.
    schedule('Check', name.sourceCheck, 'cron(7/15 * * * ? *)', checker, `Looks for late sources (${config.name})`);

    const late = new Alarm(this, 'SourcesLate', {
      alarmName: name.sourcesLate,
      alarmDescription: `A source is late, or the check for late sources is not running. The log of ${name.sourceCheck} names the source.`,
      metric: checker.metricErrors({ period: Duration.minutes(15), statistic: Stats.SUM }),
      threshold: 1,
      comparisonOperator: ComparisonOperator.GREATER_THAN_OR_EQUAL_TO_THRESHOLD,
      evaluationPeriods: 2,
      datapointsToAlarm: 2,
      // No numbers means that the checker itself has stopped.
      treatMissingData: TreatMissingData.BREACHING,
      actionsEnabled: true,
    });
    late.addAlarmAction(new SnsAction(props.alerts));
    late.addOkAction(new SnsAction(props.alerts));
  }

  /**
   * The issues reader: closures, weather and floods placed on the network, into live/issues.json. Started by a change
   * to any event (through a pipe from the table's stream) and every 5 minutes, as "now" moves with the clock. Both
   * put a message on one queue; the reader reads the current store, never the message.
   */
  private issuesReader(config: EnvConfig, table: Table, rawBucket: IBucket, siteBucket: IBucket, alerts: ITopic): void {
    const name = names(config.name);
    const deadLetters = new Queue(this, 'IssuesDeadLetters', {
      queueName: name.issuesDeadLetters,
      retentionPeriod: Duration.days(14),
      encryption: QueueEncryption.SQS_MANAGED,
      enforceSSL: true,
    });
    const queue = new Queue(this, 'IssuesQueue', {
      queueName: name.issuesQueue,
      // Six times the reader's timeout, as AWS advises for a Lambda reading a queue.
      visibilityTimeout: Duration.seconds(300),
      encryption: QueueEncryption.SQS_MANAGED,
      enforceSSL: true,
      deadLetterQueue: { queue: deadLetters, maxReceiveCount: 3 },
    });

    // Only changes to events: freshness records are written on every collection and would start a run each time.
    const pipeRole = new Role(this, 'IssuesPipeRole', { assumedBy: new ServicePrincipal('pipes.amazonaws.com') });
    pipeRole.addToPolicy(new PolicyStatement({
      actions: ['dynamodb:DescribeStream', 'dynamodb:GetRecords', 'dynamodb:GetShardIterator', 'dynamodb:ListStreams'],
      resources: [table.tableStreamArn!],
    }));
    pipeRole.addToPolicy(new PolicyStatement({ actions: ['sqs:SendMessage'], resources: [queue.queueArn] }));
    new CfnPipe(this, 'IssuesPipe', {
      name: name.issuesPipe,
      description: `Changes to events for the issues reader (${config.name})`,
      roleArn: pipeRole.roleArn,
      source: table.tableStreamArn!,
      sourceParameters: {
        dynamoDbStreamParameters: {
          startingPosition: 'LATEST',
          maximumBatchingWindowInSeconds: 30,
          // A change that cannot be passed on is dropped: the 5-minute run catches up with it.
          maximumRetryAttempts: 3,
        },
        filterCriteria: { filters: [{ pattern: JSON.stringify({ dynamodb: { Keys: { sk: { S: [{ prefix: 'EVENT#' }] } } } }) }] },
      },
      target: queue.queueArn,
    });
    new Schedule(this, 'IssuesSchedule', {
      scheduleName: name.issuesReader,
      description: `Runs the issues reader every 5 minutes, as closures start and end on the clock (${config.name})`,
      // The page hides speed limits 15 minutes after they were last read, and hears of a reading only through this file.
      schedule: ScheduleExpression.rate(Duration.minutes(5)),
      target: new SqsSendMessage(queue, { retryAttempts: 0, maxEventAge: MAX_WAIT }),
    });

    const reader = lambda(this, 'IssuesReader', name.issuesReader, 'issues.ts', {
      ENVIRONMENT: config.name,
      SITE_BUCKET: siteBucket.bucketName,
      RAW_BUCKET: rawBucket.bucketName,
      SOURCES_TABLE: table.tableName,
      ...(config.closuresReplayOf ? { CLOSURES_REPLAY_OF: config.closuresReplayOf } : {}),
    }, {
      timeout: Duration.seconds(50),
      copyFiles: [fileURLToPath(new URL('../data/network.json.gz', import.meta.url))],
    });
    reader.addEventSource(new SqsEventSource(queue, { batchSize: 10, maxConcurrency: 2 }));
    reader.addToRolePolicy(new PolicyStatement({ actions: ['dynamodb:Query', 'dynamodb:GetItem'], resources: [table.tableArn] }));
    reader.addToRolePolicy(new PolicyStatement({
      actions: ['s3:ListBucket'],
      resources: [rawBucket.bucketArn],
      conditions: { StringLike: { 's3:prefix': ['raw/weather/*', 'cache/flood-areas/*'] } },
    }));
    reader.addToRolePolicy(new PolicyStatement({ actions: ['s3:GetObject'], resources: [rawBucket.arnForObjects('raw/weather/*')] }));
    reader.addToRolePolicy(new PolicyStatement({
      actions: ['s3:GetObject', 's3:PutObject'], resources: [rawBucket.arnForObjects('cache/flood-areas/*')],
    }));
    reader.addToRolePolicy(new PolicyStatement({ actions: ['s3:PutObject'], resources: [siteBucket.arnForObjects('live/issues.json')] }));

    const alarm = (id: string, shortName: string, alarmProps: Omit<AlarmProps, 'alarmName'>) => {
      const created = new Alarm(this, id, { alarmName: `${PROJECT}-${config.name}-${shortName}`, actionsEnabled: true, ...alarmProps });
      created.addAlarmAction(new SnsAction(alerts));
      created.addOkAction(new SnsAction(alerts));
    };
    alarm('IssuesDeadLettersAlarm', 'issues-dead-letters', {
      alarmDescription: 'The issues reader failed a message 3 times. See RUNBOOK, issues reader.',
      metric: deadLetters.metricApproximateNumberOfMessagesVisible({ period: Duration.minutes(5), statistic: Stats.MAXIMUM }),
      threshold: 1,
      comparisonOperator: ComparisonOperator.GREATER_THAN_OR_EQUAL_TO_THRESHOLD,
      evaluationPeriods: 1,
      treatMissingData: TreatMissingData.NOT_BREACHING,
    });
    alarm('IssuesErrorsAlarm', 'issues-errors', {
      alarmDescription: 'The issues reader failed 3 times or more in 30 minutes. See RUNBOOK, issues reader.',
      metric: reader.metricErrors({ period: Duration.minutes(30), statistic: Stats.SUM }),
      threshold: 3,
      comparisonOperator: ComparisonOperator.GREATER_THAN_OR_EQUAL_TO_THRESHOLD,
      evaluationPeriods: 1,
      treatMissingData: TreatMissingData.NOT_BREACHING,
    });
  }
}
