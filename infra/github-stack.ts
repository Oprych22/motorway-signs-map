import { Annotations, CfnOutput, Duration, RemovalPolicy, Stack, Tags } from 'aws-cdk-lib';
import { CfnOIDCProvider, Effect, PolicyStatement, Role, WebIdentityPrincipal } from 'aws-cdk-lib/aws-iam';
import type { Construct } from 'constructs';
import { awsEnv, GITHUB, hasHistory, hasRoadworks, names, production, PROJECT, stacksOf, staging, tagStack } from './config.ts';

const ISSUER = 'token.actions.githubusercontent.com';

/**
 * Lets GitHub Actions deploy without stored AWS keys: one role per environment, for the master branch
 * of this repository only. Deployed by hand, never by the workflows it lets in.
 */
export class GithubStack extends Stack {
  constructor(scope: Construct, props: { repoId: string | null }) {
    super(scope, `${PROJECT}-github`, { env: awsEnv, description: 'Motorway signs roles for GitHub Actions' });

    if (props.repoId === null) {
      Annotations.of(this).addWarningV2(
        'motorway-signs:no-repo-id',
        'The GitHub repository id is not set in infra/config.ts, so these roles would let no workflow in.',
      );
    }
    // Repositories made since July 2026 identify themselves by name and id, so that a deleted and
    // re-created name cannot inherit the trust.
    const subject = `repo:${GITHUB.owner}@${GITHUB.ownerId}/${GITHUB.repo}@${props.repoId ?? 'not-set'}:ref:refs/heads/master`;

    // An account can have only one provider for GitHub. It outlives this stack, because other projects
    // (the recruiter platform, for one) have to share it.
    const provider = new CfnOIDCProvider(this, 'Provider', { url: `https://${ISSUER}`, clientIdList: ['sts.amazonaws.com'] });
    provider.applyRemovalPolicy(RemovalPolicy.RETAIN);

    tagStack(this, 'production');
    const arn = (service: string, rest: string) => `arn:aws:${service}:${this.region}:${this.account}:${rest}`;

    for (const config of [staging, production]) {
      const env = config.name;
      const name = names(env);
      const id = env === 'staging' ? 'StagingRole' : 'ProductionRole';
      const role = new Role(this, id, {
        roleName: `${PROJECT}-deploy-${env}`,
        description: `GitHub Actions deploys of motorway signs ${env}`,
        maxSessionDuration: Duration.hours(1),
        assumedBy: new WebIdentityPrincipal(provider.attrArn, {
          StringEquals: { [`${ISSUER}:aud`]: 'sts.amazonaws.com', [`${ISSUER}:sub`]: subject },
        }),
      });
      const allow = (action: string, resources: string[]) => {
        role.addToPolicy(new PolicyStatement({ actions: [action], resources }));
      };

      // Deploying: whatever `cdk deploy` can do, through the roles CDK made for it.
      allow('sts:AssumeRole', ['deploy', 'file-publishing', 'lookup'].map(kind =>
        `arn:aws:iam::${this.account}:role/cdk-hnb659fds-${kind}-role-${this.account}-${this.region}`));
      // Checking afterwards: scripts/smoke.sh.
      allow('lambda:InvokeFunction', [
        arn('lambda', `function:${name.collector}`),
        arn('lambda', `function:${PROJECT}-${env}-source-*`),
        // The smoke test starts nothing in production.
        ...(env === 'staging' && hasHistory(config) ? [name.history, name.nightly].map(f => arn('lambda', `function:${f}`)) : []),
        ...(env === 'staging' && hasRoadworks(config) ? [arn('lambda', `function:${name.roadworksPublish}`)] : []),
      ]);
      allow('dynamodb:GetItem', [arn('dynamodb', `table/${name.stateTable}`)]);
      allow('cloudformation:DescribeStacks', stacksOf(config).map(s => arn('cloudformation', `stack/${s}/*`)));
      allow('scheduler:GetSchedule', [arn('scheduler', `schedule/default/${name.schedule}`)]);
      // The page: scripts/deploy-site.sh. It may look for the tiles and add files, but not read or delete any,
      // and the live files and the history are the Lambdas' alone.
      if (config.site) {
        const bucket = `arn:aws:s3:::${name.siteBucket(this.account)}`;
        allow('s3:ListBucket', [bucket]);
        allow('s3:PutObject', [`${bucket}/*`]);
        role.addToPolicy(new PolicyStatement({ effect: Effect.DENY, actions: ['s3:*'], resources: [`${bucket}/history/*`, `${bucket}/live/*`] }));
      }

      Tags.of(role).add('env', env);
      new CfnOutput(this, `${id}Arn`, { value: role.roleArn });
    }
  }
}
