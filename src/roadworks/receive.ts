import { matters } from './read.ts';
import { confirmAddress, NotVerified, readEnvelope, type Envelope } from './sns.ts';

export interface Received { status: number; outcome: 'queued' | 'left out' | 'confirmed' | 'other' | 'refused'; why?: string }

/**
 * One post from outside. Everything but a refusal and what is thrown counts as taken: SNS sends it again only
 * after an error. The message goes on as it came, so that one we cannot read waits among the dead letters and is not lost.
 */
export async function receive(body: string, d: {
  verify(e: Envelope, now: Date): Promise<void>; confirm(url: string): Promise<void>; queue(message: string): Promise<void>; now: () => Date;
}): Promise<Received> {
  try {
    const envelope = readEnvelope(body);
    await d.verify(envelope, d.now());
    if (envelope.Type === 'SubscriptionConfirmation') {
      await d.confirm(confirmAddress(envelope));
      return { status: 200, outcome: 'confirmed' };
    }
    if (envelope.Type !== 'Notification') return { status: 200, outcome: 'other', why: envelope.Type };
    let message: unknown;
    try {
      message = JSON.parse(envelope.Message);
    } catch {
      message = undefined; // the store refuses it, and an alarm tells
    }
    if (!matters(message)) return { status: 200, outcome: 'left out' };
    await d.queue(envelope.Message);
    return { status: 200, outcome: 'queued' };
  } catch (e) {
    if (e instanceof NotVerified) return { status: 403, outcome: 'refused', why: e.message };
    throw e;
  }
}
