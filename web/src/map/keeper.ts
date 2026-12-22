/**
 * Decides when the signs are drawn on the map. Only while there is a style to draw in: not during a change of
 * colours, nor after the device took the graphics context away. A fault on the map never reaches the caller,
 * because the list has to go on without it.
 *
 * `draw` says whether it had anything to draw; if not, or if it fails, the next `sync` tries again.
 */
export function keepSigns(draw: () => boolean, onFault: () => void): {
  isStyled(): boolean;
  styled(yes: boolean): void;
  changed(): void;
  sync(): void;
} {
  let styled = false;
  let behind = true;
  return {
    isStyled: () => styled,
    styled(yes) {
      styled = yes;
      behind = true; // a new style starts without signs
    },
    changed() {
      behind = true;
    },
    sync() {
      if (!styled || !behind) return;
      try {
        behind = !draw();
      } catch (error) {
        console.error(error);
        onFault();
      }
    },
  };
}
