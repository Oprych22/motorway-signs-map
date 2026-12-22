import { GetParameterCommand, SSMClient } from '@aws-sdk/client-ssm';
import { mockClient } from 'aws-sdk-client-mock';
import { beforeEach, expect, test } from 'vitest';
import { parameterKey } from '../../src/sources/key.ts';

const ssm = mockClient(SSMClient);
beforeEach(() => { ssm.reset(); });
const key = () => parameterKey(new SSMClient({}), '/some/name');
const calls = () => ssm.commandCalls(GetParameterCommand);

test('reads the key decrypted, once, without stray whitespace', async () => {
  ssm.on(GetParameterCommand, { Name: '/some/name', WithDecryption: true }).resolves({ Parameter: { Value: 'k1\n' } });
  const k = key();
  expect([await k.get(), await k.get()]).toEqual(['k1', 'k1']);
  expect(calls()).toHaveLength(1);
});

test('a failed read is not remembered', async () => {
  ssm.on(GetParameterCommand).rejectsOnce(new Error('throttled')).resolves({ Parameter: { Value: 'k1' } });
  const k = key();
  await expect(k.get()).rejects.toThrow('throttled');
  expect(await k.get()).toBe('k1');
});

test('forget makes the next get read again, so a rotated key is picked up', async () => {
  ssm.on(GetParameterCommand).resolvesOnce({ Parameter: { Value: 'old' } }).resolves({ Parameter: { Value: 'new' } });
  const k = key();
  expect(await k.get()).toBe('old');
  k.forget();
  expect(await k.get()).toBe('new');
});

test('an empty parameter rejects', async () => {
  ssm.on(GetParameterCommand).resolves({ Parameter: { Value: ' ' } });
  await expect(key().get()).rejects.toThrow(/\/some\/name is empty/);
});
