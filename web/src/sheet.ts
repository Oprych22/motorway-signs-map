type Position = 'peek' | 'half' | 'full';

/** What a tap on the handle does, in words, and where it leads. */
const NEXT: Record<Position, { to: Position; words: string }> = {
  peek: { to: 'half', words: 'Open the list' },
  half: { to: 'full', words: 'Make the list larger' },
  full: { to: 'peek', words: 'Close the list' },
};
const UP: Record<Position, Position> = { peek: 'half', half: 'full', full: 'full' };
const DOWN: Record<Position, Position> = { peek: 'peek', half: 'peek', full: 'half' };

/** Less than this is a tap with an unsteady finger. Phones allow about as much themselves. */
const TAP = 10;
/** A flick goes on for this long at the speed it had when the finger left. */
const FLICK_MS = 180;

/**
 * The list on small screens: a sheet over the map with three positions, which page.css places. It follows the finger;
 * the handle is a button, so a tap, a mouse or the keyboard does the same. On wide screens it is a fixed column, and
 * none of this has any effect.
 */
export function createSheet(sheet: HTMLElement, grip: HTMLElement, handle: HTMLButtonElement): { covers(): number } {
  const isSheet = (): boolean => handle.offsetParent !== null;
  const at = (): Position => sheet.dataset['at'] as Position;
  function move(to: Position): void {
    sheet.dataset['at'] = to;
    sheet.parentElement!.dataset['list'] = to; // for what lies beside it
    handle.setAttribute('aria-label', NEXT[to].words);
    handle.setAttribute('aria-expanded', String(to !== 'peek'));
  }
  move(at());

  let drag: { pointer: number; from: number; y: number; moved: boolean; last: { y: number; time: number }; speed: number } | undefined;
  const range = (): number => sheet.offsetHeight - grip.offsetHeight;

  grip.addEventListener('pointerdown', event => {
    if (drag || !isSheet() || event.button !== 0) return;
    const down = new DOMMatrix(getComputedStyle(sheet).transform).m42;
    drag = { pointer: event.pointerId, from: down - event.clientY, y: event.clientY, moved: false, last: { y: event.clientY, time: event.timeStamp }, speed: 0 };
    grip.setPointerCapture(event.pointerId);
  });

  grip.addEventListener('pointermove', event => {
    if (event.pointerId !== drag?.pointer) return;
    const y = event.clientY;
    if (!drag.moved && Math.abs(y - drag.y) < TAP) return;
    drag.moved = true;
    const time = event.timeStamp - drag.last.time;
    if (time > 0) drag.speed = (y - drag.last.y) / time;
    drag.last = { y, time: event.timeStamp };
    sheet.classList.add('dragging');
    sheet.style.transform = `translateY(${Math.min(range(), Math.max(0, drag.from + y))}px)`;
  });

  const release = (event: PointerEvent): void => {
    if (event.pointerId !== drag?.pointer) return;
    const { moved, from, last, speed } = drag;
    drag = undefined;
    if (!moved) return;
    const still = event.timeStamp - last.time > 100;
    const end = from + last.y + (still ? 0 : speed * FLICK_MS);
    const places: [Position, number][] = [['full', 0], ['half', sheet.offsetHeight * 0.4], ['peek', range()]];
    const [nearest] = places.reduce((a, b) => (Math.abs(b[1] - end) < Math.abs(a[1] - end) ? b : a));
    sheet.classList.remove('dragging');
    sheet.style.transform = '';
    move(nearest);
    // The click that a mouse sends after a drag is not a tap.
    const swallow = (click: Event): void => click.stopImmediatePropagation();
    grip.addEventListener('click', swallow, { capture: true });
    setTimeout(() => grip.removeEventListener('click', swallow, { capture: true }));
  };
  grip.addEventListener('pointerup', release);
  grip.addEventListener('pointercancel', release);

  grip.addEventListener('click', () => {
    if (isSheet()) move(NEXT[at()].to);
  });
  handle.addEventListener('keydown', event => {
    const to = { ArrowUp: UP, ArrowDown: DOWN }[event.key]?.[at()];
    if (!to) return;
    event.preventDefault();
    move(to);
  });

  return {
    /** Pixels of the map that the closed sheet hides. More is not counted, or opening the list would change it. */
    covers: () => (isSheet() ? grip.offsetHeight : 0),
  };
}
