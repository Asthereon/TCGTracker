/**
 * Cart API hook — runs in the page MAIN world on tcgplayer.com/cart*.
 *
 * Patches fetch and XMLHttpRequest to capture cart/marketplace JSON responses,
 * then forwards payloads to the isolated cart_estimator.js via:
 *   - hidden #mtg-cart-buffer (textContent = JSON, data-mtg-nonce)
 *   - window.postMessage({ source: 'mtg-cart-hook', nonce, payload })
 *   - CustomEvent 'mtg-cart-hook'
 *
 * Must stay minimal: no chrome.* APIs here. See AGENTS.md.
 */
(function () {
  'use strict';

  if (window.__mtgCartHookInstalled) return;
  window.__mtgCartHookInstalled = true;

  const HOOK_SOURCE = 'mtg-cart-hook';
  const MAX_PAYLOAD_BYTES = 512 * 1024;
  const sessionNonce =
    typeof crypto !== 'undefined' && crypto.randomUUID
      ? crypto.randomUUID()
      : String(Date.now()) + '-' + Math.random().toString(36).slice(2);

  function getTargetOrigin() {
    return window.location.origin || '*';
  }

  /** Reject oversized or non-object API bodies before bridging to the extension. */
  function isValidPayload(payload) {
    if (payload === null || typeof payload !== 'object') return false;
    try {
      const serialized = JSON.stringify(payload);
      if (serialized.length > MAX_PAYLOAD_BYTES) return false;
    } catch (err) {
      return false;
    }
    return true;
  }

  function ensureBufferElement() {
    let el = document.getElementById('mtg-cart-buffer');
    if (!el) {
      el = document.createElement('div');
      el.id = 'mtg-cart-buffer';
      el.hidden = true;
      (document.documentElement || document.head || document.body).appendChild(el);
    }
    el.setAttribute('data-mtg-nonce', sessionNonce);
    return el;
  }

  /** Write latest API payload for the extension content script to read. */
  function bufferPayload(payload) {
    try {
      const el = ensureBufferElement();
      el.textContent = JSON.stringify(payload);
    } catch (err) {
      /* ignore */
    }
  }

  function emit(payload) {
    if (!isValidPayload(payload)) return;

    bufferPayload(payload);
    const envelope = { source: HOOK_SOURCE, nonce: sessionNonce, payload: payload };
    window.postMessage(envelope, getTargetOrigin());
    try {
      document.documentElement.dispatchEvent(
        new CustomEvent('mtg-cart-hook', { detail: envelope })
      );
    } catch (err) {
      /* ignore */
    }
  }

  /** URL substrings that indicate cart/shopping-cart API responses worth parsing. */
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
  XMLHttpRequest.prototype.addEventListener(
    'load',
    function xhrLoadDelegate() {
      const url = this.__mtgCartHookUrl;
      if (!url || !shouldCapture(url)) return;
      try {
        emit(JSON.parse(this.responseText));
      } catch (err) {
        /* ignore */
      }
    },
    true
  );

  XMLHttpRequest.prototype.open = function (method, url) {
    this.__mtgCartHookUrl = String(url || '');
    return origOpen.apply(this, arguments);
  };
})();
