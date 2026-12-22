import { SendMessageCommand, SQSClient } from '@aws-sdk/client-sqs';
import type { LambdaFunctionURLHandler } from 'aws-lambda';
import { receive } from '../roadworks/receive.ts';
import { snsVerifier } from '../roadworks/sns.ts';
import { required } from './env.ts';

const sqs = new SQSClient({});
const queueUrl = required('QUEUE_URL');

async function get(url: string): Promise<string> {
  // Amazon answers itself: a redirect to somewhere else is not followed.
  const answer = await fetch(url, { signal: AbortSignal.timeout(5_000), redirect: 'error' });
  if (!answer.ok) throw new Error(`${new URL(url).host} answered ${answer.status}`);
  return answer.text();
}
const verify = snsVerifier(get);

/** Street Manager's messages, by way of Amazon SNS. Open to everyone, so everything is refused until the signature is right. */
export const handler: LambdaFunctionURLHandler = async event => {
  if (event.requestContext.http.method !== 'POST') return { statusCode: 405, headers: { Allow: 'POST' } };
  const body = event.isBase64Encoded ? Buffer.from(event.body ?? '', 'base64').toString('utf8') : (event.body ?? '');
  const { status, outcome, why } = await receive(body, {
    verify,
    confirm: async url => { await get(url); },
    queue: async message => { await sqs.send(new SendMessageCommand({ QueueUrl: queueUrl, MessageBody: message })); },
    now: () => new Date(),
  });
  // Not the ordinary ones: they are a million a month. Never the link that confirms, as whoever has it can use it.
  if (outcome !== 'queued' && outcome !== 'left out') process.stdout.write(`${JSON.stringify({ outcome, why })}\n`);
  return { statusCode: status };
};
