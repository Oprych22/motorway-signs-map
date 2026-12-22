import { fileURLToPath } from 'node:url';
import { Duration, RemovalPolicy, type Stack } from 'aws-cdk-lib';
import { PolicyStatement, Role, ServicePrincipal } from 'aws-cdk-lib/aws-iam';
import { Architecture, Runtime } from 'aws-cdk-lib/aws-lambda';
import { NodejsFunction, type ICommandHooks } from 'aws-cdk-lib/aws-lambda-nodejs';
import { LogGroup, RetentionDays } from 'aws-cdk-lib/aws-logs';
import type { IBucket } from 'aws-cdk-lib/aws-s3';
import { KEY_PARAM } from './config.ts';

/**
 * A Lambda whose role can write its own log and nothing else until told otherwise. Everything is made
 * directly in the stack under ids that start with `id`: changing that would replace what is deployed.
 */
export function lambda(
  stack: Stack, id: string, functionName: string, file: string, environment: Record<string, string>,
  options: { maxEventAge?: Duration; timeout?: Duration; memorySize?: number; copyFiles?: string[] } = {},
): NodejsFunction {
  const { copyFiles: files, ...rest } = options;
  const logGroup = new LogGroup(stack, `${id}Logs`, {
    logGroupName: `/aws/lambda/${functionName}`,
    retention: RetentionDays.TWO_WEEKS,
    removalPolicy: RemovalPolicy.DESTROY,
  });
  const role = new Role(stack, `${id}Role`, { assumedBy: new ServicePrincipal('lambda.amazonaws.com') });
  logGroup.grantWrite(role);
  return new NodejsFunction(stack, id, {
    functionName,
    role,
    logGroup,
    entry: fileURLToPath(new URL(`../src/handlers/${file}`, import.meta.url)),
    runtime: Runtime.NODEJS_24_X,
    architecture: Architecture.ARM_64,
    memorySize: 1024,
    // Under a minute, so two scheduled runs never overlap.
    timeout: Duration.seconds(50),
    retryAttempts: 0,
    ...rest,
    environment: { ...environment, NODE_OPTIONS: '--enable-source-maps' },
    // The SDK goes in the bundle: what was tested is what runs.
    bundling: {
      externalModules: [], minify: true, sourceMap: true, target: 'node24',
      ...(files ? { commandHooks: copyFiles(files) } : {}),
    },
  });
}

/** Copies data files (absolute paths) next to the handler, in the bundle. */
export const copyFiles = (files: string[]): Required<ICommandHooks> => ({
  beforeBundling: () => [],
  beforeInstall: () => [],
  afterBundling: (_input: string, output: string) => files.map(f => `cp "${f}" "${output}/"`),
});

/** Permission to read the National Highways key. Production only. */
export const readKey = (stack: Stack) => new PolicyStatement({
  actions: ['ssm:GetParameter'],
  resources: [`arn:aws:ssm:${stack.region}:${stack.account}:parameter${KEY_PARAM}`],
});

/** Permission to play back the captures under one prefix. */
export const readCaptures = (bucket: IBucket, prefix: string) => [
  new PolicyStatement({ actions: ['s3:GetObject'], resources: [bucket.arnForObjects(`${prefix}*`)] }),
  new PolicyStatement({
    actions: ['s3:ListBucket'],
    resources: [bucket.bucketArn],
    conditions: { StringLike: { 's3:prefix': `${prefix}*` } },
  }),
];
