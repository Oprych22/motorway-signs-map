import { createVerify, X509Certificate } from 'node:crypto';

/** Street Manager's topic for permits. It also has one for activities and one for section 58, which we do not take. */
export const PERMIT_TOPIC = 'arn:aws:sns:eu-west-2:287813576808:prod-permit-topic';
const HOST = 'sns.eu-west-2.amazonaws.com';
/** SNS gives up long before this. An older one is a copy that somebody kept. */
const MAX_AGE_MS = 24 * 3_600_000;
const AHEAD_MS = 15 * 60_000;

export interface Envelope {
  Type: string;
  MessageId: string;
  TopicArn: string;
  Message: string;
  Timestamp: string;
  SignatureVersion: string;
  Signature: string;
  SigningCertURL: string;
  Subject?: string;
  Token?: string;
  SubscribeURL?: string;
}

/** The sender is not who it should be. */
export class NotVerified extends Error {}

const NEEDED = ['Type', 'MessageId', 'TopicArn', 'Message', 'Timestamp', 'SignatureVersion', 'Signature', 'SigningCertURL'] as const;

export function readEnvelope(body: string): Envelope {
  let content: unknown;
  try {
    content = JSON.parse(body);
  } catch {
    throw new NotVerified('not JSON');
  }
  const fields = content as Record<string, unknown> | null;
  if (typeof fields !== 'object' || fields === null || !NEEDED.every(key => typeof fields[key] === 'string')) throw new NotVerified('not an SNS message');
  return fields as unknown as Envelope;
}

/** The fields that are signed, in the order that AWS gives, each name and value on a line of its own. */
function signedText(e: Envelope): string {
  const keys: (keyof Envelope)[] = e.Type === 'Notification'
    ? ['Message', 'MessageId', 'Subject', 'Timestamp', 'TopicArn', 'Type']
    : ['Message', 'MessageId', 'SubscribeURL', 'Timestamp', 'Token', 'TopicArn', 'Type'];
  return keys.filter(key => e[key] !== undefined).map(key => `${key}\n${e[key]}\n`).join('');
}

function onAmazon(address: string | undefined): URL | null {
  const url = URL.parse(address ?? '');
  return url?.protocol === 'https:' && url.host === HOST && url.username === '' && url.password === '' ? url : null;
}

/**
 * Throws `NotVerified` unless Amazon signed this for Street Manager's permit topic, not long ago. The certificate is only ever
 * fetched from Amazon's own address, and kept. When it cannot be had, that is another error: SNS should try again.
 */
export function snsVerifier(fetchText: (url: string) => Promise<string>): (e: Envelope, now: Date) => Promise<void> {
  const certificates = new Map<string, X509Certificate>();
  return async (e, now) => {
    if (e.TopicArn !== PERMIT_TOPIC) throw new NotVerified('another topic');
    const age = now.getTime() - Date.parse(e.Timestamp);
    if (!(age <= MAX_AGE_MS && age >= -AHEAD_MS)) throw new NotVerified('too old');
    const url = onAmazon(e.SigningCertURL);
    if (!url || !/^\/SimpleNotificationService-[0-9a-f]+\.pem$/.test(url.pathname) || url.search !== '') throw new NotVerified('a certificate from elsewhere');
    const algorithm = { 1: 'RSA-SHA1', 2: 'RSA-SHA256' }[e.SignatureVersion];
    if (!algorithm) throw new NotVerified('an unknown kind of signature');
    let certificate = certificates.get(url.href);
    if (!certificate) {
      certificate = new X509Certificate(await fetchText(url.href));
      certificates.set(url.href, certificate);
    }
    if (now > new Date(certificate.validTo) || now < new Date(certificate.validFrom)) throw new NotVerified('a certificate out of date');
    if (!createVerify(algorithm).update(signedText(e), 'utf8').verify(certificate.publicKey, e.Signature, 'base64')) throw new NotVerified('a wrong signature');
  };
}

/** The address that confirms our subscription, only when it is Amazon's. Call it after the check of the signature. */
export function confirmAddress(e: Envelope): string {
  const url = onAmazon(e.SubscribeURL);
  if (!url || url.searchParams.get('Action') !== 'ConfirmSubscription' || url.searchParams.get('TopicArn') !== PERMIT_TOPIC) {
    throw new NotVerified('a confirmation link from elsewhere');
  }
  return url.href;
}
