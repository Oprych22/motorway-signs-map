import { execFileSync } from 'node:child_process';
import { createSign } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import { receive } from '../../src/roadworks/receive.ts';
import { PERMIT_TOPIC, snsVerifier } from '../../src/roadworks/sns.ts';

let key: string;
let certificate: string;
beforeAll(() => {
  const folder = mkdtempSync(path.join(tmpdir(), 'sns-'));
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2', '-subj', '/CN=test', '-keyout', `${folder}/key.pem`, '-out', `${folder}/cert.pem`], { stdio: 'ignore' });
  [key, certificate] = ['key', 'cert'].map(name => readFileSync(`${folder}/${name}.pem`, 'utf8')) as [string, string];
  rmSync(folder, { recursive: true });
});

const CERT = 'https://sns.eu-west-2.amazonaws.com/SimpleNotificationService-a86cb10b4e1f29c941702d737128f7b6.pem';
const LINK = `https://sns.eu-west-2.amazonaws.com/?Action=ConfirmSubscription&TopicArn=${PERMIT_TOPIC}&Token=abc`;
const WORK = JSON.stringify({ event_type: 'WORK_START', object_data: { work_status_ref: 'in_progress' } });

/** Signed as AWS documents it, written out here again on purpose. */
function signed(fields: Record<string, string>, version = '1'): Record<string, string> {
  const e: Record<string, string> = { Type: 'Notification', MessageId: 'm-1', TopicArn: PERMIT_TOPIC, Message: WORK, Timestamp: new Date().toISOString(), ...fields };
  const names = e.Type === 'Notification' ? ['Message', 'MessageId', 'Subject', 'Timestamp', 'TopicArn', 'Type'] : ['Message', 'MessageId', 'SubscribeURL', 'Timestamp', 'Token', 'TopicArn', 'Type'];
  const text = names.filter(n => n in e).map(n => `${n}\n${e[n]}\n`).join('');
  return { SigningCertURL: CERT, ...e, SignatureVersion: version, Signature: createSign(version === '1' ? 'RSA-SHA1' : 'RSA-SHA256').update(text).sign(key, 'base64') };
}

const fetchText = vi.fn<(url: string) => Promise<string>>();
const queue = vi.fn<(message: string) => Promise<void>>();
const confirm = vi.fn<(url: string) => Promise<void>>();
let verify: ReturnType<typeof snsVerifier>;
beforeEach(() => {
  vi.resetAllMocks();
  fetchText.mockImplementation(async () => certificate);
  verify = snsVerifier(fetchText);
});
const post = (body: unknown) => receive(typeof body === 'string' ? body : JSON.stringify(body), { verify, confirm, queue, now: () => new Date() });

describe('a message that Amazon signed', () => {
  test.each(['1', '2'])('goes on the queue as it came, signature version %s', async version => {
    expect(await post(signed({}, version))).toEqual({ status: 200, outcome: 'queued' });
    expect(queue).toHaveBeenCalledExactlyOnceWith(WORK);
  });

  test('with a subject; and the certificate is fetched once', async () => {
    await post(signed({ Subject: 'x' }));
    await post(signed({}));
    expect(queue).toHaveBeenCalledTimes(2);
    expect(fetchText).toHaveBeenCalledExactlyOnceWith(CERT);
  });

  test('about a plan is left out; one that cannot be read goes on', async () => {
    const plan = JSON.stringify({ event_type: 'PERMIT_GRANTED', object_data: { work_status_ref: 'planned' } });
    expect((await post(signed({ Message: plan }))).outcome).toBe('left out');
    expect(queue).not.toHaveBeenCalled();
    expect((await post(signed({ Message: 'oops' }))).outcome).toBe('queued');
  });

  test('to confirm the subscription: the link is called', async () => {
    expect(await post(signed({ Type: 'SubscriptionConfirmation', Token: 'abc', SubscribeURL: LINK }))).toEqual({ status: 200, outcome: 'confirmed' });
    expect(confirm).toHaveBeenCalledExactlyOnceWith(LINK);
  });

  test('that we stopped is only noted', async () => {
    expect(await post(signed({ Type: 'UnsubscribeConfirmation', Token: 'abc', SubscribeURL: LINK }))).toMatchObject({ status: 200, outcome: 'other' });
    expect(confirm).not.toHaveBeenCalled();
  });
});

describe('refused, and nothing is fetched, called or queued', () => {
  test.each<[string, () => unknown]>([
    ['not JSON', () => 'hello'],
    ['null', () => 'null'],
    ['something else', () => ({ a: 1 })],
    ['another topic', () => signed({ TopicArn: 'arn:aws:sns:eu-west-2:111111111111:prod-permit-topic' })],
    ['a day old', () => signed({ Timestamp: new Date(Date.now() - 25 * 3_600_000).toISOString() })],
    ['no real time', () => signed({ Timestamp: 'soon' })],
    ['a certificate from elsewhere', () => signed({ SigningCertURL: 'https://sns.eu-west-2.amazonaws.com.example.com/SimpleNotificationService-a.pem' })],
    ['a certificate from a bucket', () => signed({ SigningCertURL: 'https://s3.eu-west-2.amazonaws.com/x/SimpleNotificationService-a.pem' })],
    ['a certificate over http', () => signed({ SigningCertURL: CERT.replace('https', 'http') })],
    ['an unknown signature version', () => ({ ...signed({}), SignatureVersion: '3' })],
  ])('%s', async (_what, body) => {
    expect(await post(body())).toMatchObject({ status: 403, outcome: 'refused' });
    for (const call of [fetchText, confirm, queue]) expect(call).not.toHaveBeenCalled();
  });

  test('a changed message, and a signed confirmation with a link to elsewhere', async () => {
    expect((await post({ ...signed({}), Message: '{}' })).status).toBe(403);
    expect((await post(signed({ Type: 'SubscriptionConfirmation', Token: 'a', SubscribeURL: 'https://example.com/?Action=ConfirmSubscription' }))).status).toBe(403);
    for (const call of [confirm, queue]) expect(call).not.toHaveBeenCalled();
  });
});

test('when the queue or the certificate fails it throws, so that SNS tries again', async () => {
  queue.mockRejectedValueOnce(new Error('queue down'));
  await expect(post(signed({}))).rejects.toThrow('queue down');
  verify = snsVerifier(async () => { throw new Error('no certificate'); });
  await expect(post(signed({}))).rejects.toThrow('no certificate');
});
