import { App } from 'aws-cdk-lib';
import { BudgetStack } from './budget-stack.ts';
import { alertEmail, GITHUB, hasHistory, hasRoadworks, production, staging } from './config.ts';
import { DataStack } from './data-stack.ts';
import { GithubStack } from './github-stack.ts';
import { HistoryStack } from './history-stack.ts';
import { PipelineStack } from './pipeline-stack.ts';
import { RoadworksStack } from './roadworks-stack.ts';
import { SiteStack } from './site-stack.ts';
import { SourcesStack } from './sources-stack.ts';

const app = new App();
const email = alertEmail();

for (const config of [staging, production]) {
  const data = new DataStack(app, config);
  const site = config.site ? new SiteStack(app, config, config.site) : undefined;
  const { alerts } = new PipelineStack(app, config, { data, siteBucket: site?.bucket, alertEmail: email });
  new SourcesStack(app, config, { data, alerts, siteBucket: site?.bucket });
  if (site && hasHistory(config)) new HistoryStack(app, config, { data, alerts, siteBucket: site.bucket });
  if (site && hasRoadworks(config)) new RoadworksStack(app, config, { alerts, siteBucket: site.bucket });
}
new BudgetStack(app, { alertEmail: email });
new GithubStack(app, { repoId: GITHUB.repoId });
