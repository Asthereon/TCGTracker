// --- badges.js ---
    }
  }

  function removeExistingBadge() {
    const existing = document.getElementById(BADGE_ID);
    if (existing) existing.remove();
  }

  function createBadgeElement(variant) {
    const badge = document.createElement('div');
    badge.id = BADGE_ID;
    badge.setAttribute('role', 'status');
    badge.style.cssText = [
      'display: flex',
      'align-items: center',
      'flex-wrap: wrap',
      'gap: 8px',
      'padding: 10px 14px',
      'border-radius: 8px',
      'margin-top: 8px',
      'font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif',
      'font-size: 14px',
      'line-height: 1.45',
      'max-width: 100%'
    ].join(';');

    const textSpan = document.createElement('span');
    textSpan.className = 'mtg-collection-badge__text';
    badge.appendChild(textSpan);

    applyBadgeVariantStyles(badge, variant);

    return badge;
  }

  // --- Product page: inject ownership badge below title ---
  async function injectBadge() {
    if (!isProductPage()) return;

    if (!featureEnabled('collectionOverlay') && !featureEnabled('priceBadges')) {
      removeExistingBadge();
      if (shouldShowSellerCartUi()) {
        await ensureSellerCartUi();
      }
      return;
    }

    try {
      await refreshPriceDealPreset();

      const product = scrapeProductData();
      if (!product) {
        if (shouldShowSellerCartUi()) {
          await ensureSellerCartUi();
        }
        return;
      }

      const { titleEl, rawCardName, setCode, lookupKey } = product;
      const prices = extractPricesFromProductPage();
      const priceKey = buildPriceKey(prices);
      const existingBadge = document.getElementById(BADGE_ID);

      if (lookupKey === lastInjectedKey && existingBadge && priceKey === lastProductPriceKey && priceKey !== 'none') {
        await refreshBadgeCartStatus();
        if (shouldShowSellerCartUi()) {
          await ensureSellerCartUi(titleEl);
        }
        stopRetryLoop();
        return;
      }

      if (lookupKey === lastInjectedKey && existingBadge && prices) {
        appendProductPriceToBadge(existingBadge, prices);
        lastProductPriceKey = priceKey;
        await refreshBadgeCartStatus();
        if (shouldShowSellerCartUi()) {
          await ensureSellerCartUi(titleEl);
        }
        stopRetryLoop();
        return;
      }

      if (lookupKey === lastInjectedKey && existingBadge && !prices) {
        if (shouldShowSellerCartUi()) {
          await ensureSellerCartUi(titleEl);
        }
        return;
      }

      const { collection, pendingOrders } = await loadCollectionData();
      const hasCollection = Object.keys(collection).length > 0;
      const hasPending = Object.keys(pendingOrders).length > 0;

      removeExistingBadge();

      let variant = 'info';
      let message = '';

      if (featureEnabled('collectionOverlay') && (hasCollection || hasPending)) {
        const ownedCount = lookupCollectionCount(collection, rawCardName, setCode);

        if (ownedCount > 0) {
          variant = 'owned';
          message =
            '\u2713 Owned: You have ' + ownedCount + ' cop' + (ownedCount === 1 ? 'y' : 'ies') + ' of this card from this set.';
        } else {
          const orderedCount = lookupCollectionCount(pendingOrders, rawCardName, setCode);
          if (orderedCount > 0) {
            variant = 'ordered';
            message =
              '\u23F3 Ordered: You have ' +
              orderedCount +
              ' cop' +
              (orderedCount === 1 ? 'y' : 'ies') +
              ' on order but none in your collection yet.';
          } else {
            variant = 'missing';
            message = '\u26A0 Missing: You do not own any copies from this set yet!';
          }
        }
      } else if (prices && featureEnabled('priceBadges')) {
        message = 'Market price comparison for this listing.';
      } else if (!featureEnabled('collectionOverlay')) {
        message = '';
      } else {
        message = 'Import your ManaBox CSV in extension options to see ownership status.';
      }

      if (!message && !prices) {
        removeExistingBadge();
        if (shouldShowSellerCartUi()) {
          await ensureSellerCartUi(titleEl);
        }
        return;
      }

