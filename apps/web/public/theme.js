// Runs before the first paint, so the page never flashes in the wrong theme.
(function () {
  var stored = null;
  try {
    stored = localStorage.getItem('payvoy.theme');
  } catch {
    // Storage is blocked: follow the system setting.
  }
  var dark = stored ? stored === 'dark' : matchMedia('(prefers-color-scheme: dark)').matches;
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
})();
