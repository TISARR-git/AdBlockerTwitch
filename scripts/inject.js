// Twitch AdBlocker+ inject.js
// Prevents Twitch from immediately revoking worker Blob URLs before twitch-interceptor can read the worker script
(function () {
  'use strict';
  if (typeof URL !== 'undefined' && URL.revokeObjectURL && !URL.__twitchRevokeHooked) {
    URL.__twitchRevokeHooked = true;
    const originalRevokeObjectURL = URL.revokeObjectURL;
    Object.defineProperty(URL, '__twitchOriginalRevokeObjectURL', {
      value: originalRevokeObjectURL,
      configurable: true
    });
    URL.revokeObjectURL = function(url) {
      setTimeout(() => {
        try {
          originalRevokeObjectURL.call(URL, url);
        } catch (e) {}
      }, 10000);
    };
  }
})();
