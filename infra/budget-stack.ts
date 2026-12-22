import { createHash } from 'node:crypto';
import { RemovalPolicy, Stack } from 'aws-cdk-lib';
import { PolicyStatement } from 'aws-cdk-lib/aws-iam';
import { LogGroup, RetentionDays } from 'aws-cdk-lib/aws-logs';
import { AwsCustomResource, AwsCustomResourcePolicy, PhysicalResourceId, type AwsSdkCall } from 'aws-cdk-lib/custom-resources';
import type { Construct } from 'constructs';
import { awsEnv, PROJECT, tagStack } from './config.ts';

/** About GBP 10. */
const MONTHLY_USD = '12';

/**
 * Emails before the project costs more than it should.
 *
 * CloudFormation has no budget resource in eu-north-1, so this calls the (global) Budgets API instead.
 * That API cannot change the notifications of a budget, so the name carries a hash of the settings:
 * changing any of them creates a new budget, and CloudFormation then removes the old one.
 */
export class BudgetStack extends Stack {
  constructor(scope: Construct, props: { alertEmail: string }) {
    super(scope, `${PROJECT}-budget`, { env: awsEnv, description: 'Motorway signs monthly budget' });

    const warn = (NotificationType: 'ACTUAL' | 'FORECASTED', Threshold: number) => ({
      Notification: { NotificationType, Threshold, ThresholdType: 'PERCENTAGE', ComparisonOperator: 'GREATER_THAN' },
      Subscribers: [{ SubscriptionType: 'EMAIL', Address: props.alertEmail }],
    });
    const budget = {
      BudgetType: 'COST',
      TimeUnit: 'MONTHLY',
      BudgetLimit: { Amount: MONTHLY_USD, Unit: 'USD' },
      CostFilters: { TagKeyValue: [`user:project$${PROJECT}`] },
      // The account has credits. Counting them would show zero until the day they run out.
      CostTypes: { IncludeCredit: false, IncludeRefund: false },
    };
    const settings = {
      NotificationsWithSubscribers: [warn('ACTUAL', 50), warn('ACTUAL', 80), warn('ACTUAL', 100), warn('FORECASTED', 100)],
      ResourceTags: [{ Key: 'project', Value: PROJECT }, { Key: 'env', Value: 'production' }],
    };
    const hash = createHash('sha256').update(JSON.stringify([budget, settings])).digest('hex').slice(0, 8);
    const BudgetName = `${PROJECT}-${hash}`;

    const create: AwsSdkCall = {
      service: 'budgets',
      action: 'createBudget',
      parameters: { AccountId: this.account, Budget: { BudgetName, ...budget }, ...settings },
      physicalResourceId: PhysicalResourceId.of(BudgetName),
      ignoreErrorCodesMatching: 'DuplicateRecordException',
    };

    new AwsCustomResource(this, 'Budget', {
      resourceType: 'Custom::Budget',
      onCreate: create,
      onUpdate: create,
      onDelete: {
        service: 'budgets',
        action: 'deleteBudget',
        parameters: { AccountId: this.account, BudgetName },
        ignoreErrorCodesMatching: 'NotFoundException',
      },
      policy: AwsCustomResourcePolicy.fromStatements([new PolicyStatement({
        actions: ['budgets:ModifyBudget', 'budgets:TagResource'],
        resources: [`arn:aws:budgets::${this.account}:budget/${PROJECT}-*`],
      })]),
      installLatestAwsSdk: false,
      logGroup: new LogGroup(this, 'Logs', {
        retention: RetentionDays.TWO_WEEKS,
        removalPolicy: RemovalPolicy.DESTROY,
      }),
    });

    tagStack(this, 'production');
  }
}
