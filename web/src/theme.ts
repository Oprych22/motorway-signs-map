import type { Theme } from './map/style.ts'; // type only

/** The colours in use, and a button to change them. They follow the system until the visitor has chosen. */
export function themeSwitch(onChange: (theme: Theme) => void = () => undefined): Theme {
  const root = document.documentElement;
  const button = document.getElementById('theme') as HTMLButtonElement;
  const night = matchMedia('(prefers-color-scheme: dark)');
  const now = (): Theme => (root.dataset['theme'] as Theme | undefined) ?? (night.matches ? 'night' : 'day');
  const other = (): Theme => (now() === 'night' ? 'day' : 'night');
  let shown = now();
  const show = (): void => {
    button.dataset['to'] = other();
    button.setAttribute('aria-label', `Switch to ${other()} colours`);
    if (now() === shown) return;
    shown = now();
    onChange(shown);
  };
  night.addEventListener('change', show);
  button.addEventListener('click', () => {
    const chosen = other();
    root.dataset['theme'] = chosen; // public/theme.js sets it on the next visit
    try {
      localStorage.setItem('theme', chosen);
    } catch {
      // Storage is blocked: the choice lasts until the page is closed.
    }
    show();
  });
  show();
  return shown;
}
