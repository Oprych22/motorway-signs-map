import { readFileSync } from 'node:fs';
import { App } from 'aws-cdk-lib';
import type { Template } from 'aws-cdk-lib/assertions';
import { expect } from 'vitest';

const cdkJson = JSON.parse(readFileSync(new URL('../../cdk.json', import.meta.url), 'utf8')) as {
  context: Record<string, unknown>;
};

/** An app with the real feature flags, but without running esbuild: `npm run synth` proves the bundling. */
export const testApp = (context: Record<string, unknown> = {}) =>
  new App({ context: { ...cdkJson.context, 'aws:cdk:bundling-stacks': [], ...context } });

/** CloudFormation has no tags for these. Anything not listed must be tagged. */
const UNTAGGABLE = new Set([
  'AWS::IAM::Policy', 'AWS::S3::BucketPolicy', 'AWS::SNS::Subscription', 'AWS::SNS::TopicPolicy',
  'AWS::Scheduler::Schedule', 'AWS::SQS::QueuePolicy', 'AWS::Lambda::EventInvokeConfig', 'AWS::Lambda::Permission', 'Custom::Budget',
  'AWS::CloudFront::OriginAccessControl', 'AWS::CloudFront::CachePolicy', 'AWS::CloudFront::ResponseHeadersPolicy',
  'AWS::Glue::Database', 'AWS::Glue::Table', 'AWS::Lambda::Url',
]);

export function expectTagged(template: Template, env: string): void {
  const resources = Object.entries(template.toJSON().Resources as Record<string, any>);
  expect(resources.length).toBeGreaterThan(0);
  for (const [name, r] of resources) {
    if (UNTAGGABLE.has(r.Type)) continue;
    // A few types take their tags as a map, not a list.
    if (r.Type === 'AWS::Pipes::Pipe') {
      expect(r.Properties?.Tags ?? {}, `${name} (${r.Type})`).toMatchObject({ env, project: 'motorway-signs' });
      continue;
    }
    expect(r.Properties?.Tags ?? [], `${name} (${r.Type})`).toEqual(expect.arrayContaining([
      { Key: 'env', Value: env }, { Key: 'project', Value: 'motorway-signs' },
    ]));
  }
}

/** CloudFormation builds strings with account ids and ARNs out of parts; put them back together. */
export function plain(value: any): string {
  if (typeof value === 'string') return value;
  if (value['Fn::Join']) return value['Fn::Join'][1].map(plain).join(value['Fn::Join'][0]);
  if (value.Ref) return `<${value.Ref}>`;
  if (value['Fn::GetAtt']) return `<${value['Fn::GetAtt'].join('.')}>`;
  if (value['Fn::GetStackOutput']) return `<${value['Fn::GetStackOutput'].StackName}.${value['Fn::GetStackOutput'].OutputName}>`;
  throw new Error(`Cannot read ${JSON.stringify(value)}`);
}

/** Every statement of every inline policy attached to the role whose logical id starts with `role`. */
export function statementsOf(template: Template, role: string): { effect: string; actions: string[]; resources: string[]; condition?: any }[] {
  return Object.values(template.findResources('AWS::IAM::Policy'))
    .filter(p => p.Properties.Roles.some((r: any) => r.Ref?.startsWith(role)))
    .flatMap(p => p.Properties.PolicyDocument.Statement)
    .map((s: any) => ({
      effect: s.Effect,
      actions: [s.Action].flat(),
      resources: [s.Resource].flat().map(plain),
      ...(s.Condition ? { condition: s.Condition } : {}),
    }));
}
