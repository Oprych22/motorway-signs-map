import { CfnOutput, Duration, RemovalPolicy, Stack } from 'aws-cdk-lib';
import { Alarm, type AlarmProps, ComparisonOperator, Metric, Stats, TreatMissingData } from 'aws-cdk-lib/aws-cloudwatch';
import { SnsAction } from 'aws-cdk-lib/aws-cloudwatch-actions';
import { AttributeType, BillingMode, Table } from 'aws-cdk-lib/aws-dynamodb';
import { PolicyStatement } from 'aws-cdk-lib/aws-iam';
import { type CfnFunction, FunctionUrlAuthType } from 'aws-cdk-lib/aws-lambda';
import { SqsEventSource } from 'aws-cdk-lib/aws-lambda-event-sources';
import type { IBucket } from 'aws-cdk-lib/aws-s3';
import { Schedule, ScheduleExpression } from 'aws-cdk-lib/aws-scheduler';
import { LambdaInvoke } from 'aws-cdk-lib/aws-scheduler-targets';
import type { ITopic } from 'aws-cdk-lib/aws-sns';
import { Queue, QueueEncryption } from 'aws-cdk-lib/aws-sqs';
import type { Construct } from 'constructs';
import { NAMESPACE } from '../src/metrics.ts';
import { GOING_ON } from '../src/roadworks/store.ts';
import { awsEnv, names, PROJECT, tagStack, type EnvConfig } from './config.ts';
import { lambda } from './lambda.ts';

/** The busiest second of a month had 178 messages, each a few milliseconds of work. SNS sends again what is turned away. */
const RECEIVERS = 20;

/**
 * Local roadworks. Street Manager sends every change to the receiver's address, by way of its Amazon SNS topic; the
 * receiver checks who sends and queues it, the store keeps the newest state of each permit, and the publisher writes files for the page.
 */
