(function () {
  try {
    var key = 'nirbhul_v1_theme';
    var saved = window.localStorage.getItem(key);
    var prefersDark =
      window.matchMedia &&
      window.matchMedia('(prefers-color-scheme: dark)').matches;
    var theme =
      saved === 'dark' || saved === 'light'
        ? saved
        : prefersDark
          ? 'dark'
          : 'light';
    document.documentElement.setAttribute('data-theme', theme);
    var meta = document.querySelector('meta[name="theme-color"]');
    if (meta) {
      meta.setAttribute('content', theme === 'dark' ? '#0b1120' : '#f8fafc');
    }
  } catch {
    document.documentElement.setAttribute('data-theme', 'light');
  }
})();
