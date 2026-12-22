import { GetObjectCommand, ListObjectsV2Command, S3Client } from '@aws-sdk/client-s3';
import { GetParameterCommand, SSMClient } from '@aws-sdk/client-ssm';
import { mockClient } from 'aws-sdk-client-mock';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { checkClosures, checkContract, checkLimits, handler } from '../../src/handlers/contract.ts';
import { ShapeError } from '../../src/signs/parse.ts';
import { packCapture } from '../../src/store/capture.ts';
import { loadClosures, loadFixture, loadLimits } from '../fixtures/load.ts';

const source = (pages: unknown[]) => ({ fetchPages: async () => pages });

test('passes on the real capture', async () => {
  expect(await checkContract(source(loadFixture()))).toEqual({ signCount: 3890 });
});

test('throws when the shape is wrong', async () => {
  await expect(checkContract(source([{ signs: [] }]))).rejects.toThrow(ShapeError);
});

test('throws when hardly any sign is lit', async () => {
  const pages = structuredClone(loadFixture()) as any[];
  for (const page of pages)
    for (const record of page.D2Payload.vmsControllerStatus)
      record.vmsStatus[0].vmsStatus.vmsMessage[0].vmsMessage.displayAreaSettings[0].displayAreaSettings = {};
  await expect(checkContract(source(pages))).rejects.toThrow(/0 signs are lit/);
});

test.each([
  ['type', 'messageInformationType'],
  ['direction', 'supplementaryPositionalDescriptionExtensionG'],
  ['place', 'locationDescription'],
])('throws when most signs have lost their %s', async (name, field) => {
  const pages = JSON.parse(JSON.stringify(loadFixture()).replaceAll(`"${field}":`, '"renamed":')) as unknown[];
  await expect(checkContract(source(pages))).rejects.toThrow(new RegExp(`no ${name}`));
});

test('throws on fewer than 3000 signs', async () => {
  await expect(checkContract(source(loadFixture().slice(0, 3)))).rejects.toThrow(/fewer than 3000/);
});

describe('checkClosures', () => {
  const { planned, unplanned } = loadClosures();
  const publication = (situation: unknown[]) => [{ D2Payload: { situation } }];

  test('passes on the real capture', async () => {
    expect(await checkClosures(source(planned), source(unplanned))).toEqual({ planned: 826, unplanned: 1 });
  });

  test('throws when the planned list looks cut short', async () => {
    await expect(checkClosures(source(planned.slice(0, 1)), source(unplanned))).rejects.toThrow(/cut short/);
  });

  test('one unreadable time does not matter, most of them do', async () => {
    const spoil = (r: any) => { r.validity.validityTimeSpecification.overallStartTime = '2026-12-15T20:00:00'; };
    expect((await checkClosures(closures(60, 1, spoil), source(unplanned))).planned).toBe(60);
    await expect(checkClosures(closures(60, 31, spoil), source(unplanned))).rejects.toThrow(/have no start/);
  });

  test('a road network without unplanned closures is fine', async () => {
    expect((await checkClosures(source(planned), source(publication([])))).unplanned).toBe(0);
  });

  /** `n` closures with every detail, the first `poor` of them without one. */
  const closures = (n: number, poor = 0, without: (record: any) => void = () => {}) => source(publication(
    Array.from({ length: n }, (_, i) => {
      const record = {
        idG: 'r',
        validity: { validityTimeSpecification: { overallStartTime: '2026-12-15T20:00:00Z', overallEndTime: '2026-12-16T06:00:00Z' } },
        locationReference: { locLinearLocation: {
          gmlLineString: { locGmlLineString: { posList: '51.1 -0.1 51.2 -0.2' } },
          supplementaryPositionalDescription: { locationDescription: 'M1 northbound between J1 and J2' },
        } },
      };
      if (i < poor) without(record);
      return { idG: `s${i}`, situationRecord: [{ sitRoadOrCarriagewayOrLaneManagement: record }] };
    })));

  test('throws on fewer than 50 planned', async () => {
    await expect(checkClosures(closures(49), source(unplanned))).rejects.toThrow(/49 planned closures, fewer than 50/);
    expect((await checkClosures(closures(50), source(unplanned))).planned).toBe(50);
  });

  test.each<[string, (record: any) => void]>([
    ['place', r => { delete r.locationReference.locLinearLocation.supplementaryPositionalDescription; }],
    ['start', r => { delete r.validity.validityTimeSpecification.overallStartTime; }],
    ['end', r => { delete r.validity.validityTimeSpecification.overallEndTime; }],
    ['line', r => { delete r.locationReference.locLinearLocation.gmlLineString; }],
  ])('throws when most planned closures have lost their %s', async (field, without) => {
    await expect(checkClosures(closures(60, 31, without), source(unplanned)))
      .rejects.toThrow(`31 of 60 planned closures have no ${field}`);
    expect((await checkClosures(closures(60, 30, without), source(unplanned))).planned).toBe(60);
  });

  test('an unplanned closure may lack details, as there may be only one', async () => {
    const bare = closures(1, 1, r => { delete r.validity; delete r.locationReference; });
    expect((await checkClosures(source(planned), bare)).unplanned).toBe(1);
  });

  test('throws when the shape of either is wrong', async () => {
    await expect(checkClosures(source([{}]), source(unplanned))).rejects.toThrow(ShapeError);
    await expect(checkClosures(source(planned), source([{}]))).rejects.toThrow(ShapeError);
  });
});

