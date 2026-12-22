/** What roads and stretches are called, and how their names are drawn. */

/** Road, direction and the two ends, from a stretch id such as `M25/anti-clockwise/J7-J5`: the page has no other facts. */
export function stretchName(id: string): { road: string; direction: string; from: string; to: string } | null {
  const parts = id.split('/');
  const ends = parts[2]?.split('-') ?? [];
  if (parts.length !== 3 || ends.length !== 2 || !parts[0] || !parts[1] || !ends[0] || !ends[1]) return null;
  return { road: parts[0], direction: parts[1], from: ends[0], to: ends[1] };
}

/** A road number the way the map shows it. */
export function plate(road: string): HTMLElement {
  const shown = document.createElement('span');
  shown.className = /^M|\(M\)/.test(road) ? 'plate motorway' : 'plate';
  shown.textContent = road;
  return shown;
}

/** "M25 anti-clockwise, J7 to J5": the road as its plate, from the start of the first stretch to the end of the last. */
export function holdUpName(stretches: string[]): HTMLElement {
  const words = document.createElement('span');
  words.className = 'caption';
  const first = stretchName(stretches[0] ?? '');
  const last = stretchName(stretches.at(-1) ?? '');
  if (first && last) words.append(plate(first.road), ` ${first.direction}, ${first.from} to ${last.to}`);
  else words.textContent = stretches[0] ?? '';
  return words;
}
