import { fileURLToPath } from 'node:url';
import { CfnOutput, Duration, Stack, TimeZone } from 'aws-cdk-lib';
import { Alarm, ComparisonOperator, Metric, Stats, TreatMissingData, type AlarmProps } from 'aws-cdk-lib/aws-cloudwatch';
import { SnsAction } from 'aws-cdk-lib/aws-cloudwatch-actions';
import { Rule } from 'aws-cdk-lib/aws-events';
import { SqsQueue } from 'aws-cdk-lib/aws-events-targets';
import { PolicyStatement } from 'aws-cdk-lib/aws-iam';
import { SqsEventSource } from 'aws-cdk-lib/aws-lambda-event-sources';
import { Schedule, ScheduleExpression, ScheduleTargetInput } from 'aws-cdk-lib/aws-scheduler';
import { LambdaInvoke } from 'aws-cdk-lib/aws-scheduler-targets';
import type { IBucket } from 'aws-cdk-lib/aws-s3';
import { Topic } from 'aws-cdk-lib/aws-sns';
import { Queue, QueueEncryption } from 'aws-cdk-lib/aws-sqs';
import { EmailSubscription } from 'aws-cdk-lib/aws-sns-subscriptions';
import type { Construct } from 'constructs';
import { NAMESPACE } from '../src/metrics.ts';
import { activeSources, awsEnv, KEY_PARAM, names, PROJECT, tagStack, type EnvConfig } from './config.ts';
import type { DataStack } from './data-stack.ts';
import { lambda, readCaptures, readKey } from './lambda.ts';

/** Saved captures that staging plays back. */
const REPLAY_PREFIX = 'seed/';

/** Everything that runs: the collector and its schedule, the nightly contract test, and the alarms. */
export class PipelineStack extends Stack {
  /** Where alarms go. Other stacks use it too, so that nobody has to confirm another email. */
  readonly alerts: Topic;