describe('checkLimits', () => {
  const { planned, unplanned } = loadLimits();
  const none = [{ D2Payload: { situation: [] } }];
  /** The capture with every record changed. */
  const changed = (pages: unknown[], change: (record: any) => void) => {
    const copy = structuredClone(pages) as any[];
    for (const s of copy.flatMap(p => p.D2Payload.situation)) for (const r of s.situationRecord) change(r.sitSpeedManagement);
    return source(copy);
  };

  test('the capture passes, and a night without limits on signs is a good night', async () => {
    expect(await checkLimits(source(planned), source(unplanned))).toEqual({ plannedLimits: 41, unplannedLimits: 53 });
    expect(await checkLimits(source(planned), source(none))).toEqual({ plannedLimits: 41, unplannedLimits: 0 });
  });

  test('hardly any roadworks limits means that the feed has changed', async () => {
    await expect(checkLimits(source(none), source(unplanned))).rejects.toThrow(/0 planned speed limits in force, fewer than 5/);
    const renamed = changed(planned, r => { r.validity = { status: 'active' }; });
    await expect(checkLimits(renamed, source(unplanned))).rejects.toThrow(/fewer than 5/);
  });

  test('speeds in another unit, or gone, are noticed in either list', async () => {
    const inMph = (r: any) => { r.temporarySpeedLimit = Math.round(r.temporarySpeedLimit / 1.609344); };
    await expect(checkLimits(changed(planned, inMph), source(unplanned))).rejects.toThrow(/planned speed limits have no speed/);
    await expect(checkLimits(source(planned), changed(unplanned, inMph))).rejects.toThrow(/speed limits on signs have no speed/);
    await expect(checkLimits(source(planned), changed(unplanned, r => { delete r.locationReference; }))).rejects.toThrow(/have no place/);
  });
});

