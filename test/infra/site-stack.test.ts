import { readFileSync } from 'node:fs';
import { Match, Template } from 'aws-cdk-lib/assertions';
import { describe, expect, test } from 'vitest';
import { NO_CERTIFICATE, production, staging, type SiteConfig } from '../../infra/config.ts';
import { SiteStack } from '../../infra/site-stack.ts';
import { expectTagged, plain, testApp } from './helpers.ts';

const certificateArn = 'arn:aws:acm:us-east-1:123456789012:certificate/test';
const build = (site: Partial<SiteConfig> = {}) =>
  {
  const { domain, password } = staging.site!;
  return new SiteStack(testApp(), staging, { domain, password, certificateArn, ...site });
};

const stack = build();
const template = Template.fromStack(stack);
const open = Template.fromStack(build({ password: false }));

const only = (from: Template, type: string): any => {
  const found = Object.values(from.findResources(type));
  expect(found).toHaveLength(1);
  return found[0];
};
const distribution = (from = template) => only(from, 'AWS::CloudFront::Distribution').Properties.DistributionConfig;
const behaviours = (from = template) => [distribution(from).DefaultCacheBehavior, ...distribution(from).CacheBehaviors];
const headers = (from = template) => only(from, 'AWS::CloudFront::ResponseHeadersPolicy').Properties.ResponseHeadersPolicyConfig;

describe('bucket', () => {
  test('is private, versioned and kept, under a name that others can know', () => {
    const bucket = only(template, 'AWS::S3::Bucket');
    expect(plain(bucket.Properties.BucketName)).toBe('motorway-signs-staging-site-<AWS::AccountId>');
    expect(bucket.Properties.PublicAccessBlockConfiguration).toEqual({
      BlockPublicAcls: true, BlockPublicPolicy: true, IgnorePublicAcls: true, RestrictPublicBuckets: true,
    });
    expect(bucket.Properties.VersioningConfiguration).toEqual({ Status: 'Enabled' });
    // Kept when the stack goes, but not when making the stack fails: its fixed name would block the next try.
    expect(bucket.DeletionPolicy).toBe('RetainExceptOnCreate');
    expect(bucket.UpdateReplacePolicy).toBe('Retain');
  });

  test('only this distribution can read it, and nobody without SSL', () => {
    const { Statement } = only(template, 'AWS::S3::BucketPolicy').Properties.PolicyDocument;
    expect(Statement).toHaveLength(2);
    expect(Statement[0]).toMatchObject({
      Effect: 'Deny', Action: 's3:*', Principal: { AWS: '*' }, Condition: { Bool: { 'aws:SecureTransport': 'false' } },
    });
    expect(Statement[1]).toMatchObject({
      Effect: 'Allow', Action: 's3:GetObject', Principal: { Service: 'cloudfront.amazonaws.com' },
      Condition: { StringEquals: { 'AWS:SourceArn': expect.anything() } },
    });
    const [id] = Object.keys(template.findResources('AWS::CloudFront::Distribution'));
    expect(plain(Statement[1].Condition.StringEquals['AWS:SourceArn'])).toContain(`:distribution/<${id}>`);
    expect(only(template, 'AWS::CloudFront::OriginAccessControl').Properties.OriginAccessControlConfig).toMatchObject({
      OriginAccessControlOriginType: 's3', SigningBehavior: 'always', SigningProtocol: 'sigv4',
    });
    expect(distribution().Origins).toHaveLength(1);
    expect(distribution().Origins[0].OriginAccessControlId).toBeDefined();
  });

  test("no current file ever expires, but staging's history; old versions do, those of files written often soonest", () => {
    const rules = only(template, 'AWS::S3::Bucket').Properties.LifecycleConfiguration.Rules;
    expect(rules.find((r: any) => r.Prefix === 'history/').ExpirationInDays).toBe(14);
    const ofProduction = Template.fromStack(new SiteStack(testApp(), production, { ...production.site!, certificateArn }));
    expect(only(ofProduction, 'AWS::S3::Bucket').Properties.LifecycleConfiguration.Rules.find((r: any) => r.Prefix === 'history/').ExpirationInDays).toBeUndefined();
    for (const rule of rules.filter((r: any) => r.Prefix !== 'history/')) {
      expect(rule.ExpirationInDays).toBeUndefined();
      expect(rule.ExpirationDate).toBeUndefined();
    }
    expect(rules).toEqual([
      expect.objectContaining({ Prefix: 'live/', NoncurrentVersionExpiration: { NoncurrentDays: 1 } }),
      expect.objectContaining({ Prefix: 'history/', NoncurrentVersionExpiration: { NoncurrentDays: 1 } }),
      expect.objectContaining({
        NoncurrentVersionExpiration: { NoncurrentDays: 30 }, AbortIncompleteMultipartUpload: { DaysAfterInitiation: 7 },
      }),
    ]);
  });
});

