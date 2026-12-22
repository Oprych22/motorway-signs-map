/** The pages behind a button, on phones. Wider, the button is not there and the links stand in the top bar. */
export function menuButton(): void {
  const button = document.getElementById('menu') as HTMLButtonElement;
  const header = button.closest('header')!;
  const isOpen = (): boolean => button.getAttribute('aria-expanded') === 'true';
  const show = (open: boolean): void => button.setAttribute('aria-expanded', String(open));

  button.addEventListener('click', () => show(!isOpen()));
  header.addEventListener('keydown', event => {
    if (event.key !== 'Escape' || !isOpen()) return;
    event.stopPropagation(); // the open sign stays open
    show(false);
    button.focus();
  });
  // A tap or the focus elsewhere, or a link to the page one is on.
  const links = document.getElementById('pages')!;
  const isMenu = (target: EventTarget | null): boolean => target instanceof Node && (button.contains(target) || links.contains(target));
  document.addEventListener('pointerdown', event => {
    if (!isMenu(event.target)) show(false);
  });
  document.addEventListener('focusin', event => {
    if (!isMenu(event.target)) show(false);
  });
  links.addEventListener('click', () => show(false));
}
