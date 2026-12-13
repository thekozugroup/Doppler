/*
 * Resolves the theme before the browser paints.
 *
 * A blocking inline script in <head> sets the theme class before first paint,
 * so nobody sees the wrong theme flash on load. It is small and has no
 * dependencies.
 */

const SCRIPT = `
(function () {
  try {
    var stored = localStorage.getItem('theme-mode');
    var mode = (stored === 'light' || stored === 'dark' || stored === 'system') ? stored : 'system';
    var dark = mode === 'dark' ||
      (mode === 'system' && window.matchMedia('(prefers-color-scheme: dark)').matches);
    document.documentElement.classList.toggle('dark', dark);
    document.documentElement.style.colorScheme = dark ? 'dark' : 'light';
    // The browser's own chrome follows the theme chosen here, not only the system's.
    // This script owns the one theme-color tag, so a page change cannot put a stale one back.
    var meta = document.createElement('meta');
    meta.name = 'theme-color';
    meta.content = dark ? '#000000' : '#ffffff';
    document.head.appendChild(meta);
  } catch (e) {
    // Private-mode browsers can throw on localStorage. The default styling is
    // light, which is a fine place to land.
  }
})();
`

export function ThemeScript() {
  return <script dangerouslySetInnerHTML={{ __html: SCRIPT }} />
}