describe('distribution', () => {
  test('uses the domain and certificate of the config, TLS 1.2, HTTP/2 and 3, and the cheapest price class', () => {
    expect(distribution()).toMatchObject({
      Aliases: ['signs-staging.bromputers.co.uk'],
      ViewerCertificate: { AcmCertificateArn: certificateArn, MinimumProtocolVersion: 'TLSv1.2_2021', SslSupportMethod: 'sni-only' },
      HttpVersion: 'http2and3',
      PriceClass: 'PriceClass_100',
      DefaultRootObject: 'index.html',
    });
  });

  test('every behaviour sends http to https and has the security headers', () => {
    for (const behaviour of behaviours()) {
      expect(behaviour.ViewerProtocolPolicy).toBe('redirect-to-https');
      expect(behaviour.ResponseHeadersPolicyId).toBeDefined();
    }
  });

  test('compresses everything but the tiles, which are read by byte range', () => {
    expect(distribution().DefaultCacheBehavior.Compress).toBe(true);
    expect(distribution().CacheBehaviors.map((b: any) => [b.PathPattern, b.Compress])).toEqual([['/tiles/*', false]]);
  });

  test('caches for as long as the file in S3 says, and by its path alone', () => {
    const policies = template.findResources('AWS::CloudFront::CachePolicy');
    const of = (behaviour: any) => policies[behaviour.CachePolicyId.Ref]!.Properties.CachePolicyConfig;
    for (const behaviour of behaviours()) {
      const compressed = behaviour.PathPattern !== '/tiles/*';
      expect(of(behaviour)).toMatchObject({
        MinTTL: 0, DefaultTTL: 0, MaxTTL: 31_536_000,
        ParametersInCacheKeyAndForwardedToOrigin: {
          // A forwarded Host header would break the signed requests to S3; Authorization must stay at the edge.
          HeadersConfig: { HeaderBehavior: 'none' },
          CookiesConfig: { CookieBehavior: 'none' },
          QueryStringsConfig: { QueryStringBehavior: 'none' },
          EnableAcceptEncodingGzip: compressed, EnableAcceptEncodingBrotli: compressed,
        },
      });
      expect(behaviour.OriginRequestPolicyId).toBeUndefined();
    }
  });

  test('a path that does not exist gets a small page with status 404, not the error of S3', () => {
    expect(distribution().CustomErrorResponses).toEqual([
      { ErrorCode: 403, ResponseCode: 404, ResponsePagePath: '/404.html', ErrorCachingMinTTL: 10 },
    ]);
  });

  test('runs nothing but CloudFront Functions at the edge', () => {
    for (const behaviour of behaviours()) expect(behaviour.LambdaFunctionAssociations).toBeUndefined();
    template.resourceCountIs('AWS::Lambda::Function', 0);
    template.resourceCountIs('AWS::CloudWatch::Alarm', 0);
  });
});

describe('the address for Street Manager', () => {
  const receiver = 'abc.lambda-url.eu-north-1.on.aws';
  const withReceiver = Template.fromStack(build({ roadworksReceiver: receiver }));
  const route = distribution(withReceiver).CacheBehaviors.find((b: any) => b.PathPattern === '/street-manager');

  test('goes to the receiver, without the password, which Amazon SNS cannot give', () => {
    const origin = distribution(withReceiver).Origins.find((o: any) => o.Id === route.TargetOriginId);
    expect(origin).toMatchObject({ DomainName: receiver, CustomOriginConfig: { OriginProtocolPolicy: 'https-only', OriginSSLProtocols: ['TLSv1.2'] } });
    expect(route.FunctionAssociations).toBeUndefined();
    expect(route.ViewerProtocolPolicy).toBe('https-only');
  });

  test('takes posts, keeps nothing, and passes on everything but the host, which a function address refuses', () => {
    expect(route.AllowedMethods).toContain('POST');
    // Amazon's own policies: CachingDisabled and AllViewerExceptHostHeader.
    expect(route.CachePolicyId).toBe('4135ea2d-6df8-44a3-9df3-4b5a84be39ad');
    expect(route.OriginRequestPolicyId).toBe('b689b0a8-53d0-40ab-baf2-68738e2966ac');
  });

  test('everything else still asks for the password', () => {
    for (const b of behaviours(withReceiver).filter((b: any) => b !== route)) expect(b.FunctionAssociations).toHaveLength(1);
  });

  test('is not there without a receiver', () => {
    expect(distribution().CacheBehaviors.map((b: any) => b.PathPattern)).toEqual(['/tiles/*']);
  });
});