export class RoadworksStack extends Stack {
  constructor(scope: Construct, config: EnvConfig, props: { siteBucket: IBucket; alerts: ITopic }) {
    const name = names(config.name);
    super(scope, name.roadworksStack, { env: awsEnv, description: `Motorway signs ${config.name} - local roadworks` });
    const { siteBucket, alerts } = props;

    const table = new Table(this, 'Table', {
      tableName: name.roadworksTable,
      partitionKey: { name: 'pk', type: AttributeType.STRING },
      billingMode: BillingMode.PAY_PER_REQUEST,
      timeToLiveAttribute: 'expires',
      pointInTimeRecoverySpecification: { pointInTimeRecoveryEnabled: true },
      removalPolicy: RemovalPolicy.RETAIN,
    });
    table.addGlobalSecondaryIndex({ indexName: GOING_ON, partitionKey: { name: 'cell', type: AttributeType.STRING }, sortKey: { name: 'pk', type: AttributeType.STRING } });

    const deadLetters = new Queue(this, 'DeadLetters', {
      queueName: name.roadworksDeadLetters, retentionPeriod: Duration.days(14), encryption: QueueEncryption.SQS_MANAGED, enforceSSL: true,
    });
    const queue = new Queue(this, 'Queue', {
      queueName: name.roadworksQueue,
      // Six times the store's timeout, as AWS advises for a Lambda reading a queue.
      visibilityTimeout: Duration.seconds(180),
      retentionPeriod: Duration.days(4),
      encryption: QueueEncryption.SQS_MANAGED,
      enforceSSL: true,
      deadLetterQueue: { queue: deadLetters, maxReceiveCount: 3 },
    });

    const receiver = lambda(this, 'Receive', name.roadworksReceive, 'roadworks-receive.ts', { QUEUE_URL: queue.queueUrl }, {
      // SNS waits 15 seconds for an answer.
      timeout: Duration.seconds(14), memorySize: 512,
    });
    // Its own share, and no more than that: whoever floods this address cannot stop the collector of the signs.
    (receiver.node.defaultChild as CfnFunction).reservedConcurrentExecutions = RECEIVERS;
    receiver.addToRolePolicy(new PolicyStatement({ actions: ['sqs:SendMessage'], resources: [queue.queueArn] }));
    // Open to everyone, as SNS cannot sign in; the receiver checks the signature of every message.
    const url = receiver.addFunctionUrl({ authType: FunctionUrlAuthType.NONE });
    new CfnOutput(this, 'ReceiverUrl', { value: url.url, description: 'The address to give to Street Manager' });

    const store = lambda(this, 'Store', name.roadworksStore, 'roadworks-store.ts', { ROADWORKS_TABLE: table.tableName }, {
      timeout: Duration.seconds(30), memorySize: 512,
    });
    store.addEventSource(new SqsEventSource(queue, {
      batchSize: 100, maxBatchingWindow: Duration.seconds(30), maxConcurrency: 2, reportBatchItemFailures: true,
    }));
    store.addToRolePolicy(new PolicyStatement({ actions: ['dynamodb:PutItem'], resources: [table.tableArn] }));

    const publisher = lambda(this, 'Publish', name.roadworksPublish, 'roadworks-publish.ts', {
      ENVIRONMENT: config.name, ROADWORKS_TABLE: table.tableName, SITE_BUCKET: siteBucket.bucketName,
    });
    publisher.addToRolePolicy(new PolicyStatement({ actions: ['dynamodb:GetItem'], resources: [table.tableArn] }));
    publisher.addToRolePolicy(new PolicyStatement({ actions: ['dynamodb:Scan'], resources: [`${table.tableArn}/index/${GOING_ON}`] }));
    publisher.addToRolePolicy(new PolicyStatement({ actions: ['s3:GetObject', 's3:PutObject'], resources: [siteBucket.arnForObjects('live/roadworks/*')] }));
    // Without it an index that is not there yet reads as "access denied".
    publisher.addToRolePolicy(new PolicyStatement({ actions: ['s3:ListBucket'], resources: [siteBucket.bucketArn] }));
    new Schedule(this, 'PublishSchedule', {
      scheduleName: name.roadworksPublish,
      description: `Writes the roadworks for the page every 15 minutes (${config.name})`,
      schedule: ScheduleExpression.expression('cron(3/15 * * * ? *)'),
      target: new LambdaInvoke(publisher, { retryAttempts: 0, maxEventAge: Duration.minutes(1) }),
    });

    const alarm = (id: string, shortName: string, alarmProps: Omit<AlarmProps, 'alarmName' | 'comparisonOperator'>) => {
      const created = new Alarm(this, id, {
        alarmName: `${PROJECT}-${config.name}-${shortName}`, actionsEnabled: true,
        comparisonOperator: ComparisonOperator.GREATER_THAN_OR_EQUAL_TO_THRESHOLD, ...alarmProps,
      });
      created.addAlarmAction(new SnsAction(alerts));
      created.addOkAction(new SnsAction(alerts));
    };
    alarm('DeadLettersAlarm', 'roadworks-dead-letters', {
      alarmDescription: 'A message about roadworks could not be stored, 3 times. See RUNBOOK, Roadworks.',
      metric: deadLetters.metricApproximateNumberOfMessagesVisible({ period: Duration.minutes(5), statistic: Stats.MAXIMUM }),
      threshold: 1, evaluationPeriods: 1, treatMissingData: TreatMissingData.NOT_BREACHING,
    });
    alarm('ReceiveErrorsAlarm', 'roadworks-receive-errors', {
      alarmDescription: 'The receiver of roadworks failed 10 times or more in 15 minutes. See RUNBOOK, Roadworks.',
      metric: receiver.metricErrors({ period: Duration.minutes(15), statistic: Stats.SUM }),
      threshold: 10, evaluationPeriods: 1, treatMissingData: TreatMissingData.NOT_BREACHING,
    });
    alarm('SilentAlarm', 'roadworks-silent', {
      alarmDescription: 'Street Manager has sent nothing for 3 hours of the day, or the publisher of roadworks is not running. See RUNBOOK, Roadworks.',
      metric: new Metric({
        namespace: NAMESPACE, metricName: 'RoadworksSilentMinutes', dimensionsMap: { Environment: config.name },
        period: Duration.minutes(15), statistic: Stats.MAXIMUM,
      }),
      threshold: 180, evaluationPeriods: 3, datapointsToAlarm: 3, treatMissingData: TreatMissingData.BREACHING,
    });
    tagStack(this, config.name);
  }
}
