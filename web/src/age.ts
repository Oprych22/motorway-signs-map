/** How old the signs on the page are, in words. `none` until they have been loaded once. */
export interface Age {
  text: string;
  state: 'fresh' | 'late' | 'offline' | 'none';
}

const LATE_AFTER = 5;

function ago(minutes: number): string {
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  if (hours >= 48) return `${Math.floor(hours / 24)} days ago`;
  return `${hours} ${hours === 1 ? 'hour' : 'hours'} ago`;
}

/** `checkedAt` and `serverNow` are both on the server's clock: the device's may be wrong. */
export function ageOf(checkedAt: string | null, serverNow: number, online: boolean): Age {
  if (checkedAt === null) {
    return online ? { text: 'Loading the signs', state: 'none' } : { text: 'Offline. The signs are not loaded yet', state: 'offline' };
  }
  const minutes = (serverNow - Date.parse(checkedAt)) / 60_000;
  const late = minutes > LATE_AFTER;
  const text = `${online ? '' : 'Offline. '}Updated ${ago(Math.floor(minutes))}${late ? '. These signs may be out of date' : ''}`;
  return { text, state: !online ? 'offline' : late ? 'late' : 'fresh' };
}
