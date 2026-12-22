import { Template } from 'aws-cdk-lib/assertions';
import { expect, test } from 'vitest';
import { BudgetStack } from '../../infra/budget-stack.ts';
import { expectTagged, plain, statementsOf, testApp } from './helpers.ts';

function build(alertEmail = 'a@example.com') {
  const stack = new BudgetStack(testApp(), { alertEmail });
  const template = Template.fromStack(stack);
  const resource = Object.values(template.findResources('Custom::Budget'))[0]!.Properties;
  const call = (name: string) => JSON.parse(plain(resource[name]));
  return { stack, template, create: call('Create'), update: call('Update'), remove: call('Delete') };
}

const { stack, template, create, update, remove } = build();

test('12 USD a month for this project only, counted before credits', () => {
  expect(stack.stackName).toBe('motorway-signs-budget');
  expect(create).toMatchObject({ service: 'budgets', action: 'createBudget' });
  expect(create.parameters).toMatchObject({
    AccountId: '<AWS::AccountId>',
    Budget: {
      BudgetType: 'COST',
      TimeUnit: 'MONTHLY',
      BudgetLimit: { Amount: '12', Unit: 'USD' },
      CostFilters: { TagKeyValue: ['user:project$motorway-signs'] },
      CostTypes: { IncludeCredit: false, IncludeRefund: false },
    },
  });
});

test('emails at 50, 80 and 100% actual and 100% forecast', () => {
  const found = create.parameters.NotificationsWithSubscribers.map((n: any) => {
    expect(n.Subscribers).toEqual([{ SubscriptionType: 'EMAIL', Address: 'a@example.com' }]);
    expect(n.Notification).toMatchObject({ ComparisonOperator: 'GREATER_THAN', ThresholdType: 'PERCENTAGE' });
    return [n.Notification.NotificationType, n.Notification.Threshold];
  });
  expect(found).toEqual([['ACTUAL', 50], ['ACTUAL', 80], ['ACTUAL', 100], ['FORECASTED', 100]]);
});

test('a changed setting makes a new budget and removes the old one', () => {
  // UpdateBudget cannot change who gets the emails, so the name carries a hash of the settings.
  const name = create.parameters.Budget.BudgetName;
  expect(name).toMatch(/^motorway-signs-[0-9a-f]{8}$/);
  expect(update).toEqual(create);
  expect(create.physicalResourceId.id).toBe(name);
  expect(remove).toMatchObject({ action: 'deleteBudget', parameters: { BudgetName: name } });
  expect(build('b@example.com').create.parameters.Budget.BudgetName).not.toBe(name);
  expect(build().create.parameters.Budget.BudgetName).toBe(name);
});

test('running again is harmless', () => {
  expect(create.ignoreErrorCodesMatching).toBe('DuplicateRecordException');
  expect(remove.ignoreErrorCodesMatching).toBe('NotFoundException');
});

test('the helper Lambda may touch only this budget, and its logs go after 14 days', () => {
  expect(statementsOf(template, 'AWS')).toEqual([{
    effect: 'Allow',
    actions: ['budgets:ModifyBudget', 'budgets:TagResource'],
    resources: ['arn:aws:budgets::<AWS::AccountId>:budget/motorway-signs-*'],
  }]);
  template.hasResourceProperties('AWS::Logs::LogGroup', { RetentionInDays: 14 });
});

test('everything is tagged, the budget too', () => {
  expectTagged(template, 'production');
  expect(create.parameters.ResourceTags).toEqual([
    { Key: 'project', Value: 'motorway-signs' }, { Key: 'env', Value: 'production' },
  ]);
});