describe('the handler', () => {
  const asked: string[] = [];
  beforeEach(() => {
    asked.length = 0;
    mockClient(SSMClient).on(GetParameterCommand).resolves({ Parameter: { Value: 'k' } });
    vi.stubEnv('NH_KEY_PARAM', '/key');
    const { planned, unplanned } = loadClosures();
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      asked.push(url);
      // The planned list's last page: its first is full and would look cut short.
      const pages = url.endsWith('=planned') ? planned.slice(-1) : url.includes('=unplanned&') ? unplanned : [{}];
      return new Response(JSON.stringify(pages[0]));
    }));
  });
  afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

  test('checks the closures when asked to', async () => {
    const result = await handler({ check: 'closures' });
    expect(result).toEqual({ planned: expect.any(Number), unplanned: 1 });
    expect(asked.toSorted()).toEqual([
      'https://api.data.nationalhighways.co.uk/roads/v2.0/closures?closureType=planned',
      expect.stringMatching(/closures\?closureType=unplanned&startDateTime=[\dT:-]{19}&endDateTime=[\dT:-]{19}$/),
    ]);
  });

  test.each([undefined, null, {}, { 'detail-type': 'Scheduled Event', source: 'aws.scheduler' }])('checks the signs for %j', async event => {
    // The stubbed answer is no sign page: reaching the sign parser is the point.
    await expect(handler(event)).rejects.toThrow(ShapeError);
    expect(asked).toEqual(['https://api.data.nationalhighways.co.uk/dvms/v1.0/vms']);
  });

  test.each(['signs', '', null])('refuses an unknown check %j and asks nobody', async check => {
    await expect(handler({ check })).rejects.toThrow(/Unknown check/);
    expect(asked).toEqual([]);
  });

  describe('while production collects, it reads the copies the collector kept and asks nobody', () => {
    const s3 = mockClient(S3Client);
    const listed: string[] = [];
    beforeEach(() => {
      listed.length = 0;
      s3.reset();
      vi.stubEnv('RAW_BUCKET', 'raw');
      const { planned, unplanned } = loadClosures();
      const limits = loadLimits();
      const kept: Record<string, unknown[]> = { 'raw/signs/': loadFixture(), 'raw/closures-planned/': planned,
        'raw/closures-unplanned/': unplanned, 'raw/speed-limits-planned/': limits.planned, 'raw/speed-limits-unplanned/': limits.unplanned };
      s3.on(ListObjectsV2Command).callsFake(({ Prefix }: { Prefix: string }) => {
        listed.push(Prefix);
        return { Contents: [{ Key: `${Prefix}2026/12/18/0300.json.gz` }] };
      });
      s3.on(GetObjectCommand).callsFake(({ Key }: { Key: string }) => ({
        Body: { transformToByteArray: async () => packCapture({ fetchedAt: 'x', pages: kept[Key.slice(0, Key.indexOf('2026'))]! }) },
      }));
    });

    test('the signs', async () => {
      vi.stubEnv('READS_STORED', 'signs,closures');
      expect(await handler({})).toEqual({ signCount: 3890 });
      expect([asked, listed]).toEqual([[], ['raw/signs/']]);
    });

    test('the closures', async () => {
      vi.stubEnv('READS_STORED', 'signs,closures');
      expect(await handler({ check: 'closures' })).toEqual({ planned: 826, unplanned: 1 });
      expect(asked).toEqual([]);
      expect(listed.toSorted()).toEqual(['raw/closures-planned/', 'raw/closures-unplanned/']);
    });

    test('the speed limits', async () => {
      vi.stubEnv('READS_STORED', 'signs,closures,limits');
      expect(await handler({ check: 'limits' })).toEqual({ plannedLimits: 41, unplannedLimits: 53 });
      expect(asked).toEqual([]);
      expect(listed.toSorted()).toEqual(['raw/speed-limits-planned/', 'raw/speed-limits-unplanned/']);
    });

    test('the speed limits are never asked for, not even when no copies are kept', async () => {
      vi.stubEnv('READS_STORED', 'signs,closures');
      await expect(handler({ check: 'limits' })).rejects.toThrow(/only checked where they are collected/);
      expect(asked).toEqual([]);
    });

    test('each only when it is collected', async () => {
      vi.stubEnv('READS_STORED', 'signs');
      await handler({ check: 'closures' });
      expect(asked).toHaveLength(2);
      expect(listed).toEqual([]);
    });

    test('refuses a name it does not know, so a typo cannot send it back to National Highways', async () => {
      vi.stubEnv('READS_STORED', 'sign');
      await expect(handler({})).rejects.toThrow(/READS_STORED/);
      expect(asked).toEqual([]);
    });
  });
});
