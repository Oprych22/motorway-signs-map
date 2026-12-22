import { Duration, RemovalPolicy, Stack } from 'aws-cdk-lib';
import { AttributeType, BillingMode, Table } from 'aws-cdk-lib/aws-dynamodb';
import { BlockPublicAccess, Bucket, StorageClass } from 'aws-cdk-lib/aws-s3';
import type { Construct } from 'constructs';
import { awsEnv, names, tagStack, type EnvConfig } from './config.ts';

/** What must survive: raw snapshots and the current state. Both outlive the stack. */
export class DataStack extends Stack {
  readonly rawBucket: Bucket;
  readonly stateTable: Table;

  constructor(scope: Construct, config: EnvConfig) {
    super(scope, names(config.name).dataStack, {
      env: awsEnv,
      description: `Motorway signs ${config.name} - raw snapshots and current state`,
    });

    this.rawBucket = new Bucket(this, 'RawBucket', {
      blockPublicAccess: BlockPublicAccess.BLOCK_ALL,
      enforceSSL: true,
      versioned: true,
      removalPolicy: RemovalPolicy.RETAIN,
      lifecycleRules: [
        {
          id: 'raw-snapshots',
          prefix: 'raw/',
          // Staging replays the same few captures every minute: about 10 GB a month of copies.
          ...(config.name === 'production'
            ? { transitions: [{ storageClass: StorageClass.INFREQUENT_ACCESS, transitionAfter: Duration.days(30) }] }
            : { expiration: Duration.days(14) }),
        },
        // What Athena answered; the page gets its own files.
        { id: 'athena-results', prefix: 'athena-results/', expiration: Duration.days(7) },
        // Staging replays recordings, so its history means nothing. Production's can be made again, but is kept.
        ...(config.name === 'staging' ? [{ id: 'staging-history', prefix: 'history/', expiration: Duration.days(14) }] : []),
        { id: 'expire-old-versions', noncurrentVersionExpiration: Duration.days(30) },
      ],
    });

    this.stateTable = new Table(this, 'StateTable', {
      tableName: names(config.name).stateTable,
      partitionKey: { name: 'pk', type: AttributeType.STRING },
      billingMode: BillingMode.PAY_PER_REQUEST,
      pointInTimeRecoverySpecification: { pointInTimeRecoveryEnabled: true },
      removalPolicy: RemovalPolicy.RETAIN,
    });

    tagStack(this, config.name);
  }
}
