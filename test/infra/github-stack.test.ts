import { Annotations, Match, Template } from 'aws-cdk-lib/assertions';
import { describe, expect, test } from 'vitest';
import { GithubStack } from '../../infra/github-stack.ts';
import { plain, statementsOf, testApp } from './helpers.ts';

const stack = new GithubStack(testApp(), { repoId: '123' });
const template = Template.fromStack(stack);

const roleOf = (env: string): any =>
  Object.values(template.findResources('AWS::IAM::Role', { Properties: { RoleName: `motorway-signs-deploy-${env}` } }))[0]!.Properties;

test('makes the one GitHub OIDC provider of the account, and leaves it behind if the stack goes', () => {
  expect(stack.stackName).toBe('motorway-signs-github');
  template.resourceCountIs('AWS::IAM::OIDCProvider', 1);
  template.hasResource('AWS::IAM::OIDCProvider', {
    DeletionPolicy: 'Retain',
    UpdateReplacePolicy: 'Retain',
    Properties: { Url: 'https://token.actions.githubusercontent.com', ClientIdList: ['sts.amazonaws.com'] },
  });
  template.resourceCountIs('Custom::AWSCDKOpenIdConnectProvider', 0);
  template.resourceCountIs('AWS::IAM::Role', 2);
});

describe.each(['staging', 'production'])('the %s deploy role', env => {
  const account = '<AWS::AccountId>';

  test('trusts only the master branch of this one repository', () => {
    const { Statement } = roleOf(env).AssumeRolePolicyDocument;
    expect(Statement).toHaveLength(1);
    expect(Statement[0]).toMatchObject({ Effect: 'Allow', Action: 'sts:AssumeRoleWithWebIdentity' });
    expect(plain(Statement[0].Principal.Federated)).toBe('<Provider.Arn>');
    expect(Statement[0].Condition).toEqual({ StringEquals: {
      'token.actions.githubusercontent.com:aud': 'sts.amazonaws.com',
      'token.actions.githubusercontent.com:sub': 'repo:Oprych22@6968690/motorway-signs@123:ref:refs/heads/master',
    } });
  });

  test('may use the CDK roles and look at its own environment, nothing else', () => {
    expect(roleOf(env).ManagedPolicyArns).toBeUndefined();
    const regional = (service: string, rest: string) => `arn:aws:${service}:eu-north-1:${account}:${rest}`;
    const prefix = env === 'staging' ? 'StagingRole' : 'ProductionRole';
    const statements = statementsOf(template, prefix);
    const found = Object.fromEntries(statements.map(s => [`${s.effect === 'Deny' ? 'not ' : ''}${s.actions.join()}`, s.resources]));
    expect(Object.keys(found)).toHaveLength(statements.length);
    const bucket = `arn:aws:s3:::motorway-signs-${env}-site-${account}`;
    expect(found).toEqual({
      'sts:AssumeRole': ['deploy', 'file-publishing', 'lookup']
        .map(r => `arn:aws:iam::${account}:role/cdk-hnb659fds-${r}-role-${account}-eu-north-1`),
      'lambda:InvokeFunction': [
        regional('lambda', `function:motorway-signs-${env}-collector`),
        // For the smoke test, which starts nothing in production.
        ...(env === 'staging' ? ['history', 'nightly', 'roadworks-publish'].map(f => regional('lambda', `function:motorway-signs-staging-${f}`)) : []),
        regional('lambda', `function:motorway-signs-${env}-source-*`),
      ],
      'dynamodb:GetItem': [regional('dynamodb', `table/motorway-signs-${env}-state`)],
      'cloudformation:DescribeStacks': ['data', 'history', 'pipeline', ...(env === 'staging' ? ['roadworks'] : []), 'site', 'sources']
        .map(s => regional('cloudformation', `stack/motorway-signs-${env}-${s}/*`)),
      'scheduler:GetSchedule': [regional('scheduler', `schedule/default/motorway-signs-${env}-collect`)],
      // The page and the tiles. The live files and the history are the Lambdas' alone.
      's3:ListBucket': [bucket], 's3:PutObject': [`${bucket}/*`], 'not s3:*': [`${bucket}/history/*`, `${bucket}/live/*`],
    });
  });

  test('its ARN is an output and it carries its own tags', () => {
    template.hasOutput(env === 'staging' ? 'StagingRoleArn' : 'ProductionRoleArn', { Value: Match.anyValue() });
    expect(roleOf(env).Tags).toEqual(expect.arrayContaining([
      { Key: 'env', Value: env }, { Key: 'project', Value: 'motorway-signs' },
    ]));
  });
});

test('everything is tagged', () => {
  expect(template.findResources('AWS::IAM::OIDCProvider').Provider!.Properties.Tags).toContainEqual({ Key: 'project', Value: 'motorway-signs' });
});

test('warns while the repository id is not known, because no deploy would be let in', () => {
  const warnings = (repoId: string | null) =>
    Annotations.fromStack(new GithubStack(testApp(), { repoId })).findWarning('*', Match.stringLikeRegexp('repository id'));
  expect(warnings(null)).toHaveLength(1);
  expect(warnings('123')).toHaveLength(0);
});
