import { Match, Template } from 'aws-cdk-lib/assertions';
import { describe, expect, test } from 'vitest';
import { production, staging } from '../../infra/config.ts';
import { DataStack } from '../../infra/data-stack.ts';
import { expectTagged, testApp } from './helpers.ts';

describe.each([staging, production])('data stack for $name', config => {
  const stack = new DataStack(testApp(), config);
  const template = Template.fromStack(stack);

  test('is named and placed', () => {
    expect(stack.stackName).toBe(`motorway-signs-${config.name}-data`);
    expect(stack.region).toBe('eu-north-1');
  });

  test('bucket blocks all public access, is versioned and retained', () => {
    template.hasResource('AWS::S3::Bucket', {
      DeletionPolicy: 'Retain',
      UpdateReplacePolicy: 'Retain',
      Properties: {
        PublicAccessBlockConfiguration: {
          BlockPublicAcls: true, BlockPublicPolicy: true, IgnorePublicAcls: true, RestrictPublicBuckets: true,
        },
        VersioningConfiguration: { Status: 'Enabled' },
      },
    });
  });

  test('bucket refuses requests without TLS', () => {
    template.hasResourceProperties('AWS::S3::BucketPolicy', {
      PolicyDocument: { Statement: Match.arrayWith([Match.objectLike({
        Effect: 'Deny', Action: 's3:*', Condition: { Bool: { 'aws:SecureTransport': 'false' } },
      })]) },
    });
  });

  test('raw snapshots get cheaper after 30 days; staging copies go after 14; old versions go after 30', () => {
    template.hasResourceProperties('AWS::S3::Bucket', {
      LifecycleConfiguration: { Rules: Match.arrayWith([
        Match.objectLike({
          Status: 'Enabled', Prefix: 'raw/',
          ...(config.name === 'production'
            ? { Transitions: [{ StorageClass: 'STANDARD_IA', TransitionInDays: 30 }], ExpirationInDays: Match.absent() }
            : { ExpirationInDays: 14 }),
        }),
        Match.objectLike({ Status: 'Enabled', NoncurrentVersionExpiration: { NoncurrentDays: 30 }, Prefix: Match.absent() }),
      ]) },
    });
  });

  test('answers of Athena go after a week; history is kept, but on staging two weeks', () => {
    const [bucket] = Object.values(template.findResources('AWS::S3::Bucket'));
    const days = (prefix: string) => bucket!['Properties'].LifecycleConfiguration.Rules.find((r: any) => r.Prefix === prefix)?.ExpirationInDays;
    expect(days('athena-results/')).toBe(7);
    expect(days('history/')).toBe(config.name === 'staging' ? 14 : undefined);
  });

  test('table is on demand, recoverable and retained', () => {
    template.hasResource('AWS::DynamoDB::Table', {
      DeletionPolicy: 'Retain',
      UpdateReplacePolicy: 'Retain',
      Properties: {
        TableName: `motorway-signs-${config.name}-state`,
        KeySchema: [{ AttributeName: 'pk', KeyType: 'HASH' }],
        BillingMode: 'PAY_PER_REQUEST',
        PointInTimeRecoverySpecification: { PointInTimeRecoveryEnabled: true },
      },
    });
  });

  test('everything is tagged', () => { expectTagged(template, config.name); });
});
