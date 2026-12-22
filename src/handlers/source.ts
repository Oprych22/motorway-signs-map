import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { S3Client } from '@aws-sdk/client-s3';
import { SSMClient } from '@aws-sdk/client-ssm';
import { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import { collectSource } from '../events/collect.ts';
import { isSourceName, SOURCES } from '../events/registry.ts';
import type { SourceName } from '../events/types.ts';
import { closuresSource } from '../sources/closures.ts';
import { httpSource } from '../sources/http.ts';
import { parameterKey } from '../sources/key.ts';
import { limitsSource } from '../sources/limits.ts';
import { replaySource } from '../sources/replay.ts';
import { shiftClosures } from '../sources/shift-closures.ts';
import { shiftLimits } from '../sources/shift-limits.ts';
import type { SnapshotSource } from '../sources/source.ts';
import { takingTurns } from '../sources/turns.ts';
import { weatherSource } from '../sources/weather.ts';
import { dynamoCallLog } from '../store/calls.ts';
import { dynamoEventStore } from '../store/events.ts';
import { saveRaw } from '../store/raw.ts';
import { required } from './env.ts';

/** `reset` drops whatever must be read again after a failed run. */
interface Chosen { source: SnapshotSource; reset: () => void }

const s3 = new S3Client({});
const bucket = required('RAW_BUCKET');
const db = DynamoDBDocumentClient.from(new DynamoDBClient({}));
const table = required('SOURCES_TABLE');
const events = dynamoEventStore(db, table);
const name = sourceName(required('SOURCE_NAME'));
const { source, reset } = chooseSource(name);

function sourceName(value: string): SourceName {
  if (!isSourceName(value)) throw new Error(`SOURCE_NAME is not a source: ${value}`);
  return value;
}

function chooseSource(wanted: SourceName): Chosen {
  const open = (opened: SnapshotSource): Chosen => ({ source: opened, reset: () => {} });
  switch (wanted) {
    case 'floods':
      return open(httpSource({ url: 'https://environment.data.gov.uk/flood-monitoring/id/floods', as: 'json' }));
    case 'tfl':
      return open(httpSource({ url: 'https://api.tfl.gov.uk/Road/all/Disruption', as: 'json' }));
    case 'holidays':
      return open(httpSource({ url: 'https://www.gov.uk/bank-holidays.json', as: 'json' }));
    case 'warnings':
      return open(httpSource({ url: 'https://www.metoffice.gov.uk/public/data/PWSCache/WarningsRSS/Region/UK', as: 'text' }));
    case 'weather':
      return open(weatherSource());
    case 'closures-planned':
      return chooseNationalHighways(access => closuresSource({ type: 'planned', ...access }), shiftClosures);
    case 'closures-unplanned':
      return chooseNationalHighways(access => closuresSource({ type: 'unplanned', ...access }), shiftClosures);
    case 'speed-limits-planned':
      return chooseNationalHighways(access => limitsSource({ type: 'planned', ...access }), shiftLimits);
    case 'speed-limits-unplanned':
      return chooseNationalHighways(access => limitsSource({ type: 'unplanned', ...access }), shiftLimits);
  }
}

/** These need the National Highways key, which staging does not have: it plays captures back, moved onto today. */
function chooseNationalHighways(
  ask: (access: { getKey: () => Promise<string>; fetch: typeof fetch }) => SnapshotSource, transform: typeof shiftClosures,
): Chosen {
  const from = required('SOURCE');
  switch (from) {
    case 'nh': {
      const key = parameterKey(new SSMClient({}), required('NH_KEY_PARAM'));
      return { source: takingTurns(dynamoCallLog(db, table), counted => ask({ getKey: key.get, fetch: counted })), reset: key.forget };
    }
    case 'replay':
      return {
        source: replaySource({ s3, bucket, prefix: required('REPLAY_PREFIX'), transform }),
        reset: () => {},
      };
    default:
      throw new Error(`SOURCE must be nh or replay, not ${from}`);
  }
}

/** One run of the one source this Lambda is for. A throw leaves it unmarked, and in time the checker notices. */
export const handler = async (): ReturnType<typeof collectSource> => {
  try {
    return await collectSource({
      definition: SOURCES[name].definition,
      source,
      saveRaw: (at, pages) => saveRaw(s3, bucket, `raw/${name}/`, at, pages),
      events,
      now: () => new Date(),
    });
  } catch (e) {
    // The key may have been rotated since this Lambda started.
    reset();
    throw e;
  }
};
