import '@fontsource/overpass/latin-400.css';
import '@fontsource/overpass/latin-600.css';
import '@fontsource/overpass/latin-800.css';
import './page.css';
import './reading.css';
import './areas.css';
import { createAreas, readAreas } from './areas.ts';
import { menuButton } from './menu.ts';
import { themeSwitch } from './theme.ts';
import { readWeek } from './usual.ts';

const GIVE_UP_AFTER = 20_000;

/** A file of the nightly job, or null when there is none or it makes no sense. */
async function load<T>(name: string, read: (content: unknown) => T): Promise<T | null> {
  const request = new AbortController();
  const giveUp = setTimeout(() => request.abort(), GIVE_UP_AFTER);
  try {
    const response = await fetch(`/history/${name}`, { signal: request.signal });
    if (!response.ok) throw new Error(`${name}: ${response.status}`);
    return read(await response.json());
  } catch (error) {
    console.warn('The figures could not be read.', error);
    return null;
  } finally {
    clearTimeout(giveUp);
  }
}

themeSwitch();
menuButton();
const [areas, week] = await Promise.all([load('areas.json', readAreas), load('week.json', readWeek)]);
// As in areas.css: from here the week stands beside the list.
createAreas(document.getElementById('areas')!, { areas, week, wide: matchMedia('(min-width: 64rem)') });
