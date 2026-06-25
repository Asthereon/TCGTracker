// --- constants-state.js ---

  const BADGE_ID = 'mtg-collection-badge';
  const SUMMARY_ID = 'mtg-collection-summary';
  const STYLE_ID = 'mtg-collection-styles';
  const PANEL_CLASS = 'mtg-collection-panel';
  const OWNED_CLASS = 'mtg-collection-owned';
  const MISSING_CLASS = 'mtg-collection-missing';
  const ORDERED_CLASS = 'mtg-collection-ordered';
  const PANEL_HIDDEN_CLASS = 'mtg-collection-panel-hidden';
  const COUNT_BADGE_CLASS = 'mtg-collection-count-badge';
  const PRICE_BADGE_CLASS = 'mtg-collection-price-badge';
  const PANEL_BUDGET_STEAL_CLASS = 'mtg-budget-steal-star';
  const TILE_ATTR = 'data-mtg-tile';
  const PRICE_TIER_KEYS = ['over', 'fair', 'ok', 'good', 'steal'];
  const PRICE_TIER_LABELS = {
    over: 'OVER',
    fair: 'FAIR',
    ok: 'OK',
    good: 'GOOD',
    steal: 'STEAL'
  };
  const DEBOUNCE_MS = 300;
  const RETRY_INTERVAL_MS = 500;
  const MAX_RETRIES = 40;
  const PRODUCT_TOOLS_ID = 'mtg-product-tools';
  const PRODUCT_CART_ID = 'mtg-product-cart';
  const NEXT_PAGE_PANEL_ID = 'mtg-next-page-panel';
  const NEXT_PAGE_PANEL_CLASS = 'mtg-next-page-panel';

  // --- DOM selectors for product pages (fragile — update when TCGplayer changes) ---
  const TITLE_SELECTORS = [
    '.product-details__name',
    'h1.product-details__name',
    '[data-testid="product-name"]',
    '.product-details h1',
    'main h1',
    '[class*="product-details"] h1',
    '[class*="product"] h1'
  ];

  const SET_SELECTORS = [
    '.product-details__set-name',
    '.product-details__set-name a',
    '[data-testid="set-name"]',
    '.product-details__set a',
    '.product-details__set',
    'a[href*="/search/magic/"]'
  ];

  const GRID_NAME_SELECTORS = [
    '[class*="product-name"]',
    '[class*="productName"]',
    '[class*="product__name"]',
    '[class*="search-result"] [class*="name"]',
    '[class*="card"] [class*="name"]'
  ];

  // --- Runtime state (debounce, SPA navigation, filter chips) ---
  let debounceTimer = null;
  let retryTimer = null;
  let retryCount = 0;
  let lastInjectedKey = null;
  let lastProductPriceKey = null;
  let lastUrl = location.href;
  let lastGridSignature = '';
  let overlayQuietUntil = 0;
  let cachedPriceDealPreset = 'balanced';
  let collectionCache = null;
  let pendingOrdersCache = null;
  let collectionCacheValid = false;
  let pageUpdateInFlight = null;
  let observerRootLogged = false;
  const panelFilters = {
    owned: true,
    ordered: true,
    missing: true,
    dealsOnly: false,
    stealsOnly: false,
    budgetOnly: false,
    priceTier: { over: true, fair: true, ok: true, good: true, steal: true }
  };
  const PANEL_GONE_CLASS = 'mtg-collection-panel-gone';
  let extensionSettings = null;

  function featureEnabled(key) {
    return extensionSettings?.features?.[key] !== false;
  }

  function displayEnabled(key) {
    return extensionSettings?.display?.[key] !== false;
  }

  function getStatusColors(status) {
    const defaults = globalThis.ExtensionSettings?.DEFAULTS?.colors || {};
    return extensionSettings?.colors?.[status] || defaults[status] || {};
  }

  function applyDefaultFiltersFromSettings() {
    const d = extensionSettings?.defaultFilters;
    if (!d) return;

    panelFilters.owned = d.owned !== false;
    panelFilters.ordered = d.ordered !== false;
    panelFilters.missing = d.missing !== false;
    panelFilters.dealsOnly = !!d.dealsOnly;
    panelFilters.stealsOnly = !!d.stealsOnly;
    panelFilters.budgetOnly = !!d.budgetOnly;
    PRICE_TIER_KEYS.forEach((tier) => {
      panelFilters.priceTier[tier] = d.priceTier?.[tier] !== false;
    });
  }

  async function refreshExtensionSettings() {
    if (!globalThis.ExtensionSettings) {
      extensionSettings = null;
      return;
    }
    extensionSettings = await ExtensionSettings.loadExtensionSettings();
    globalThis.__mtgExtensionSettings = extensionSettings;
    applyDefaultFiltersFromSettings();
    ensureGridStyles();
  }

  function applyPanelVisibilityClasses(panel, hidden) {
    const fade = displayEnabled('fadeHiddenGridTiles');
    panel.classList.toggle(PANEL_HIDDEN_CLASS, hidden && fade);
    panel.classList.toggle(PANEL_GONE_CLASS, hidden && !fade);
  }

  function clearBargainModeFilters() {
    panelFilters.dealsOnly = false;
    panelFilters.stealsOnly = false;
    panelFilters.budgetOnly = false;
  }

  function resetPriceTierFilters() {
    PRICE_TIER_KEYS.forEach((tier) => {
      panelFilters.priceTier[tier] = true;
    });
  }

  function markOverlayTile(panel) {
    if (panel && panel.setAttribute) {
      panel.setAttribute(TILE_ATTR, '1');
    }
  }

  function beginOverlayUpdate(ms) {
    overlayQuietUntil = Date.now() + (ms || 800);
  }

  function isOverlayQuiet() {
    return Date.now() < overlayQuietUntil;
  }