  constructor(scope: Construct, config: EnvConfig, props: { data: DataStack; siteBucket?: IBucket; alertEmail: string }) {
    const name = names(config.name);
    super(scope, name.pipelineStack, {
      env: awsEnv,
      description: `Motorway signs ${config.name} - collector, schedule and alarms`,
    });
    const { rawBucket, stateTable } = props.data;
    const { siteBucket } = props;

    const alerts = new Topic(this, 'Alerts', { topicName: `${PROJECT}-${config.name}-alerts` });
    this.alerts = alerts;
    alerts.addSubscription(new EmailSubscription(props.alertEmail));

    const collector = lambda(this, 'Collector', name.collector, 'collect.ts', {
      ENVIRONMENT: config.name,
      SOURCE: config.source,
      RAW_BUCKET: rawBucket.bucketName,
      STATE_TABLE: stateTable.tableName,
      ...(config.source === 'nh' ? { NH_KEY_PARAM: KEY_PARAM } : { REPLAY_PREFIX }),
      ...(siteBucket ? { SITE_BUCKET: siteBucket.bucketName } : {}),
    });
    const allow = (statement: PolicyStatement) => { collector.addToRolePolicy(statement); };
    allow(new PolicyStatement({ actions: ['s3:PutObject'], resources: [rawBucket.arnForObjects('raw/*')] }));
    if (siteBucket) allow(new PolicyStatement({ actions: ['s3:PutObject'], resources: [siteBucket.arnForObjects('live/*')] }));
    allow(new PolicyStatement({
      actions: ['dynamodb:GetItem', 'dynamodb:Scan', 'dynamodb:PutItem', 'dynamodb:BatchWriteItem'],
      resources: [stateTable.tableArn],
    }));
    if (config.source === 'nh') {
      allow(readKey(this));
    } else {
      readCaptures(rawBucket, REPLAY_PREFIX).forEach(allow);
    }

    new Schedule(this, 'EveryMinute', {
      scheduleName: name.schedule,
      description: `Collects the signs (${config.name})`,
      schedule: ScheduleExpression.rate(Duration.minutes(1)),
      enabled: config.scheduleEnabled,
      // A missed minute is not worth catching up on: the next run is a minute away.
      target: new LambdaInvoke(collector, { retryAttempts: 0, maxEventAge: Duration.minutes(1) }),
    });

    const alarm = (id: string, shortName: string, alarmProps: Omit<AlarmProps, 'alarmName'>, tellWhenClear = true) => {
      const created = new Alarm(this, id, { alarmName: `${PROJECT}-${config.name}-${shortName}`, ...alarmProps });
      created.addAlarmAction(new SnsAction(alerts));
      if (tellWhenClear) created.addOkAction(new SnsAction(alerts));
    };

    alarm('CollectorErrors', 'collector-errors', {
      alarmDescription: 'The collector failed in 3 of the last 5 minutes.',
      metric: collector.metricErrors({ period: Duration.minutes(1), statistic: Stats.SUM }),
      threshold: 1,
      comparisonOperator: ComparisonOperator.GREATER_THAN_OR_EQUAL_TO_THRESHOLD,
      evaluationPeriods: 5,
      datapointsToAlarm: 3,
      treatMissingData: TreatMissingData.NOT_BREACHING,
      actionsEnabled: config.scheduleEnabled,
    });

    alarm('Stale', 'stale', {
      alarmDescription: 'No sign has changed for over 15 minutes in the daytime, or the collector has gone quiet.',
      metric: new Metric({
        namespace: NAMESPACE,
        metricName: 'DaytimeStaleMinutes',
        dimensionsMap: { Environment: config.name },
        period: Duration.minutes(5),
        statistic: Stats.MAXIMUM,
      }),
      threshold: 15,
      comparisonOperator: ComparisonOperator.GREATER_THAN_THRESHOLD,
      evaluationPeriods: 2,
      // No numbers at all means no successful run, which the error alarm misses if nothing starts it.
      // While collection is off that is normal, and an alarm already red at switch-on could never send an email.
      treatMissingData: config.scheduleEnabled ? TreatMissingData.BREACHING : TreatMissingData.NOT_BREACHING,
      actionsEnabled: config.scheduleEnabled,
    });

    if (siteBucket) {
      // The traffic reader: what the lit signs mean, read after every new live/latest.json. Behind a queue,
      // so reading never holds up collecting, and a message it cannot handle waits with an alarm.
      const deadLetters = new Queue(this, 'TrafficDeadLetters', {
        queueName: name.trafficDeadLetters,
        retentionPeriod: Duration.days(14),
        encryption: QueueEncryption.SQS_MANAGED,
        enforceSSL: true,
      });
      const queue = new Queue(this, 'TrafficQueue', {
        queueName: name.trafficQueue,
        // Six times the reader's timeout, as AWS advises for a Lambda reading a queue.
        visibilityTimeout: Duration.seconds(300),
        encryption: QueueEncryption.SQS_MANAGED,
        enforceSSL: true,
        deadLetterQueue: { queue: deadLetters, maxReceiveCount: 3 },
      });
      new Rule(this, 'TrafficRule', {
        ruleName: name.trafficReader,
        description: `A new live/latest.json for the traffic reader (${config.name})`,
        eventPattern: {
          source: ['aws.s3'],
          detailType: ['Object Created'],
          detail: { bucket: { name: [siteBucket.bucketName] }, object: { key: ['live/latest.json'] } },
        },
        targets: [new SqsQueue(queue)],
      });

      const reader = lambda(this, 'TrafficReader', name.trafficReader, 'traffic.ts', {
        ENVIRONMENT: config.name,
        SITE_BUCKET: siteBucket.bucketName,
      }, { copyFiles: [fileURLToPath(new URL('../data/network.json.gz', import.meta.url))] });
      reader.addEventSource(new SqsEventSource(queue, { batchSize: 10, maxConcurrency: 2 }));
      reader.addToRolePolicy(new PolicyStatement({
        actions: ['s3:GetObject'],
        resources: ['live/latest.json', 'live/signs-*', 'live/traffic.json'].map(k => siteBucket.arnForObjects(k)),
      }));
      reader.addToRolePolicy(new PolicyStatement({ actions: ['s3:PutObject'], resources: [siteBucket.arnForObjects('live/traffic.json')] }));
      // Without it S3 answers "access denied" for a traffic.json that is not there yet, instead of "no such key", and the
      // first run could never write one. No prefix condition: that check carries none. It lists names in a public bucket.
      reader.addToRolePolicy(new PolicyStatement({ actions: ['s3:ListBucket'], resources: [siteBucket.bucketArn] }));

      alarm('TrafficDeadLettersAlarm', 'traffic-dead-letters', {
        alarmDescription: 'A new latest.json could not be read into traffic.json after 3 tries. See RUNBOOK, traffic reader.',
        metric: deadLetters.metricApproximateNumberOfMessagesVisible({ period: Duration.minutes(5), statistic: Stats.MAXIMUM }),
        threshold: 1,
        comparisonOperator: ComparisonOperator.GREATER_THAN_OR_EQUAL_TO_THRESHOLD,
        evaluationPeriods: 1,
        treatMissingData: TreatMissingData.NOT_BREACHING,
        actionsEnabled: config.scheduleEnabled,
      });
      alarm('TrafficErrorsAlarm', 'traffic-errors', {
        alarmDescription: 'The traffic reader failed 3 times or more in 15 minutes.',
        metric: reader.metricErrors({ period: Duration.minutes(15), statistic: Stats.SUM }),
        threshold: 3,
        comparisonOperator: ComparisonOperator.GREATER_THAN_OR_EQUAL_TO_THRESHOLD,
        evaluationPeriods: 1,
        treatMissingData: TreatMissingData.NOT_BREACHING,
        actionsEnabled: config.scheduleEnabled,
      });
    }

    // Only where the real API is used. It runs even while collection is off.
    if (config.source === 'nh') {
      // While production collects, the checks read the copies the collector kept: asking National Highways as well
      // could go over the key's 10 calls a minute (signs 5 to 7 every minute, the checks 5 and 4 more).
      const stored = config.scheduleEnabled
        ? ['signs', ...(['closures', 'speed-limits'] as const).filter(kind => activeSources(config).some(s => s.startsWith(kind)))]
        : [];
      const contract = lambda(this, 'Contract', name.contract, 'contract.ts', {
        NH_KEY_PARAM: KEY_PARAM,
        ...(stored.length ? { READS_STORED: stored.map(kind => (kind === 'speed-limits' ? 'limits' : kind)).join(','), RAW_BUCKET: rawBucket.bucketName } : {}),
      });
      contract.addToRolePolicy(readKey(this));
      const keptUnder = stored.flatMap(what => (what === 'signs' ? ['raw/signs/'] : [`raw/${what}-planned/`, `raw/${what}-unplanned/`]));
      for (const prefix of keptUnder) readCaptures(rawBucket, prefix).forEach(st => { contract.addToRolePolicy(st); });

      new Schedule(this, 'EveryNight', {
        scheduleName: name.contract,
        description: 'Checks that National Highways still sends what we expect',
        schedule: ScheduleExpression.cron({ minute: '0', hour: '3', timeZone: TimeZone.EUROPE_LONDON }),
        target: new LambdaInvoke(contract, { retryAttempts: 0 }),
      });

      // Ten minutes after the signs: the key allows 10 calls a minute, and the collector uses some as well.
      // An even minute, as unplanned closures are collected in the odd ones.
      new Schedule(this, 'EveryNightClosures', {
        scheduleName: name.closuresContract,
        description: 'Checks that National Highways still sends the closures we expect',
        schedule: ScheduleExpression.cron({ minute: '10', hour: '3', timeZone: TimeZone.EUROPE_LONDON }),
        target: new LambdaInvoke(contract, { retryAttempts: 0, input: ScheduleTargetInput.fromObject({ check: 'closures' }) }),
      });

      // Only where they are collected: this check reads the kept copies and never asks National Highways.
      if (stored.includes('speed-limits')) {
        new Schedule(this, 'EveryNightLimits', {
          scheduleName: name.limitsContract,
          description: 'Checks that National Highways still sends the speed limits we expect',
          schedule: ScheduleExpression.cron({ minute: '20', hour: '3', timeZone: TimeZone.EUROPE_LONDON }),
          target: new LambdaInvoke(contract, { retryAttempts: 0, input: ScheduleTargetInput.fromObject({ check: 'limits' }) }),
        });
      }

      alarm('ContractErrors', 'contract-errors', {
        alarmDescription: 'A nightly check of National Highways failed, the signs at 03:00, the closures at 03:10 or the speed limits at 03:20. '
          + 'It changed its data, refused the key or is down; while production collects, the check reads the copy the '
          + 'collector kept, so "No copy" means the collector stopped. Read the log for all of them, as more failures can send one email.',
        metric: contract.metricErrors({ period: Duration.minutes(5), statistic: Stats.SUM }),
        threshold: 1,
        comparisonOperator: ComparisonOperator.GREATER_THAN_OR_EQUAL_TO_THRESHOLD,
        evaluationPeriods: 1,
        treatMissingData: TreatMissingData.NOT_BREACHING,
        actionsEnabled: true,
        // It clears by itself minutes later, long before the next check, so an all-clear would mean nothing.
      }, false);
    }

    new CfnOutput(this, 'CollectorName', { value: collector.functionName });
    tagStack(this, config.name);
  }
}
