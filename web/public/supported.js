/*
 * Runs before the map. Says so in plain words when this browser cannot draw it, instead of leaving an empty page.
 * Too old for the code: the page stops there (data-unsupported). Only WebGL missing: the list still works (data-no-map).
 * Written in old JavaScript and kept out of the build on purpose: it has to work where the rest does not.
 *
 * The limits, from the source of what we use: PMTiles calls AbortSignal.throwIfAborted (Chrome 100, Firefox 97,
 * Safari 15.4), MapLibre 6 uses Object.hasOwn (Chrome 93) and a module worker (Chrome 80, Firefox 114, Safari 15),
 * and draws with WebGL 2. That makes Chrome 100, Firefox 114 and Safari 15.4; vite.config.ts builds for the same three.
 */
(function () {
  function moduleWorkers() {
    var asked = false;
    var options = {
      get type() {
        asked = true;
        return 'module';
      },
    };
    try {
      // A browser that knows module workers reads `type` first, then refuses the address: nothing is loaded.
      new Worker('http://[', options).terminate();
    } catch (refused) {
      void refused;
    }
    return asked;
  }

  var words = '';
  var mark = 'data-unsupported';
  if (!Object.hasOwn || !window.AbortSignal || !AbortSignal.prototype.throwIfAborted || !moduleWorkers()) {
    words = 'This browser is too old to show the map. Update it, or open this page in another browser.';
  } else if (!document.createElement('canvas').getContext('webgl2')) {
    mark = 'data-no-map';
    words =
      'The map needs WebGL 2, which this browser does not have or has switched off. Try another browser, or update this one. The list below works without it.';
  }
  if (!words) return;
  document.documentElement.setAttribute(mark, '');
  var box = document.getElementById('trouble');
  box.textContent = words;
  box.hidden = false;
})();
