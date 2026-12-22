import { fileURLToPath } from 'node:url';
import { Annotations, CfnOutput, Duration, RemovalPolicy, Stack } from 'aws-cdk-lib';
import { Certificate } from 'aws-cdk-lib/aws-certificatemanager';
import {
  AllowedMethods, CachePolicy, Distribution, Function, FunctionCode, FunctionEventType, FunctionRuntime, HeadersReferrerPolicy, HttpVersion,
  KeyValueStore, OriginRequestPolicy, PriceClass, ResponseHeadersPolicy, SecurityPolicyProtocol, ViewerProtocolPolicy, type AddBehaviorOptions,
} from 'aws-cdk-lib/aws-cloudfront';
import { HttpOrigin, S3BucketOrigin } from 'aws-cdk-lib/aws-cloudfront-origins';
import { BlockPublicAccess, Bucket, CfnBucket } from 'aws-cdk-lib/aws-s3';
import type { Construct } from 'constructs';
import { awsEnv, names, NO_CERTIFICATE, PROJECT, STREET_MANAGER_PATH, tagStack, type EnvConfig, type SiteConfig } from './config.ts';

/** Nothing from other addresses, and no inline scripts or styles. The map engine makes images from data: and blob:. The browser tests send it too. */
export const CONTENT_POLICY = [
  "default-src 'self'",
  "img-src 'self' data: blob:",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join('; ');

/**
 * The website: a private bucket behind CloudFront. The Lambdas put their files in the bucket (live/ and
 * history/), scripts/deploy-site.sh (the page) and scripts/upload-tiles.sh (tiles/). CDK puts nothing there.
 */
export class SiteStack extends Stack {
  readonly bucket: Bucket;

  constructor(scope: Construct, config: EnvConfig, site: SiteConfig) {
    const name = names(config.name);
    super(scope, name.siteStack, { env: awsEnv, description: `Motorway signs ${config.name} - website` });

    // An error stops cdk deploy before it calls AWS, but only for this stack. `npm run synth` sets synthOnly.
    if (site.certificateArn === NO_CERTIFICATE && this.node.tryGetContext('synthOnly') !== 'true') {
      Annotations.of(this).addError(
        `${site.domain} has no certificate yet. Request one in us-east-1 and put its ARN in infra/config.ts before deploying.`);
    }

    this.bucket = new Bucket(this, 'SiteBucket', {
      bucketName: name.siteBucket(this.account),
      blockPublicAccess: BlockPublicAccess.BLOCK_ALL,
      enforceSSL: true,
      versioned: true,
      // Kept, except when making the stack fails: the name is fixed, so a left-over bucket would block the next try.
      removalPolicy: RemovalPolicy.RETAIN_ON_UPDATE_OR_DELETE,
      lifecycleRules: [
        // latest.json is written every minute. Only replaced versions go: the files in use never expire.
        { id: 'expire-old-live-versions', prefix: 'live/', noncurrentVersionExpiration: Duration.days(1) },
        // The newest hours are written again every 15 minutes, and all can be made again from the raw snapshots.
        {
          id: 'expire-old-history-versions', prefix: 'history/', noncurrentVersionExpiration: Duration.days(1),
          ...(config.name === 'staging' ? { expiration: Duration.days(14) } : {}),
        },
        {
          id: 'expire-old-versions',
          noncurrentVersionExpiration: Duration.days(30),
          abortIncompleteMultipartUploadAfter: Duration.days(7),
        },
      ],
    });

    // The traffic reader runs when live/latest.json is written (pipeline stack). Set on the bucket itself:
    // `eventBridgeEnabled` would add a custom resource with a Lambda of its own to do the same.
    (this.bucket.node.defaultChild as CfnBucket).notificationConfiguration = {
      eventBridgeConfiguration: { eventBridgeEnabled: true },
    };

    // As long as the Cache-Control of each file in S3 says. Not the managed policy of that name: it passes the Host
    // header on, which S3 refuses on signed requests.
    const cachePolicy = (id: string, compressed: boolean) => new CachePolicy(this, id, {
      minTtl: Duration.seconds(0),
      defaultTtl: Duration.seconds(0),
      maxTtl: Duration.days(365),
      enableAcceptEncodingGzip: compressed,
      enableAcceptEncodingBrotli: compressed,
    });

    const behaviour: AddBehaviorOptions = {
      viewerProtocolPolicy: ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
      responseHeadersPolicy: new ResponseHeadersPolicy(this, 'Headers', {
        securityHeadersBehavior: {
          strictTransportSecurity: { accessControlMaxAge: Duration.days(365), includeSubdomains: false, override: true },
          contentTypeOptions: { override: true },
          referrerPolicy: { referrerPolicy: HeadersReferrerPolicy.STRICT_ORIGIN_WHEN_CROSS_ORIGIN, override: true },
          contentSecurityPolicy: { contentSecurityPolicy: CONTENT_POLICY, override: true },
        },
        ...(site.password
          ? { customHeadersBehavior: { customHeaders: [{ header: 'X-Robots-Tag', value: 'noindex', override: true }] } }
          : {}),
      }),
      ...(site.password ? { functionAssociations: [this.passwordCheck(config)] } : {}),
    };

    const origin = S3BucketOrigin.withOriginAccessControl(this.bucket);
    const distribution = new Distribution(this, 'Distribution', {
      comment: `Motorway signs ${config.name}`,
      domainNames: [site.domain],
      certificate: Certificate.fromCertificateArn(this, 'Certificate', site.certificateArn),
      minimumProtocolVersion: SecurityPolicyProtocol.TLS_V1_2_2021,
      httpVersion: HttpVersion.HTTP2_AND_3,
      priceClass: PriceClass.PRICE_CLASS_100,
      defaultRootObject: 'index.html',
      defaultBehavior: { ...behaviour, origin, cachePolicy: cachePolicy('FileCache', true), compress: true },
      additionalBehaviors: {
        // The browser asks for pieces by byte range, which only fit the file as it is.
        '/tiles/*': { ...behaviour, origin, cachePolicy: cachePolicy('TileCache', false), compress: false },
        // No password: Amazon SNS cannot give one, and the receiver refuses whatever Amazon has not signed.
        ...(site.roadworksReceiver ? {
          [STREET_MANAGER_PATH]: {
            origin: new HttpOrigin(site.roadworksReceiver),
            viewerProtocolPolicy: ViewerProtocolPolicy.HTTPS_ONLY,
            allowedMethods: AllowedMethods.ALLOW_ALL,
            cachePolicy: CachePolicy.CACHING_DISABLED,
            originRequestPolicy: OriginRequestPolicy.ALL_VIEWER_EXCEPT_HOST_HEADER,
          },
        } : {}),
      },
      // S3 says 403 for a file that does not exist, because CloudFront may not list the bucket. A small page of its own says so.
      errorResponses: [{ httpStatus: 403, responseHttpStatus: 404, responsePagePath: '/404.html', ttl: Duration.seconds(10) }],
    });

    new CfnOutput(this, 'SiteUrl', { value: `https://${site.domain}` });
    new CfnOutput(this, 'DistributionDomain', { value: distribution.distributionDomainName });
    tagStack(this, config.name);
  }

  /** The store starts empty, and until the password is put in by hand nobody gets in. */
  private passwordCheck(config: EnvConfig) {
    const store = new KeyValueStore(this, 'PasswordStore', {
      keyValueStoreName: `${PROJECT}-${config.name}-password`,
      comment: 'The login for the site, under auth. Put there by hand',
    });
    new CfnOutput(this, 'KeyValueStoreArn', { value: store.keyValueStoreArn });
    return {
      eventType: FunctionEventType.VIEWER_REQUEST,
      function: new Function(this, 'Password', {
        functionName: `${PROJECT}-${config.name}-password`,
        comment: 'Asks for the password before anything is served',
        code: FunctionCode.fromFile({ filePath: fileURLToPath(new URL('./password.js', import.meta.url)) }),
        runtime: FunctionRuntime.JS_2_0,
        keyValueStore: store,
      }),
    };
  }
}
