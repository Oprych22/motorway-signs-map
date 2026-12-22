import { Tags, type Stack } from 'aws-cdk-lib';
import { SOURCE_NAMES } from '../src/events/registry.ts';
import type { SourceName } from '../src/events/types.ts';

export interface EnvConfig {
  name: 'staging' | 'production';
  /** Only production may call National Highways: the limit of 10 calls a minute is per key. */
  source: 'nh' | 'replay';
  /** Whether the collector runs every minute. */
  scheduleEnabled: boolean;
  /** The other sources to collect. Those of National Highways also need `scheduleEnabled`: see `activeSources`. */
  sources: SourceName[];
  /** The website, or null for none. Without one the collector publishes no live files either. */
  site: SiteConfig | null;
  /** The day of the closures capture this environment plays back, shown on the page as a replay. Never in production. */
  closuresReplayOf?: string;
  /**
   * Whether the past is kept and shown: the history jobs, replay and the page of problem areas. Needs a site. The
   * licence allows showing it to everyone (https://developer.data.nationalhighways.co.uk/terms, paragraph 19, read 2026-12-19).
   */
  history: boolean;
  /** Local roadworks, which Street Manager sends to us. Needs a site, and a sign-up by hand (RUNBOOK, Roadworks). */
  roadworks: boolean;
}

export interface SiteConfig {
  domain: string;
  /** From us-east-1, the only Region that CloudFront takes certificates from. */
  certificateArn: string;
  /** Whether visitors need a password. Wherever recorded signs are shown, they do; production is open to everyone. */
  password: boolean;
  /**
   * The host of the roadworks receiver's own address, from the output `ReceiverUrl` of the roadworks stack. Street Manager is given
   * `https://<domain>/street-manager` instead: the form for signing up refuses Amazon's address (403). By hand, as the site stack comes first.
   */
  roadworksReceiver?: string;
}

/** Where Street Manager posts, on the domain of the site. */
export const STREET_MANAGER_PATH = '/street-manager';

/**
 * NOT A REAL CERTIFICATE. It stands in until the real one has been requested, so that the stacks can be built and
 * tested. SiteStack refuses to deploy with it.
 */
export const NO_CERTIFICATE = 'arn:aws:acm:us-east-1:000000000000:certificate/not-requested-yet';

export const staging: EnvConfig = {
  name: 'staging',
  source: 'replay',
  scheduleEnabled: true,
  sources: SOURCE_NAMES,
  // Requested 2026-12-17, checked by a DNS record in Cloudflare that renewals use too: keep that record.
  site: {
    domain: 'signs-staging.bromputers.co.uk',
    certificateArn: 'arn:aws:acm:us-east-1:216833405117:certificate/fb2222b6-eaf0-4cf5-9e45-7655f018d1f1',
    password: true,
    roadworksReceiver: 'ucw3qe3tfer7cjjfelwy3m5o3u0sukdq.lambda-url.eu-north-1.on.aws',
  },
  closuresReplayOf: '2026-12-15',
  history: true,
  roadworks: true,
};

/**
 * Collects the signs and closures since 2026-12-18: National Highways said it is fine "for now" (Michael, 2026-12-18),
 * and he said to switch it on; the speed limits with stage 5, on his word of 2026-12-19. Other sources are switched on
 * one by one, once he has named them. The website was behind a password from 2026-12-18 and is open to everyone since the
 * launch, on his word of 2026-12-19 (RUNBOOK, Launch).
 */
export const production: EnvConfig = {
  name: 'production',
  source: 'nh',
  scheduleEnabled: true,
  sources: ['floods', 'holidays', 'closures-planned', 'closures-unplanned', 'speed-limits-planned', 'speed-limits-unplanned'],
  // Requested 2026-12-18, checked by a DNS record in Cloudflare that renewals use too: keep that record.
  site: {
    domain: 'signs.bromputers.co.uk',
    certificateArn: 'arn:aws:acm:us-east-1:216833405117:certificate/686cff5c-209b-4ae0-a283-b6a718887593',
    password: false,
  },
  history: true,
  // Waits for a time on staging, and for Michael's word.
  roadworks: false,
};

/** The sources that ask National Highways, with the key of the signs. */
const NATIONAL_HIGHWAYS: SourceName[] = ['closures-planned', 'closures-unplanned', 'speed-limits-planned', 'speed-limits-unplanned'];
export const needsNationalHighways = (source: SourceName): boolean => NATIONAL_HIGHWAYS.includes(source);

/** The sources that really run. Those of National Highways wait for the same switch as the signs. */
export const activeSources = (config: EnvConfig): SourceName[] =>
  config.sources.filter(source => config.scheduleEnabled || !needsNationalHighways(source));

export const PROJECT = 'motorway-signs';
/** The AWS project allows this Region only. */
export const REGION = 'eu-north-1';
/** The National Highways key, put there by hand (RUNBOOK); CDK only knows its name. */
export const KEY_PARAM = `/${PROJECT}/production/nh-api-key`;

