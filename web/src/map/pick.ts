import type { Map, MapMouseEvent } from 'maplibre-gl';
import { boardText } from '../board.ts';
import type { LiveSign } from '../live.ts';
import { renderCard } from '../panel.ts';
import { nearest, signAt } from './signs.ts';

/** Half the width of a finger: a marker is 14 by 8 pixels, a touch target should be 44. */
const FINGER = 22;
const MOUSE = 4;
/** The arrow keys move the map 100 pixels at a time, so from one of their stops every place is within 71. */
const KEYS = 75;
const GAP = 14;
/** A symbol that a finger is on: it is picked before a band beside it. */
const ON = 8;
/** To here signs go before what else stands beside the road; closer in there is room, and the nearest is taken. */
const NEAREST_FROM = 14;

interface Spot {
  x: number;
  y: number;
}
/** What else can be picked beside the road: refuge areas, phones and roadworks. */
export interface Others {
  at(at: Spot, reach: number): (Spot & { id: string }) | undefined;
  /** Fills the small card, and says the same in words. */
  fill(card: HTMLElement, id: string): string;
  onPick(id: string): void;
}
type Found = Spot & { id: string; sign?: LiveSign };
type Box = Pick<DOMRect, 'left' | 'right' | 'top' | 'bottom'>;

/** The middle of what can be seen of the map, measured from its corner. What lies over it comes up from the bottom. */
export function middleOf(map: Box, over: Box[]): Spot {
  const x = (map.left + map.right) / 2;
  const covers = over.filter(box => box.left <= x && box.right >= x && box.bottom > box.top);
  const bottom = Math.min(map.bottom, ...covers.map(box => box.top));
  return { x: x - map.left, y: (bottom - map.top) / 2 };
}

/**
 * Picking signs on the map, and what else stands beside the road, and the small card beside the one that a click or Enter would take: the one under the
 * mouse, or, while the map has the focus of the keyboard, the one nearest the middle. `spoken` says the latter.
 * The listeners are on the map itself and look the layers up each time, so they outlive a change of colours.
 */
export function pickOnMap(
  map: Map,
  card: HTMLElement,
  spoken: HTMLElement,
  o: {
    sign(id: string): LiveSign | undefined;
    middle(): Spot;
    onPick(id: string): void;
    /** A trouble band under the point: picked when no sign is. */
    stretchAt?(at: Spot, reach: number): string | undefined;
    onStretch?(id: string): void;
    others?: Others;
  },
): { refresh(): void } {
  const mouse = matchMedia('(hover: hover)');
  const canvas = map.getCanvas();
  const byKeyboard = (): boolean => canvas.matches(':focus-visible');
  let shown: { id: string; sign: LiveSign | undefined; aimed: boolean } | undefined;

  function hide(): void {
    shown = undefined;
    card.hidden = true;
    spoken.textContent = '';
    canvas.style.cursor = '';
  }

  function fill(): void {
    if (!shown) return;
    if (!shown.sign) {
      const words = o.others?.fill(card, shown.id) ?? '';
      spoken.textContent = shown.aimed ? words : '';
      return;
    }
    renderCard(card, shown.sign);
    spoken.textContent = shown.aimed ? `${shown.sign.place}: ${boardText(shown.sign.lines) || 'blank'}` : '';
  }

  /** What a click there takes, bands aside. */
  function find(at: Spot, reach: number): Found | undefined {
    const marker = signAt(map, at, reach);
    const sign = marker && o.sign(marker.id);
    const other = o.others?.at(at, reach);
    const found = marker && sign ? { ...marker, sign } : undefined;
    if (!found || !other) return found ?? other;
    return map.getZoom() >= NEAREST_FROM && nearest(at, [found, other]) === other ? other : found;
  }

  /** Whether there is anything within `reach` to show. */
  function show(at: Spot, reach: number, aimed: boolean): boolean {
    const marker = find(at, reach);
    if (!marker) return false;
    if (shown?.id === marker.id && shown.aimed === aimed) return true;
    shown = { id: marker.id, sign: marker.sign, aimed };
    card.hidden = false;
    fill();
    const { clientWidth, clientHeight } = map.getContainer();
    const left = Math.min(marker.x + GAP, clientWidth - card.offsetWidth - GAP);
    const above = marker.y - GAP - card.offsetHeight;
    card.style.left = `${Math.max(0, left)}px`;
    card.style.top = `${above >= 0 ? above : Math.min(marker.y + GAP, clientHeight - card.offsetHeight)}px`;
    return true;
  }

  /** Shows what Enter takes, if the keyboard is on the map. */
  function aim(): void {
    if (map.isMoving()) return;
    if (!byKeyboard() || !show(o.middle(), KEYS, true)) hide();
  }

  map.on('mousemove', ({ point }: MapMouseEvent) => {
    if (!mouse.matches || map.isMoving()) return;
    if (show(point, MOUSE, false)) canvas.style.cursor = 'pointer';
    else {
      canvas.style.cursor = o.stretchAt?.(point, MOUSE) ? 'pointer' : '';
      aim();
    }
  });
  map.on('mouseout', aim);
  map.on('movestart', hide);
  map.on('webglcontextlost', hide);
  // At a stop what is drawn may still change; `idle` also comes after new colours or a new graphics context.
  for (const stop of ['moveend', 'idle'] as const) map.on(stop, () => shown?.aimed === false || aim());
  canvas.addEventListener('focus', aim);
  canvas.addEventListener('blur', hide);
  canvas.addEventListener('keydown', event => {
    if (event.key !== 'Enter' || event.repeat || !shown || !byKeyboard()) return;
    event.preventDefault();
    const { id, sign } = shown;
    hide();
    if (sign) o.onPick(id);
    else o.others?.onPick(id);
  });

  map.on('click', ({ point, originalEvent }) => {
    // Browsers that do not say what was used to click get the finger's reach: it only finds more.
    const { pointerType = 'touch' } = originalEvent as Partial<PointerEvent>;
    const reach = pointerType === 'mouse' ? MOUSE : FINGER;
    const marker = find(point, reach);
    hide();
    if (marker?.sign) return o.onPick(marker.id);
    const on = marker && Math.hypot(marker.x - point.x, marker.y - point.y) <= ON;
    const stretch = on ? undefined : o.stretchAt?.(point, reach);
    if (stretch) o.onStretch?.(stretch);
    else if (marker) o.others?.onPick(marker.id);
  });

  return {
    /** New data: the card follows, or goes with its sign. */
    refresh() {
      if (!shown?.sign) return;
      const sign = o.sign(shown.id);
      if (!sign) return hide();
      if (JSON.stringify(sign) === JSON.stringify(shown.sign)) return;
      shown.sign = sign;
      fill();
    },
  };
}
