// --- observer.js ---
      const inCartOverride = await getInCartBadgeOverride(variant);
      if (inCartOverride) {
        variant = inCartOverride.variant;
        message = inCartOverride.message;
      }

      const badge = createBadgeElement(variant);
      badge.setAttribute('aria-label', message);
      badge.querySelector('.mtg-collection-badge__text').textContent = message;
      appendProductPriceToBadge(badge, prices);

      if (isSellerProductPage()) {
        const wrap = ensureProductToolsWrap(titleEl);
        if (wrap) {
          wrap.appendChild(badge);
        } else {
          titleEl.insertAdjacentElement('afterend', badge);
        }
      } else {
        titleEl.insertAdjacentElement('afterend', badge);
      }

      lastInjectedKey = lookupKey;
      lastProductPriceKey = priceKey;
      if (prices) {
        stopRetryLoop();
      }

      if (shouldShowSellerCartUi()) {
        await ensureSellerCartUi(titleEl);
      }
    } catch (err) {
      console.warn('[ManaMatch] Badge injection failed:', err);
    }
  }

  // --- MutationObserver: debounced updates; ignore our own DOM changes ---
  function isOwnedOverlayNode(node) {
    if (!node || node.nodeType !== 1) return false;
    if (node.id === SUMMARY_ID || node.id === BADGE_ID || node.id === PRODUCT_TOOLS_ID || node.id === PRODUCT_CART_ID || node.id === NEXT_PAGE_PANEL_ID || node.id === STYLE_ID || node.id === 'mtg-cart-estimator-styles' || node.id === 'mtg-cart-estimator-panel' || node.id === 'mtg-cart-buffer') return true;
    if (node.getAttribute && node.getAttribute(TILE_ATTR) === '1') return true;
    if (node.classList && (
      node.classList.contains(PANEL_CLASS) ||
      node.classList.contains(PANEL_HIDDEN_CLASS) ||
      node.classList.contains(NEXT_PAGE_PANEL_CLASS) ||
      node.classList.contains(COUNT_BADGE_CLASS) ||
      node.classList.contains(PRICE_BADGE_CLASS) ||
      node.classList.contains(PANEL_BUDGET_STEAL_CLASS)
    )) {
      return true;
    }
    if (node.closest && node.closest('.mtg-cart-estimate')) return true;
    if (node.closest && node.closest('[' + TILE_ATTR + ']')) return true;
    return Boolean(node.closest && node.closest('#' + SUMMARY_ID));
  }

  function isOverlayOnlyMutation(mutation) {
    if (mutation.type === 'childList') {
      const nodes = [...mutation.addedNodes, ...mutation.removedNodes].filter((node) => node.nodeType === 1);
      if (nodes.length) {
        return nodes.every(isOwnedOverlayNode);
      }
      return isOwnedOverlayNode(mutation.target);
    }

    if (mutation.type === 'attributes') {
      if (!isOwnedOverlayNode(mutation.target)) return false;
      const attr = mutation.attributeName;
      return (
        attr === 'class' ||
        attr === 'style' ||
        attr === 'title' ||
        attr === 'data-mtg-status' ||
        attr === 'data-mtg-href' ||
        attr === 'data-mtg-price-key' ||
        attr === 'aria-pressed' ||
        attr === 'aria-hidden'
      );
    }

    return false;
  }

  function shouldIgnoreMutations(mutations) {
    return mutations.length > 0 && mutations.every(isOverlayOnlyMutation);
  }

  async function runPageUpdate() {
    if (pageUpdateInFlight) return pageUpdateInFlight;

    pageUpdateInFlight = (async () => {
      if (isProductPage()) {
        if (!isSellerProductPage()) {
          removeSearchSummary();
          clearGridColors();
        }
        if (shouldShowSellerCartUi()) {
          initCartClickTracking();
          await ensureSellerCartUi();
        }
        try {
          await injectBadge();
        } catch (err) {
          console.warn('[ManaMatch] Badge injection failed:', err);
        }
      } else if (isGridPage()) {
        initCartClickTracking();
        removeExistingBadge();
        lastInjectedKey = null;
        await colorSearchGrid();
      }
    })();

    try {
      await pageUpdateInFlight;
    } finally {
      pageUpdateInFlight = null;
    }
  }

  function scheduleUpdate() {
    if (isOverlayQuiet()) return;
    if (debounceTimer) clearTimeout(debounceTimer);
    debounceTimer = setTimeout(() => {
      debounceTimer = null;
      runPageUpdate();
    }, DEBOUNCE_MS);
  }

  function stopRetryLoop() {
    if (retryTimer) {
      clearInterval(retryTimer);
      retryTimer = null;
    }
    retryCount = 0;
  }

  function startRetryLoop() {
    if (retryTimer) return;

    retryCount = 0;
    retryTimer = setInterval(() => {
      retryCount++;
      runPageUpdate();

      const badge = document.getElementById(BADGE_ID);
      const productDone =
        isProductPage() &&
        badge &&
        ((badge.getAttribute('data-mtg-price-key') || 'none') !== 'none' || retryCount >= MAX_RETRIES);
      const gridDone =
        isGridPage() &&
        (document.getElementById(SUMMARY_ID) || document.querySelector('.' + PRICE_BADGE_CLASS)) &&
        document.querySelector('[data-mtg-price-key]');

      if (productDone || gridDone || retryCount >= MAX_RETRIES) {
        stopRetryLoop();
      }
    }, RETRY_INTERVAL_MS);
  }

  // --- Entry: SPA hooks, storage listener, observer, retry loop ---
  function onNavigation() {
    if (location.href === lastUrl) return;

    lastUrl = location.href;
    lastInjectedKey = null;
    lastProductPriceKey = null;
    lastGridSignature = '';
    applyDefaultFiltersFromSettings();
    clearBargainModeFilters();
    resetPriceTierFilters();
    removeExistingBadge();
    removeSearchSummary();
    clearGridColors();
    stopRetryLoop();
    scheduleUpdate();
    startRetryLoop();
  }

  function hookHistory() {
    const wrap = (original) =>
      function () {
        const result = original.apply(this, arguments);
        onNavigation();
        return result;
      };
    history.pushState = wrap(history.pushState);
    history.replaceState = wrap(history.replaceState);
    window.addEventListener('popstate', onNavigation);
  }

  refreshExtensionSettings().then(() => {
    refreshPriceDealPreset().then(() => {
      scheduleUpdate();
      startRetryLoop();
    });
  });
  hookHistory();

  if (chrome.storage && chrome.storage.onChanged) {
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area !== 'local') return;

      if (changes.extensionSettings) {
        extensionSettings = ExtensionSettings.mergeSettings(changes.extensionSettings.newValue);
        globalThis.__mtgExtensionSettings = extensionSettings;
        cachedPriceDealPreset = extensionSettings.dealPreset || 'balanced';
        applyDefaultFiltersFromSettings();
        ensureGridStyles();
        scheduleUpdate();
      }

      if (changes.priceDealPreset) {
        cachedPriceDealPreset = changes.priceDealPreset.newValue || 'balanced';
        scheduleUpdate();
      }

      if (changes.myCollection || changes.pendingOrders) {
        invalidateCollectionCache();
        scheduleUpdate();
      }

      if (changes.sellerCartTotals || changes.cartEstimatorSettings) {
        ensureSellerCartUi().catch(() => {});
        if (changes.sellerCartTotals && isProductPage()) {
          refreshBadgeCartStatus().catch(() => {});
        }
        if (globalThis.CartEstimator?.renderCartPagePanel && /\/cart/i.test(location.pathname)) {
          CartEstimator.renderCartPagePanel(changes.sellerCartTotals?.newValue);
        }
      }
    });
  }

  globalThis.mtgRefreshProductBadgeCartStatus = () => {
    refreshBadgeCartStatus().catch(() => {});
  };

  function findObserverRoot() {
    return (
      document.querySelector('[class*="search-results"]') ||
      document.querySelector('[class*="SearchResults"]') ||
      document.querySelector('main') ||
      document.querySelector('#app') ||
      document.body
    );
  }

  function startMutationObserver() {
    const root = findObserverRoot();
    if (!root) return;
    if (root === document.body && !observerRootLogged) {
      observerRootLogged = true;
      console.info('[ManaMatch] Observing document.body (no narrower TCGplayer root found).');
    }
    observer.observe(root, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: [
        'class',
        'style',
        'title',
        'data-mtg-status',
        'data-mtg-href',
        'data-mtg-price-key',
        'aria-pressed',
        'aria-hidden'
      ]
    });
  }

  const observer = new MutationObserver((mutations) => {
    if (shouldIgnoreMutations(mutations)) return;
    scheduleUpdate();
  });

  if (document.body) {
    startMutationObserver();
  } else {
    document.addEventListener('DOMContentLoaded', startMutationObserver, { once: true });
  }
