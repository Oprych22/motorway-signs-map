// Used by the web page too, so nothing from Node in here.
const clock = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Europe/London', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
});
const HOUR_MS = 3_600_000;

/** What a calendar and a clock in the UK show. Weekday 0 is Monday. */
export function ukParts(at: Date): { date: string; weekday: number; hour: number; minute: number } {
  const p = Object.fromEntries(clock.formatToParts(at).map(({ type, value }) => [type, value])) as Record<string, string>;
  const date = `${p['year']}-${p['month']}-${p['day']}`;
  return { date, weekday: (new Date(`${date}T00:00:00Z`).getUTCDay() + 6) % 7, hour: Number(p['hour']), minute: Number(p['minute']) };
}

/** `2026-12-18` and some days on, or back. */
export function nextDate(date: string, by: number): string {
  const at = new Date(`${date}T00:00:00Z`);
  at.setUTCDate(at.getUTCDate() + by);
  return at.toISOString().slice(0, 10);
}

/** The clocks change at 01:00 UTC, so at midnight in the UK it is 00:00 UTC, or 23:00 the day before in summer. */
function midnight(date: string): Date {
  const winter = new Date(`${date}T00:00:00Z`);
  const summer = new Date(winter.getTime() - HOUR_MS);
  const { date: shown, hour } = ukParts(summer);
  return shown === date && hour === 0 ? summer : winter;
}

/** From midnight to midnight in the UK: 23 or 25 hours when the clocks change. */
export function ukDay(date: string): { start: Date; end: Date } {
  return { start: midnight(date), end: midnight(nextDate(date, 1)) };
}
