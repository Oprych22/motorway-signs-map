import type { Environment } from '../events/registry.ts';

/** A setting the Lambda cannot run without. */
export function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`The environment variable ${name} is not set`);
  return value;
}

/** Which environment this Lambda is in. */
export function environment(): Environment {
  const value = required('ENVIRONMENT');
  if (value !== 'staging' && value !== 'production') throw new Error(`ENVIRONMENT is not one: ${value}`);
  return value;
}
