(function () {
  'use strict';

  if (window.__mtgCartHookInstalled) return;
  window.__mtgCartHookInstalled = true;

  function bufferPayload(payload) {
    try {
      let el = document.getElementById('mtg-cart-buffer');
      if (!el) {
        el = document.createElement('div');
        el.id = 'mtg-cart-buffer';
        el.hidden = true;
        (document.documentElement || document.head || document.body).appendChild(el);
      }
      el.textContent = JSON.stringify(payload);
    } catch (err) {
      /* ignore */
    }
  }

  function emit(payload) {
    bufferPayload(payload);
    window.postMessage({ source: 'mtg-cart-hook', payload: payload }, '*');
    try {
      document.documentElement.dispatchEvent(
        new CustomEvent('mtg-cart-hook', { detail: payload })
      );
    } catch (err) {
      /* ignore */
    }
  }

  function shouldCapture(url) {
    return /marketplace|shoppingcart|\/carts?\/|cartitems|cart-items/i.test(String(url || ''));
  }

  const origFetch = window.fetch;
  window.fetch = function (input, init) {
    const url = typeof input === 'string' ? input : input?.url || '';
    return origFetch.apply(this, arguments).then(function (response) {
      if (shouldCapture(url)) {
        try {
          response
            .clone()
            .json()
            .then(emit)
            .catch(function () {});
        } catch (err) {
          /* ignore */
        }
      }
      return response;
    });
  };

  const origOpen = XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.open = function (method, url) {
    this.addEventListener('load', function () {
      if (!shouldCapture(url)) return;
      try {
        emit(JSON.parse(this.responseText));
      } catch (err) {
        /* ignore */
      }
    });
    return origOpen.apply(this, arguments);
  };
})();