/**
 * Who may deploy. The ids are public, and change if the repository is ever re-created. Check them with
 * `gh api repos/Oprych22/motorway-signs/actions/oidc/customization/sub`.
 */
export const GITHUB = { owner: 'Oprych22', ownerId: '6968690', repo: 'motorway-signs', repoId: '1498328172' as string | null };

/** Account from the credentials in use; without any (pull request checks) the templates stay generic. */
export const awsEnv = { account: process.env.CDK_DEFAULT_ACCOUNT, region: REGION };

/** Names that other stacks and the smoke test need to know before the resource exists. */
export const names = (env: EnvConfig['name']) => ({
  dataStack: `${PROJECT}-${env}-data`,
  siteStack: `${PROJECT}-${env}-site`,
  /** Bucket names are shared by all of AWS, so this one carries the account. */
  siteBucket: (account: string) => `${PROJECT}-${env}-site-${account}`,
  pipelineStack: `${PROJECT}-${env}-pipeline`,
  collector: `${PROJECT}-${env}-collector`,
  contract: `${PROJECT}-${env}-contract`,
  closuresContract: `${PROJECT}-${env}-contract-closures`,
  limitsContract: `${PROJECT}-${env}-contract-limits`,
  schedule: `${PROJECT}-${env}-collect`,
  stateTable: `${PROJECT}-${env}-state`,
  sourcesStack: `${PROJECT}-${env}-sources`,
  sourcesTable: `${PROJECT}-${env}-sources`,
  /** The Lambda and the schedule of one source. */
  source: (source: SourceName) => `${PROJECT}-${env}-source-${source}`,
  sourceCheck: `${PROJECT}-${env}-source-check`,
  sourcesLate: `${PROJECT}-${env}-sources-late`,
  /** The traffic reader, its queue and the rule that feeds it share one name. */
  trafficReader: `${PROJECT}-${env}-traffic`,
  trafficQueue: `${PROJECT}-${env}-traffic`,
  trafficDeadLetters: `${PROJECT}-${env}-traffic-dead`,
  /** The issues reader, its queue, the pipe and the schedule that feed it share one name. */
  issuesReader: `${PROJECT}-${env}-issues`,
  issuesQueue: `${PROJECT}-${env}-issues`,
  issuesDeadLetters: `${PROJECT}-${env}-issues-dead`,
  issuesPipe: `${PROJECT}-${env}-issues`,
  historyStack: `${PROJECT}-${env}-history`,
  /** The Lambda and its schedule. */
  history: `${PROJECT}-${env}-history`,
  nightly: `${PROJECT}-${env}-nightly`,
  historyWorkgroup: `${PROJECT}-${env}-history`,
  /** Glue and Athena want no hyphens. */
  historyDatabase: `${PROJECT}_${env}`.replaceAll('-', '_'),
  roadworksStack: `${PROJECT}-${env}-roadworks`,
  roadworksTable: `${PROJECT}-${env}-roadworks`,
  roadworksQueue: `${PROJECT}-${env}-roadworks`,
  roadworksDeadLetters: `${PROJECT}-${env}-roadworks-dead`,
  roadworksReceive: `${PROJECT}-${env}-roadworks-receive`,
  roadworksStore: `${PROJECT}-${env}-roadworks-store`,
  /** The Lambda and its schedule. */
  roadworksPublish: `${PROJECT}-${env}-roadworks-publish`,
});

/** The user name that goes with the password of the site. Not a secret. */
export const SITE_USER = 'signs';

/** History is shown on the site, so without one there is none. */
export const hasHistory = (config: EnvConfig): boolean => config.history && config.site !== null;

/** They are only made for the page. */
export const hasRoadworks = (config: EnvConfig): boolean => config.roadworks && config.site !== null;

/** The stacks of one environment, in the order they are deployed. The workflows and the smoke test read them here. */
export function stacksOf(config: EnvConfig): string[] {
  const { dataStack, siteStack, pipelineStack, sourcesStack, historyStack, roadworksStack } = names(config.name);
  return [
    dataStack, ...(config.site ? [siteStack] : []), pipelineStack, sourcesStack,
    ...(hasHistory(config) ? [historyStack] : []), ...(hasRoadworks(config) ? [roadworksStack] : []),
  ];
}

/** Shared stacks (budget, GitHub) have no environment of their own and are tagged production. */
export function tagStack(stack: Stack, env: EnvConfig['name']): void {
  Tags.of(stack).add('project', PROJECT);
  Tags.of(stack).add('env', env);
}

export function alertEmail(env: Record<string, string | undefined> = process.env): string {
  const address = env.ALERT_EMAIL;
  if (!address) throw new Error('Set ALERT_EMAIL to the address that alarms and budget warnings should go to');
  return address;
}
