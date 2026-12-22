import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import { isSourceName, overdue, type Environment } from '../events/registry.ts';
import type { Freshness, SourceName } from '../events/types.ts';
import { dynamoEventStore } from '../store/events.ts';
import { required } from './env.ts';

const events = dynamoEventStore(DynamoDBDocumentClient.from(new DynamoDBClient({})), required('SOURCES_TABLE'));
const environment = readEnvironment(required('ENVIRONMENT'));
const wanted = required('SOURCES').split(',').map(readName);

function readEnvironment(value: string): Environment {
  if (value !== 'staging' && value !== 'production') throw new Error(`ENVIRONMENT must be staging or production, not ${value}`);
  return value;
}

function readName(value: string): SourceName {
  if (!isSourceName(value)) throw new Error(`SOURCES names something that is not a source: ${value}`);
  return value;
}

/** Fails when any source is late. The alarm watches for that, and the error in the log says which. */
export const handler = async (): Promise<void> => {
  const fresh = new Map<SourceName, Freshness>();
  for (const f of await Promise.all(wanted.map(name => events.readFreshness(name)))) if (f) fresh.set(f.source, f);

  const late = overdue(new Date(), wanted, fresh, environment).map(name => {
    const okAt = fresh.get(name)?.okAt;
    return `${name} (${okAt === undefined ? 'never succeeded' : `last succeeded ${okAt}`})`;
  });
  if (late.length > 0) throw new Error(`Late sources: ${late.join(', ')}`);
};
