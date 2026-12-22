import { at } from '../shape.ts';
import { shiftDays } from './shift-closures.ts';

const DAY_MS = 86_400_000;

/**
 * Staging plays back the speed limits of 2026-12-19. Returns new pages (the input is untouched) with every time moved
 * by whole days, so that "since" is within the last day and stays the same from run to run. Unlike closures, nothing
 * is dropped and no status changes: a limit on signs ends 15 minutes after its start on paper and stays on for hours,
 * so what was in force in the capture is in force at any time of day.
 */
export function shiftLimits(pages: unknown[], capturedAt: Date, now: Date): unknown[] {
  const shift = shiftDays(capturedAt, now) * DAY_MS;
  const moved = structuredClone(pages);
  for (const page of moved) {
    for (const situation of list(at(page, 'D2Payload', 'situation'))) {
      for (const wrapped of list(at(situation, 'situationRecord'))) {
        const times = at(Object.values(wrapped as object)[0], 'validity', 'validityTimeSpecification') as Record<string, unknown> | undefined;
        for (const name of ['overallStartTime', 'overallEndTime']) {
          const time = Date.parse(String(times?.[name]));
          if (!Number.isNaN(time)) times![name] = new Date(time + shift).toISOString();
        }
      }
    }
  }
  return moved;
}

const list = (value: unknown): unknown[] => (Array.isArray(value) ? (value as unknown[]) : []);
