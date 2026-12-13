/*
 * Resolves the theme before the browser paints.
 *
 * A blocking inline script in <head> sets the theme class before first paint,
 * so nobody sees the wrong theme flash on load. It is small and has no
 * dependencies.
 */

/** The page colour of each theme, for the browser's own chrome. They equal `--background`. */
export const THEME_COLORS = { light: '#ffffff', dark: '#000000' }

const SCRIPT = `
(function () {
  var dark = false;
  try {
    var stored = localStorage.getItem('theme-mode');
    var mode = (stored === 'light' || stored === 'dark' || stored === 'system') ? stored : 'system';
    dark = mode === 'dark' ||
      (mode === 'system' && window.matchMedia('(prefers-color-scheme: dark)').matches);
    document.documentElement.classList.toggle('dark', dark);
    document.documentElement.style.colorScheme = dark ? 'dark' : 'light';
    // The browser's own chrome follows the theme chosen here, not only the system's.
  } catch (e) {
    // Private-mode browsers can throw on localStorage. The default styling is
    // light, which is a fine place to land.
  }
  // This script owns the one theme-color tag, so a page change cannot put a stale one back.
  var meta = document.createElement('meta');
  meta.name = 'theme-color';
  meta.content = dark ? '${THEME_COLORS.dark}' : '${THEME_COLORS.light}';
  document.head.appendChild(meta);
})();
`

export function ThemeScript() {
  return <script dangerouslySetInnerHTML={{ __html: SCRIPT }} />
}
