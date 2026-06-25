// --- cart-ui.js ---
    if (tools) tools.remove();
  }

  function initCartClickTracking() {
    if (!featureEnabled('cartEstimator')) return;
    if (!globalThis.CartEstimator || initCartClickTracking._wired) return;
    initCartClickTracking._wired = true;

    CartEstimator.wireAddToCartTracking(
      (control) => control.closest('[' + TILE_ATTR + ']') || findTilePanel(control),
      (control, tile) => {
        if (isProductPage()) {
          const prices = extractPricesFromProductPage();
          if (prices?.lowestPrice) return prices.lowestPrice;
        }
        return null;
      }
    );
  }

  function shouldShowSellerCartUi() {
    if (!featureEnabled('cartEstimator')) return false;
    if (!globalThis.CartEstimator) return false;
    if (isSellerPage()) return true;
    if (isSearchPage() && CartEstimator.getSellerFromPage()) return true;
    return false;
  }

  async function ensureSellerCartUi(titleEl) {
    if (!shouldShowSellerCartUi()) return;

    const seller = CartEstimator.getSellerFromPage();
    if (!seller) return;

    if (isSellerProductPage()) {
      await ensureProductPageCartUi(seller, titleEl);
      return;
    }

    initCartClickTracking();

    let summary = document.getElementById(SUMMARY_ID);
    if (!summary) {
      ensureGridStyles();
      const grid =
        queryFirst([
          '[class*="search-results"]',
          '[class*="searchResults"]',
          '[class*="product-grid"]',
          '[class*="seller-inventory"]',
          '[class*="sellerInventory"]',
          '[class*="inventory"]'
        ]) || queryFirst(['main']);

      summary = document.createElement('div');
      summary.id = SUMMARY_ID;
      summary.innerHTML =
        '<div class="mtg-summary-header"><span class="mtg-summary-title">Seller tools</span>' +
        '<span class="mtg-summary-note"> Free shipping estimate for this seller </span></div>';

      if (grid) {
        grid.insertAdjacentElement('beforebegin', summary);
      } else {
        document.body.insertAdjacentElement('afterbegin', summary);
      }
    }

    await CartEstimator.renderCartSection(summary, seller);
  }

  function getFilterNoteText() {
    const active = ['owned', 'ordered', 'missing'].filter((type) => panelFilters[type]);
    const parts = [];

    if (active.length === 3) {
      if (isSellerPage()) {
        parts.push('on this seller inventory');
      } else {
        parts.push('on this page');
      }
    } else {
      const labels = { owned: 'owned', ordered: 'ordered', missing: 'missing' };
      parts.push('showing ' + active.map((type) => labels[type]).join(', ') + ' only');
    }

    if (panelFilters.dealsOnly) {
      parts.push('missing deals only');
    }

    if (panelFilters.stealsOnly) {
      parts.push('missing steals only');
    }

    if (panelFilters.budgetOnly) {
      parts.push('missing budget deals only');
    }

    const hiddenTiers = PRICE_TIER_KEYS.filter((tier) => panelFilters.priceTier[tier] === false);
    if (hiddenTiers.length) {
      parts.push('hiding ' + hiddenTiers.map((tier) => PRICE_TIER_LABELS[tier]).join(', '));
    }

    parts.push('click badges to filter');
    return ' ' + parts.join(' · ') + ' ';
  }

  function applyPanelFilters(tiles) {
    beginOverlayUpdate(1200);
    tiles = tiles || findSearchCardTiles();
    document.querySelectorAll('[' + TILE_ATTR + ']').forEach((panel) => {
      if (panel.id === NEXT_PAGE_PANEL_ID) return;
      applyPanelVisibilityClasses(panel, !isPanelVisible(panel));
    });
    applyGridLayout(tiles);
  }

  function updateSummaryChipStates() {
    const summary = document.getElementById(SUMMARY_ID);
    if (!summary) return;

    summary.querySelectorAll('[data-mtg-filter]').forEach((chip) => {
      const type = chip.getAttribute('data-mtg-filter');
      if (type === 'total') return;

      const active =
        type === 'deals'
          ? panelFilters.dealsOnly
          : type === 'steals'
            ? panelFilters.stealsOnly
            : type === 'budget'
              ? panelFilters.budgetOnly
              : type.indexOf('tier-') === 0
                ? panelFilters.priceTier[type.slice(5)] !== false
                : panelFilters[type] !== false;
      chip.classList.toggle('mtg-chip-active', active);
      chip.classList.toggle('mtg-chip-inactive', !active);
      chip.setAttribute('aria-pressed', active ? 'true' : 'false');
    });

    const note = summary.querySelector('.mtg-summary-note');
    if (note) {
      note.textContent = getFilterNoteText();
    }
  }

  function togglePanelFilter(type) {
    beginOverlayUpdate();

    if (type === 'total') {
      panelFilters.owned = true;
      panelFilters.ordered = true;
      panelFilters.missing = true;
      clearBargainModeFilters();
      resetPriceTierFilters();
    } else if (type === 'deals') {
      panelFilters.dealsOnly = !panelFilters.dealsOnly;
      if (panelFilters.dealsOnly) {
        panelFilters.stealsOnly = false;
        panelFilters.budgetOnly = false;
      }
    } else if (type === 'steals') {
      panelFilters.stealsOnly = !panelFilters.stealsOnly;
      if (panelFilters.stealsOnly) {
        panelFilters.dealsOnly = false;
        panelFilters.budgetOnly = false;
      }
    } else if (type === 'budget') {
      panelFilters.budgetOnly = !panelFilters.budgetOnly;
      if (panelFilters.budgetOnly) {
        panelFilters.dealsOnly = false;
        panelFilters.stealsOnly = false;
      }
    } else if (type.indexOf('tier-') === 0) {
      const tier = type.slice(5);
      if (!PRICE_TIER_KEYS.includes(tier)) return;

      panelFilters.priceTier[tier] = !panelFilters.priceTier[tier];
      if (PRICE_TIER_KEYS.every((key) => panelFilters.priceTier[key] === false)) {
        panelFilters.priceTier[tier] = true;
      }
    } else {
      panelFilters[type] = !panelFilters[type];

      if (!panelFilters.owned && !panelFilters.ordered && !panelFilters.missing) {
        panelFilters[type] = true;
      }
    }

    applyPanelFilters();
    updateSummaryChipStates();
    applyBudgetStars();
  }

  function wireSummaryFilters(summary) {
    summary.querySelectorAll('[data-mtg-filter]').forEach((chip) => {
      chip.addEventListener('click', () => {
        togglePanelFilter(chip.getAttribute('data-mtg-filter'));
      });
    });
  }

  function updateChipCount(chip, count, suffix) {
    if (!chip) return;
    chip.textContent = count + ' ' + suffix;
  }

  function updateSearchSummaryInPlace(summary, stats) {
    const showCollection = stats.hasCollection !== false;
    const collectionRow = summary.querySelector('.mtg-summary-section--collection .mtg-summary-chips');
    if (collectionRow && showCollection) {
      updateChipCount(collectionRow.querySelector('[data-mtg-filter="owned"]'), stats.owned, 'owned');
      const orderedChip = collectionRow.querySelector('[data-mtg-filter="ordered"]');
      if (stats.ordered && orderedChip) {
        updateChipCount(orderedChip, stats.ordered, 'ordered');
      }
      updateChipCount(collectionRow.querySelector('[data-mtg-filter="missing"]'), stats.missing, 'missing');
      updateChipCount(collectionRow.querySelector('[data-mtg-filter="total"]'), stats.total, 'cards');
    }
    updateSummaryDealStat(stats.deals, stats.steals, stats.budget, stats.tierCounts);
    updateSummaryPriceTierStats(stats.tierCounts);
    const note = summary.querySelector('.mtg-summary-note');
    if (note) note.textContent = getFilterNoteText();
    updateSummaryChipStates();
    ensureSellerCartUi();
  }

  function injectSearchSummary(stats) {
    if (!displayEnabled('showGridSummary')) {
      removeSearchSummary();
      return;
    }

    const existing = document.getElementById(SUMMARY_ID);
    const mode = stats.hasCollection !== false ? 'collection' : 'price';
    if (existing && existing.getAttribute('data-mtg-summary-mode') === mode) {
      updateSearchSummaryInPlace(existing, stats);
      return;
    }

    beginOverlayUpdate();
    removeSearchSummary();

    const tierCounts = stats.tierCounts || {};
    const tierHtml = buildPriceTierChipsHtml(tierCounts);
    const showCollection = stats.hasCollection !== false;

    const grid =
      queryFirst([
        '[class*="search-results"]',
        '[class*="searchResults"]',
        '[class*="product-grid"]',
        '[class*="seller-inventory"]',
        '[class*="sellerInventory"]',
        '[class*="inventory"]'
      ]) ||
      queryFirst(['main']);

    const summary = document.createElement('div');
    summary.id = SUMMARY_ID;
    summary.setAttribute('data-mtg-summary-mode', mode);

    let collectionSection = '';
    if (showCollection) {
      collectionSection =
        '<div class="mtg-summary-section mtg-summary-section--collection">' +
        '<div class="mtg-summary-chips">' +
        '<button type="button" class="mtg-chip mtg-chip-owned mtg-chip-active" data-mtg-filter="owned" aria-pressed="true" aria-label="Owned: ' +
        stats.owned +
        ' owned">' +
        stats.owned +
        ' owned</button>' +
        (stats.ordered
          ? '<button type="button" class="mtg-chip mtg-chip-ordered mtg-chip-active" data-mtg-filter="ordered" aria-pressed="true" aria-label="Ordered: ' +
            stats.ordered +
            ' ordered">' +
            stats.ordered +
            ' ordered</button>'
          : '') +
        '<button type="button" class="mtg-chip mtg-chip-missing mtg-chip-active" data-mtg-filter="missing" aria-pressed="true" aria-label="Missing: ' +
        stats.missing +
        ' missing">' +
        stats.missing +
        ' missing</button>' +
        buildBargainChipsHtml(stats) +
        '<button type="button" class="mtg-chip mtg-chip-total" data-mtg-filter="total" title="Show all cards">' +
        stats.total +
        ' cards</button>' +
        '</div></div>';
    } else {
      collectionSection =
        '<div class="mtg-summary-section mtg-summary-section--collection">' +
        '<div class="mtg-summary-chips">' +
        buildBargainChipsHtml(stats) +
        '<button type="button" class="mtg-chip mtg-chip-total" data-mtg-filter="total" title="Show all cards">' +
        stats.total +
        ' cards</button>' +
        '</div></div>';
    }

    const priceSection = tierHtml
      ? '<div class="mtg-summary-section mtg-summary-section--prices">' +
        '<span class="mtg-summary-subtitle">Price rating</span>' +
        '<div class="mtg-summary-chips">' +
        tierHtml +
        '</div></div>'
      : '';

    summary.innerHTML =
      '<div class="mtg-summary-header"><span class="mtg-summary-title">' +
      (showCollection ? 'Your collection' : 'Price filters') +
      '</span>' +
      '<span class="mtg-summary-note">' +
      getFilterNoteText() +
      '</span></div>' +
      collectionSection +
      priceSection;

    if (grid) {
      grid.insertAdjacentElement('beforebegin', summary);
    } else {
      document.body.insertAdjacentElement('afterbegin', summary);
    }

    wireSummaryFilters(summary);
    updateSummaryChipStates();
    ensureSellerCartUi();
  }

  function clearGridColors() {
    removeNextPagePanel();
    document.querySelectorAll('.' + PANEL_CLASS).forEach((panel) => {
      panel.classList.remove(
        PANEL_CLASS,
        OWNED_CLASS,
        MISSING_CLASS,
        ORDERED_CLASS,
        PANEL_HIDDEN_CLASS,
        PANEL_GONE_CLASS,
        PANEL_BUDGET_STEAL_CLASS
