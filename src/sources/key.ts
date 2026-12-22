import { GetParameterCommand, type SSMClient } from '@aws-sdk/client-ssm';

/** A secret kept in SSM Parameter Store, read once and held in memory only. */
export function parameterKey(ssm: SSMClient, name: string): { get: () => Promise<string>; forget: () => void } {
  let cached: string | undefined;
  return {
    async get() {
      if (cached === undefined) {
        const { Parameter } = await ssm.send(new GetParameterCommand({ Name: name, WithDecryption: true }));
        const value = Parameter?.Value?.trim();
        if (!value) throw new Error(`The parameter ${name} is empty`);
        cached = value;
      }
      return cached;
    },
    forget() { cached = undefined; },
  };
}