describe('headers', () => {
  const policy = () => headers().SecurityHeadersConfig.ContentSecurityPolicy.ContentSecurityPolicy as string;

  test('HSTS, nosniff, referrer and a content policy', () => {
    expect(headers().SecurityHeadersConfig).toMatchObject({
      StrictTransportSecurity: { AccessControlMaxAgeSec: 31_536_000, Override: true },
      ContentTypeOptions: { Override: true },
      ReferrerPolicy: { ReferrerPolicy: 'strict-origin-when-cross-origin', Override: true },
      ContentSecurityPolicy: { Override: true },
    });
  });

  test('the content policy lets in nothing from outside and no inline code', () => {
    const rules = Object.fromEntries(policy().split('; ').map(rule => [rule.split(' ')[0], rule.split(' ').slice(1)]));
    expect(rules).toEqual({
      'default-src': ["'self'"],
      'img-src': ["'self'", 'data:', 'blob:'],
      'object-src': ["'none'"],
      'base-uri': ["'none'"],
      'form-action': ["'none'"],
      'frame-ancestors': ["'none'"],
    });
  });

  test('the preview on the home network uses the same policy', () => {
    expect(readFileSync(new URL('../../tools/home-preview/nginx.conf', import.meta.url), 'utf8'))
      .toContain(`Content-Security-Policy "${policy()}"`);
  });

  test('noindex only where there is a password', () => {
    expect(headers().CustomHeadersConfig.Items).toEqual([{ Header: 'X-Robots-Tag', Value: 'noindex', Override: true }]);
    expect(headers(open).CustomHeadersConfig).toBeUndefined();
  });
});

describe('password', () => {
  test('is checked on every behaviour, by the function with the key value store', () => {
    const [id] = Object.keys(template.findResources('AWS::CloudFront::Function'));
    expect(behaviours()).toHaveLength(2);
    for (const behaviour of behaviours())
      expect(behaviour.FunctionAssociations).toEqual([{ EventType: 'viewer-request', FunctionARN: { 'Fn::GetAtt': [id, 'FunctionARN'] } }]);
    const { Properties } = only(template, 'AWS::CloudFront::Function');
    const [store] = Object.keys(template.findResources('AWS::CloudFront::KeyValueStore'));
    expect(Properties).toMatchObject({
      Name: 'motorway-signs-staging-password', AutoPublish: true,
      FunctionCode: readFileSync(new URL('../../infra/password.js', import.meta.url), 'utf8'),
      FunctionConfig: { Runtime: 'cloudfront-js-2.0', KeyValueStoreAssociations: [{ KeyValueStoreARN: { 'Fn::GetAtt': [store, 'Arn'] } }] },
    });
  });

  test('the store is made empty, so that no password is in the template', () => {
    expect(only(template, 'AWS::CloudFront::KeyValueStore').Properties.ImportSource).toBeUndefined();
  });

  test('without one there is no function and no store', () => {
    for (const behaviour of behaviours(open)) expect(behaviour.FunctionAssociations).toBeUndefined();
    open.resourceCountIs('AWS::CloudFront::Function', 0);
    open.resourceCountIs('AWS::CloudFront::KeyValueStore', 0);
    expect(Object.keys(open.findOutputs('*'))).not.toContain('KeyValueStoreArn');
  });
});

test('names its addresses and the store as outputs', () => {
  expect(stack.stackName).toBe('motorway-signs-staging-site');
  template.hasOutput('SiteUrl', { Value: 'https://signs-staging.bromputers.co.uk' });
  template.hasOutput('DistributionDomain', { Value: Match.anyValue() });
  template.hasOutput('KeyValueStoreArn', { Value: Match.anyValue() });
});

test('everything is tagged', () => { expectTagged(template, 'staging'); });

describe('the stand-in certificate', () => {
  const synth = (arn: string, context = {}) => () =>
    Template.fromStack(new SiteStack(testApp(context), staging, { ...staging.site!, certificateArn: arn }));

  test('is an error, which stops a deploy before it reaches AWS', () => {
    expect(synth(NO_CERTIFICATE)).toThrow(/has no certificate yet.*infra\/config\.ts/);
    expect(synth(certificateArn)).not.toThrow();
  });

  test('is fine for npm run synth, and for nothing else', () => {
    expect(synth(NO_CERTIFICATE, { synthOnly: 'true' })).not.toThrow();
    const read = (path: string) => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8');
    const { scripts } = JSON.parse(read('package.json')) as { scripts: Record<string, string> };
    expect(Object.entries(scripts).filter(([, s]) => s.includes('synthOnly')).map(([name]) => name)).toEqual(['synth']);
    for (const path of ['cdk.json', '.github/workflows/ci.yml', '.github/workflows/deploy-production.yml'])
      expect(read(path)).not.toContain('synthOnly');
  });
});

