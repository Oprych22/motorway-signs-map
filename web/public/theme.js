/*
 * Puts the colours the visitor chose before on the page before anything is drawn, so a night page never flashes white.
 * Without a choice the page follows the system. Old JavaScript, as in supported.js.
 * It also says that there is JavaScript, so that a phone never shows the links first and then puts them behind the menu button.
 */
(function () {
  document.documentElement.setAttribute('data-script', '');
  try {
    var chosen = localStorage.getItem('theme');
    if (chosen === 'day' || chosen === 'night') document.documentElement.setAttribute('data-theme', chosen);
  } catch (blocked) {
    void blocked;
  }
})();
