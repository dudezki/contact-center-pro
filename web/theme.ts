import { reactive } from 'vue';

// Light or dark. With no saved choice the page follows the system setting through CSS alone;
// a saved choice sets data-theme on <html>, which wins over the media query.
export type Theme = 'light' | 'dark';
const key = 'cc-theme';
const media = typeof matchMedia === 'function' ? matchMedia('(prefers-color-scheme: dark)') : null;

function saved(): Theme | null {
  try {
    const value = localStorage.getItem(key);
    return value === 'light' || value === 'dark' ? value : null;
  } catch {
    return null;
  }
}

export const theme = reactive({ choice: saved(), system: (media?.matches ? 'dark' : 'light') as Theme });

export function currentTheme(): Theme {
  return theme.choice ?? theme.system;
}

function apply() {
  const root = document.documentElement;
  if (theme.choice) root.dataset.theme = theme.choice;
  else delete root.dataset.theme;
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', currentTheme() === 'dark' ? '#0f1113' : '#f4f2ee');
}

export function toggleTheme() {
  theme.choice = currentTheme() === 'dark' ? 'light' : 'dark';
  try { localStorage.setItem(key, theme.choice); } catch { /* the choice still holds for this visit */ }
  apply();
}

// Light, dark, or null to follow the system again (the user menu's System option clears the saved choice).
export function setTheme(choice: Theme | null) {
  theme.choice = choice;
  try { if (choice) localStorage.setItem(key, choice); else localStorage.removeItem(key); } catch { /* the choice still holds for this visit */ }
  apply();
}

export function startTheme() {
  media?.addEventListener('change', (event) => { theme.system = event.matches ? 'dark' : 'light'; apply(); });
  apply();
}
