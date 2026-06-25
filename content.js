/**
 * ManaMatch — main content script (TCGplayer product/search/seller pages).
 *
 * Orchestrates ownership badges, grid tile coloring, price/deal badges, filter chips,
 * grid reordering (visible first + next-page tile), and seller cart UI via CartEstimator.
 *
 * Loaded after sets_map.js, deal_tiers.js, and cart_estimator.js (see manifest.json).
 * See AGENTS.md for architecture, selectors, and debugging when TCGplayer changes.
 */
(function () {
  'use strict';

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

  // --- Page type detection (drives runPageUpdate branching) ---
  function isProductPage() {
    return /\/product\//.test(location.pathname);
  }

  function isSearchPage() {
    return /\/search\//.test(location.pathname);
  }

  function isSellerPage() {
    return /\/sellers\//.test(location.pathname);
  }

  function isSellerProductPage() {
    return isSellerPage() && isProductPage();
  }

  function isGridPage() {
    return (isSearchPage() || isSellerPage()) && !isSellerProductPage();
  }

  // --- Product page: ownership badge + per-card in-cart override ---
  async function getInCartBadgeOverride(variant) {
    if (!featureEnabled('inCartBadge')) return null;
    if (variant !== 'missing' || !isProductPage()) return null;
    if (!globalThis.CartEstimator) return null;

    const productId = CartEstimator.getProductIdFromLocation();
    const seller = CartEstimator.getSellerFromPage();
    if (!productId || !seller) return null;

    const inCart = await CartEstimator.isProductInSellerCart(seller, productId);
    if (!inCart) return null;

    return {
      variant: 'incart',
      message: 'This card is in your cart with this seller.'
    };
  }

  function applyBadgeVariantStyles(badge, variant) {
    const owned = getStatusColors('owned');
    const missing = getStatusColors('missing');
    const ordered = getStatusColors('ordered');
    const incart = getStatusColors('incart');

    if (variant === 'owned') {
      badge.style.background = owned.bg || '#d4edda';
      badge.style.border = '1px solid ' + (owned.border || '#28a745');
      badge.style.color = '#155724';
    } else if (variant === 'missing') {
      badge.style.background = missing.bg || '#f8d7da';
      badge.style.border = '1px solid ' + (missing.border || '#dc3545');
      badge.style.color = '#721c24';
    } else if (variant === 'incart') {
      badge.style.background = incart.bg || '#f3f4f6';
      badge.style.border = '1px solid ' + (incart.border || '#9ca3af');
      badge.style.color = incart.text || '#374151';
    } else if (variant === 'ordered') {
      badge.style.background = ordered.bg || '#fef9c3';
      badge.style.border = '1px solid ' + (ordered.border || '#eab308');
      badge.style.color = '#854d0e';
    } else {
      badge.style.background = '#d1ecf1';
      badge.style.border = '1px solid #17a2b8';
      badge.style.color = '#0c5460';
    }
    badge.dataset.mtgVariant = variant;
  }

  async function refreshBadgeCartStatus() {
    const badge = document.getElementById(BADGE_ID);
    if (!badge) return;

    const currentVariant = badge.dataset.mtgVariant || '';
    if (currentVariant !== 'missing' && currentVariant !== 'incart') return;

    const textEl = badge.querySelector('.mtg-collection-badge__text');
    if (!textEl) return;

    const override = await getInCartBadgeOverride('missing');
    if (override) {
      textEl.textContent = override.message;
      applyBadgeVariantStyles(badge, 'incart');
      return;
    }

    if (currentVariant === 'incart') {
      textEl.textContent = '\u26A0 Missing: You do not own any copies from this set yet!';
      applyBadgeVariantStyles(badge, 'missing');
    }
  }

  // --- Product page: wrapper under title for badge + free-shipping cart block ---
  function ensureProductToolsWrap(titleEl) {
    let wrap = document.getElementById(PRODUCT_TOOLS_ID);
    if (!wrap && titleEl) {
      wrap = document.createElement('div');
      wrap.id = PRODUCT_TOOLS_ID;
      wrap.className = 'mtg-product-tools';
      titleEl.insertAdjacentElement('afterend', wrap);
    }
    return wrap;
  }

  async function ensureProductPageCartUi(seller, titleEl) {
    initCartClickTracking();

    titleEl = titleEl || findProductTitleElement();
    if (!titleEl) return;

    const wrap = ensureProductToolsWrap(titleEl);
    if (!wrap) return;

    const badge = document.getElementById(BADGE_ID);
    if (badge && badge.parentElement !== wrap) {
      wrap.appendChild(badge);
    }

    ensureGridStyles();

    let cartHost = document.getElementById(PRODUCT_CART_ID);
    if (!cartHost) {
      cartHost = document.createElement('div');
      cartHost.id = PRODUCT_CART_ID;
      cartHost.className = 'mtg-product-cart';
    }

    if (badge && badge.parentElement === wrap) {
      badge.insertAdjacentElement('afterend', cartHost);
    } else if (cartHost.parentElement !== wrap) {
      wrap.appendChild(cartHost);
    }

    await CartEstimator.renderCartSection(cartHost, seller);
  }

  async function refreshPriceDealPreset() {
    try {
      if (extensionSettings?.dealPreset) {
        cachedPriceDealPreset = extensionSettings.dealPreset;
        return;
      }
      const settings = await ExtensionSettings.loadExtensionSettings();
      extensionSettings = settings;
      cachedPriceDealPreset = settings.dealPreset || 'balanced';
    } catch (err) {
      cachedPriceDealPreset = 'balanced';
    }
  }

  function computePriceDiffInfo(marketPrice, lowestPrice) {
    return computeDealInfo(marketPrice, lowestPrice, cachedPriceDealPreset);
  }

  // --- Product / grid scraping: titles, sets, card names, hrefs ---
  function queryFirst(selectors, root) {
    const scope = root || document;
    for (const selector of selectors) {
      const el = scope.querySelector(selector);
      if (el && el.textContent && el.textContent.trim()) {
        return el;
      }
    }
    return null;
  }

  function getScrapedText(el) {
    if (!el) return '';
    return el.textContent || '';
  }

  function isLikelyProductTitle(text) {
    const trimmed = (text || '').trim();
    if (trimmed.length < 3) return false;
    if (/^tcgplayer$/i.test(trimmed)) return false;
    if (trimmed.includes(' - ')) return true;
    return trimmed.length > 5;
  }

  function parseCombinedTitle(text) {
    const trimmed = (text || '').trim();
    if (!trimmed) {
      return { cardName: '', setName: '', setCode: '' };
    }

    const withCode = trimmed.match(/^(.+?)\s*-\s*(.+?)\s*\(([A-Za-z0-9]{2,5})\)\s*$/);
    if (withCode) {
      return {
        cardName: withCode[1].trim(),
        setName: withCode[2].trim(),
        setCode: withCode[3].trim().toLowerCase()
      };
    }

    const withoutCode = trimmed.match(/^(.+?)\s*-\s*(.+)$/);
    if (withoutCode) {
      return {
        cardName: withoutCode[1].trim(),
        setName: withoutCode[2].trim(),
        setCode: ''
      };
    }

    return { cardName: trimmed, setName: '', setCode: '' };
  }

  function findProductTitleElement() {
    const specific = queryFirst(TITLE_SELECTORS);
    if (specific && isLikelyProductTitle(specific.textContent)) {
      return specific;
    }

    const h1Elements = document.querySelectorAll('h1');
    for (const h1 of h1Elements) {
      if (isLikelyProductTitle(h1.textContent)) {
        return h1;
      }
    }

    return null;
  }

  function scrapeProductData() {
    const titleEl = findProductTitleElement();
    if (!titleEl) return null;

    const parsed = parseCombinedTitle(titleEl.textContent);
    let rawCardName = parsed.cardName;
    let rawSetName = parsed.setName;
    let setCode = parsed.setCode;

    if (!rawSetName) {
      const setEl = queryFirst(SET_SELECTORS, titleEl.closest('main') || document);
      rawSetName = getScrapedText(setEl).trim();
    }

    if (!setCode) {
      setCode = resolveSetCode(rawSetName);
    }

    if (!rawCardName) return null;

    return {
      titleEl,
      rawCardName,
      rawSetName,
      setCode,
      lookupKey: buildCollectionKey(rawCardName, setCode)
    };
  }

  function getSearchSetSlug() {
    const params = new URLSearchParams(location.search);
    const fromQuery = params.get('setName');
    if (fromQuery) return fromQuery.toLowerCase();

    const pathMatch = location.pathname.match(/\/search\/magic\/([^/?]+)/i);
    return pathMatch ? pathMatch[1].toLowerCase() : '';
  }

  function getSearchSetCode() {
    const slug = getSearchSetSlug();
    if (slug) return resolveSetCode(slug);

    const heading = queryFirst(['h1', '[class*="search"] h1', 'main h1']);
    if (heading) return resolveSetCode(heading.textContent);
    return '';
  }

  function titleCaseFromSlug(slug) {
    return slug
      .split('-')
      .filter(Boolean)
      .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
      .join(' ');
  }

  function parseProductFromHref(href, pageSetSlug, pageSetCode) {
    if (!href) return null;

    const absolute = href.startsWith('http') ? href : 'https://www.tcgplayer.com' + (href.startsWith('/') ? href : '/' + href);
    let slug = '';

    const prefixed = absolute.match(/\/product\/\d+\/(?:magic|pokemon)-(.+)$/i);
    if (prefixed) {
      slug = prefixed[1].toLowerCase();
    } else {
      const generic = absolute.match(/\/product\/\d+\/([^/?#]+)$/i);
      if (!generic) return null;
      slug = generic[1].toLowerCase();
    }

    const parts = slug.split('-').filter(Boolean);
    if (!parts.length) return null;

    const resolvedPageCode = resolveSetCode(pageSetCode || pageSetSlug);

    if (pageSetSlug && slug.startsWith(pageSetSlug + '-')) {
      return {
        cardName: titleCaseFromSlug(slug.slice(pageSetSlug.length + 1)),
        setCode: resolvedPageCode
      };
    }

    if (resolvedPageCode && slug.startsWith(resolvedPageCode + '-')) {
      return {
        cardName: titleCaseFromSlug(slug.slice(resolvedPageCode.length + 1)),
        setCode: resolvedPageCode
      };
    }

    for (let i = Math.min(5, parts.length - 1); i >= 1; i--) {
      const prefix = parts.slice(0, i).join('-');
      const resolved = resolveSetCode(prefix);
      if (resolved && /^[a-z0-9]{2,4}$/.test(resolved)) {
        return {
          cardName: titleCaseFromSlug(parts.slice(i).join('-')),
          setCode: resolved
        };
      }
    }

    if (parts.length === 1) {
      return {
        cardName: titleCaseFromSlug(parts[0]),
        setCode: resolvedPageCode
      };
    }

    return {
      cardName: titleCaseFromSlug(slug),
      setCode: resolvedPageCode
    };
  }

  function readLinkLabel(link) {
    return (
      link.getAttribute('aria-label') ||
      link.getAttribute('title') ||
      link.querySelector('img')?.getAttribute('alt') ||
      ''
    ).trim();
  }

  function cleanVisibleCardName(text) {
    const line = (text || '').trim().split('\n')[0].trim();
    if (isNoiseCardName(line)) return '';
    return line.replace(/\s+(common|uncommon|rare|mythic|rare|special)\b.*$/i, '').trim();
  }

  function isNoiseCardName(text) {
    const value = (text || '').trim();
    if (!value || value.length < 2) return true;
    if (/^\$/.test(value)) return true;
    if (/^(add to cart|market price|listings|near mint|lightly played|moderately played)$/i.test(value)) return true;
    if (/^\d+\s+listings?/i.test(value)) return true;
    if (/^#\d+/.test(value)) return true;
    if (/\b(common|uncommon|rare|mythic|special|land)\b.*#\d+/i.test(value)) return true;
    if (/^dragon'?s maze$/i.test(value)) return true;
    if (/^magic:/i.test(value)) return true;
    return false;
  }

  function isPlausibleCardName(name) {
    if (isNoiseCardName(name)) return false;
    if ((name.match(/\s+/g) || []).length > 10) return false;
    if (/^dragon'?s maze/i.test(name)) return false;
    return name.length <= 80;
  }

  function extractNameFromTileText(tile) {
    const lines = (tile.innerText || '').split('\n').map((line) => line.trim()).filter(Boolean);

    for (const line of lines) {
      if (/^\$/.test(line)) continue;
      if (/^\d+\s+listings/i.test(line)) continue;
      if (/^market price/i.test(line)) continue;
      if (/^#\d+/.test(line)) continue;
      if (/\b(common|uncommon|rare|mythic|special)\b/i.test(line) && /#\d+/i.test(line)) continue;
      if (/^dragon'?s maze$/i.test(line)) continue;

      const cleaned = cleanVisibleCardName(line);
      if (isPlausibleCardName(cleaned)) {
        return cleaned;
      }
    }

    return '';
  }

  // --- Price extraction and deal badges (uses deal_tiers.js) ---
  function parseMoneyFromText(text) {
    return globalThis.ManaMatchShared?.parseMoneyFromText(text) ?? null;
  }

  function extractPricesFromTile(tile) {
    if (!tile) return null;

    let marketPrice = null;
    const standalonePrices = [];

    tile.querySelectorAll('span, div, p, strong, b, small, label').forEach((el) => {
      const text = (el.textContent || '').trim();
      if (!text || text.length > 80) return;
      if (/market\s*price/i.test(text)) {
        const price = parseMoneyFromText(text);
        if (price !== null) marketPrice = price;
      }
    });

    const lines = (tile.innerText || '').split('\n').map((line) => line.trim()).filter(Boolean);
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];

      if (/^market\s*price$/i.test(line)) {
        const price = parseMoneyFromText(lines[i + 1] || '');
        if (price !== null) marketPrice = price;
        continue;
      }

      if (/market\s*price/i.test(line)) {
        const price = parseMoneyFromText(line);
        if (price !== null) marketPrice = price;
        continue;
      }

      if (/^(from\s+)?\$\s*[\d,]+(?:\.\d{1,2})?\s*$/i.test(line)) {
        const price = parseMoneyFromText(line);
        if (price !== null) standalonePrices.push(price);
      }
    }

    if (!standalonePrices.length || marketPrice === null || marketPrice <= 0) {
      return null;
    }

    const listingCandidates = standalonePrices.filter((price) => Math.abs(price - marketPrice) > 0.001);
    const lowestPrice = listingCandidates.length
      ? Math.min(...listingCandidates)
      : standalonePrices[0];

    if (!Number.isFinite(lowestPrice) || lowestPrice <= 0) {
      return null;
    }

    return { marketPrice, lowestPrice };
  }

  function extractRarityFromTile(tile) {
    if (!tile) return '';

    const textSources = [];
    tile.querySelectorAll('[aria-label], img[alt], [title]').forEach((el) => {
      textSources.push(el.getAttribute('aria-label') || '', el.getAttribute('alt') || '', el.getAttribute('title') || '');
    });

    tile.querySelectorAll('[class*="rarity"], [class*="Rarity"]').forEach((el) => {
      textSources.push(el.className || '');
    });

    for (const text of textSources) {
      const rarity = normalizeRarityKey(text);
      if (rarity) return rarity;
    }

    const lines = (tile.innerText || '').split('\n').map((line) => line.trim()).filter(Boolean);
    for (const line of lines) {
      if (/^token,?\s*#\d+/i.test(line)) return 'token';
      if (/^land,?\s*#\d+/i.test(line)) return 'land';
      const rarity = normalizeRarityKey(line);
      if (rarity) return rarity;
    }

    return '';
  }

  function applyTilePriceMetadata(panel, prices) {
    const rarity = extractRarityFromTile(panel);
    panel.setAttribute('data-mtg-rarity', rarity || '');

    if (prices && Number.isFinite(prices.lowestPrice)) {
      panel.setAttribute('data-mtg-lowest-price', prices.lowestPrice.toFixed(2));
    } else {
      panel.removeAttribute('data-mtg-lowest-price');
    }
  }

  function buildPriceKey(prices) {
    if (!prices) return 'none';
    return prices.lowestPrice.toFixed(2) + '|' + prices.marketPrice.toFixed(2);
  }

  function isPlausibleProductPrice(price, referencePrice) {
    if (!Number.isFinite(price) || price <= 0 || price > 50000) return false;
    if (!referencePrice || referencePrice <= 0) return true;
    if (price < referencePrice * 0.15) return false;
    if (price > referencePrice * 5) return false;
    return true;
  }

  function getProductPageRoot() {
    return document.querySelector('main') || document.body;
  }

  function extractMarketPriceFromProductPage(root) {
    const text = root.innerText || '';
    const lower = text.toLowerCase();
    const historyIdx = lower.indexOf('market price history');

    function isInHistorySection(index) {
      return historyIdx >= 0 && index >= historyIdx - 20 && index < historyIdx + 2500;
    }

    const pricePointsIdx = lower.indexOf('price points');
    if (pricePointsIdx >= 0) {
      const section = text.slice(pricePointsIdx, pricePointsIdx + 700);
      const match = section.match(/Market\s*Price[\s\S]{0,48}?\$\s*([\d,]+(?:\.\d{1,2})?)/i);
      if (match) {
        return parseFloat(match[1].replace(/,/g, ''));
      }
    }

    const matches = [...text.matchAll(/Market\s*Price[\s\S]{0,48}?\$\s*([\d,]+(?:\.\d{1,2})?)/gi)];
    for (const match of matches) {
      if (isInHistorySection(match.index || 0)) continue;
      const price = parseFloat(match[1].replace(/,/g, ''));
      if (Number.isFinite(price) && price > 0) return price;
    }

    return null;
  }

  function extractLowestListingFromProductPage(root, marketPrice) {
    const text = root.innerText || '';
    const lower = text.toLowerCase();

    const asLowAs = text.match(/As\s+low\s+as\s+\$\s*([\d,]+(?:\.\d{1,2})?)/i);
    if (asLowAs) {
      const price = parseFloat(asLowAs[1].replace(/,/g, ''));
      if (isPlausibleProductPrice(price, marketPrice)) return price;
    }

    const listingsIdx = lower.indexOf('listings');
    const headerPart = listingsIdx > 0 ? text.slice(0, listingsIdx) : text.slice(0, 5000);
    const nearMintMatch = headerPart.match(/Near\s*Mint[\s\S]{0,48}?\$\s*([\d,]+(?:\.\d{1,2})?)/i);
    if (nearMintMatch) {
      const price = parseFloat(nearMintMatch[1].replace(/,/g, ''));
      if (isPlausibleProductPrice(price, marketPrice)) return price;
    }

    if (listingsIdx >= 0) {
      const listingsPart = text.slice(listingsIdx, listingsIdx + 2000);
      const priceTokens = listingsPart.match(/\$\s*[\d,]+(?:\.\d{1,2})?/g) || [];
      for (const token of priceTokens) {
        const price = parseMoneyFromText(token);
        if (price !== null && isPlausibleProductPrice(price, marketPrice)) return price;
      }
    }

    return null;
  }

  function extractPricesFromProductPage() {
    const root = getProductPageRoot();
    const marketPrice = extractMarketPriceFromProductPage(root);
    const lowestPrice = extractLowestListingFromProductPage(root, marketPrice);

    if (marketPrice === null || lowestPrice === null || marketPrice <= 0 || lowestPrice <= 0) {
      return null;
    }

    return { marketPrice, lowestPrice };
  }

  function buildPriceBadgeElement(info, prices) {
    const badge = document.createElement('div');
    badge.className = PRICE_BADGE_CLASS + ' ' + info.variant;
    badge.setAttribute('role', 'status');
    badge.setAttribute('aria-label', info.title);
    badge.setAttribute('data-mtg-discount-pct', String(info.discountPct));
    badge.setAttribute('data-mtg-price-tier', info.tier);
    badge.setAttribute('data-mtg-deal-score', String(info.dealScore));
    badge.setAttribute('data-mtg-price-title', info.title);
    badge.title = info.title;

    const tierEl = document.createElement('span');
    tierEl.className = 'mtg-price-badge__tier';
    tierEl.textContent = info.tierLabel;

    const amountEl = document.createElement('span');
    amountEl.className = 'mtg-price-badge__amount';
    amountEl.textContent = info.label;

    badge.appendChild(tierEl);
    badge.appendChild(amountEl);
    return badge;
  }

  function appendProductPriceToBadge(badge, prices) {
    badge.querySelectorAll('.mtg-collection-badge__price-row').forEach((row) => row.remove());
    if (!prices || !displayEnabled('showPriceOnProductBadge') || !featureEnabled('priceBadges')) return;

    const info = computePriceDiffInfo(prices.marketPrice, prices.lowestPrice);
    const chipStyle = getDealChipStyles(info.variant);

    const row = document.createElement('div');
    row.className = 'mtg-collection-badge__price-row';
    row.style.cssText = 'display:flex; align-items:center; gap:10px; margin-top:8px; flex-wrap:wrap; width:100%;';

    const chip = document.createElement('span');
    chip.className = 'mtg-collection-badge__price-chip';
    chip.textContent = info.productChipText;
    chip.title = info.title;
    chip.style.cssText = [
      'display:inline-flex',
      'align-items:center',
      'padding:4px 10px',
      'border-radius:999px',
      'font-size:13px',
      'font-weight:800',
      'line-height:1.2',
      'background:' + chipStyle.bg,
      'border:1px solid ' + chipStyle.border,
      'color:' + chipStyle.color
    ].join(';');

    const detail = document.createElement('span');
    detail.className = 'mtg-collection-badge__price-detail';
    detail.textContent =
      '$' + prices.lowestPrice.toFixed(2) + ' lowest · $' + prices.marketPrice.toFixed(2) + ' market';
    detail.style.cssText = 'font-size:12px; opacity:0.9;';

    row.appendChild(chip);
    row.appendChild(detail);
    badge.appendChild(row);
    badge.setAttribute('data-mtg-price-key', buildPriceKey(prices));
  }

  function removePriceBadge(panel) {
    panel.querySelectorAll('.' + PRICE_BADGE_CLASS).forEach((badge) => badge.remove());
  }

  function applyPriceBadge(panel) {
    markOverlayTile(panel);
    removePriceBadge(panel);

    if (!featureEnabled('priceBadges')) {
      panel.removeAttribute('data-mtg-price-tier');
      panel.removeAttribute('data-mtg-price-key');
      return;
    }

    const prices = extractPricesFromTile(panel);
    const priceKey = buildPriceKey(prices);
    const existingKey = panel.getAttribute('data-mtg-price-key');

    applyTilePriceMetadata(panel, prices);

    if (existingKey === priceKey && panel.querySelector('.' + PRICE_BADGE_CLASS)) {
      return;
    }

    panel.setAttribute('data-mtg-price-key', priceKey);

    if (!prices) {
      panel.removeAttribute('data-mtg-price-tier');
      return;
    }

    const info = computePriceDiffInfo(prices.marketPrice, prices.lowestPrice);
    panel.style.setProperty('position', 'relative', 'important');
    panel.setAttribute('data-mtg-price-tier', info.tier);

    const badge = buildPriceBadgeElement(info, prices);
    panel.appendChild(badge);
  }

  function applyBudgetStars() {
    if (!featureEnabled('budgetStars')) {
      document.querySelectorAll('.' + PANEL_BUDGET_STEAL_CLASS).forEach((panel) => {
        panel.classList.remove(PANEL_BUDGET_STEAL_CLASS);
      });
      return;
    }

    document.querySelectorAll('.' + PANEL_BUDGET_STEAL_CLASS).forEach((panel) => {
      panel.classList.remove(PANEL_BUDGET_STEAL_CLASS);
      const panelTitle = panel.getAttribute('title') || '';
      if (panelTitle.indexOf('Budget steal —') === 0) {
        panel.removeAttribute('title');
      }
    });

    document.querySelectorAll('[' + TILE_ATTR + ']').forEach((panel) => {
      if (panel.classList.contains(PANEL_HIDDEN_CLASS)) return;
      if (!isMissingForBargainFilter(panel)) return;
      if (!panelQualifiesAsBudget(panel) || !panelQualifiesAsSteal(panel)) return;

      const badge = panel.querySelector('.' + PRICE_BADGE_CLASS);
      const baseTitle = badge?.getAttribute('data-mtg-price-title') || badge?.title || '';
      panel.classList.add(PANEL_BUDGET_STEAL_CLASS);
      panel.title = 'Budget steal — ' + baseTitle;
    });
  }

  // --- Collection storage cache (invalidated via chrome.storage.onChanged) ---
  function invalidateCollectionCache() {
    collectionCacheValid = false;
    collectionCache = null;
    pendingOrdersCache = null;
  }

  async function loadCollectionData() {
    if (collectionCacheValid) {
      return { collection: collectionCache, pendingOrders: pendingOrdersCache };
    }
    const storage = await chrome.storage.local.get(['myCollection', 'pendingOrders']);
    collectionCache = storage.myCollection || {};
    pendingOrdersCache = storage.pendingOrders || {};
    collectionCacheValid = true;
    return { collection: collectionCache, pendingOrders: pendingOrdersCache };
  }

  // --- Collection lookup: map ManaBox keys to page cards ---
  function buildPageSetIndex(collection, pageSetSlug) {
    const byName = new Map();
    const pageCode = resolveSetCode(pageSetSlug);

    for (const [key, qty] of Object.entries(collection)) {
      const sep = key.indexOf(' | ');
      if (sep === -1) continue;

      const name = key.slice(0, sep);
      const set = key.slice(sep + 3);

      if (setsEquivalent(set, pageSetSlug) || setsEquivalent(set, pageCode)) {
        byName.set(name, (byName.get(name) || 0) + qty);
      }
    }

    return byName;
  }

  function lookupOnSetPage(pageIndex, cardName) {
    return pageIndex.get(normalizeString(cardName)) || 0;
  }

  function extractCardNameFromTile(tile, productLink, setSlug, pageSetCode) {
    const href = productLink.getAttribute('href') || '';
    const resolvedPageCode = resolveSetCode(pageSetCode || setSlug);
    const fromUrl = parseProductFromHref(href, setSlug, resolvedPageCode);
    const fromTileText = extractNameFromTileText(tile);

    if (fromTileText) {
      return { cardName: fromTileText, setCode: fromUrl?.setCode || resolvedPageCode };
    }

    if (fromUrl && isPlausibleCardName(fromUrl.cardName)) {
      return fromUrl;
    }

    const labelName = cleanVisibleCardName(readLinkLabel(productLink));
    if (labelName && isPlausibleCardName(labelName)) {
      return { cardName: labelName, setCode: fromUrl?.setCode || resolvedPageCode };
    }

    for (const selector of GRID_NAME_SELECTORS) {
      const el = tile.querySelector(selector);
      const line = cleanVisibleCardName(el?.textContent || '');
      if (line && isPlausibleCardName(line)) {
        return { cardName: line, setCode: fromUrl?.setCode || resolvedPageCode };
      }
    }

    if (fromUrl?.cardName) {
      return fromUrl;
    }

    return null;
  }

  function getSetCodeCandidates(setCode) {
    const candidates = new Set();
    if (!setCode) return [];

    candidates.add(normalizeString(setCode));
    candidates.add(resolveSetCode(setCode));

    const resolved = resolveSetCode(setCode);
    if (resolved) candidates.add(normalizeString(resolved));

    return Array.from(candidates).filter(Boolean);
  }

  function lookupCollectionCount(collection, cardName, setCode) {
    const setCodes = getSetCodeCandidates(setCode);
    for (const code of setCodes) {
      const count = collection[buildCollectionKey(cardName, code)];
      if (count) return count;
    }

    const targetName = normalizeString(cardName);
    for (const [key, qty] of Object.entries(collection)) {
      const sep = key.indexOf(' | ');
      if (sep === -1) continue;
      const keyName = key.slice(0, sep);
      const keySet = key.slice(sep + 3);
      if (keyName !== targetName) continue;
      if (setCodes.some((code) => setsEquivalent(code, keySet))) {
        return qty;
      }
    }

    return 0;
  }

  function resolveCardStatus(collection, pendingOrders, pageIndex, pendingIndex, setCode, cardName) {
    let owned = lookupCollectionCount(collection, cardName, setCode);
    if (!owned && pageIndex && pageIndex.size > 0) {
      owned = lookupOnSetPage(pageIndex, cardName);
    }

    if (owned > 0) {
      return { type: 'owned', count: owned };
    }

    let ordered = lookupCollectionCount(pendingOrders, cardName, setCode);
    if (!ordered && pendingIndex && pendingIndex.size > 0) {
      ordered = lookupOnSetPage(pendingIndex, cardName);
    }

    if (ordered > 0) {
      return { type: 'ordered', count: ordered };
    }

    return { type: 'missing', count: 0 };
  }

  // --- Grid discovery: find product links and their tile panel wrappers ---
  function findGridRoot() {
    const candidates = document.querySelectorAll(
      '[class*="search-results"], [class*="searchResults"], [class*="product-grid"], [class*="productGrid"], [class*="seller-inventory"], [class*="sellerInventory"], [class*="inventory"], main, [role="main"]'
    );
    let best = null;
    let bestCount = 0;

    candidates.forEach((el) => {
      const count = el.querySelectorAll('a[href*="/product/"]').length;
      if (count > bestCount) {
        bestCount = count;
        best = el;
      }
    });

    return bestCount > 0 ? best : document.querySelector('main') || document.body;
  }

  function collectProductLinks(root) {
    const links = [];
    const seen = new Set();

    function walk(node) {
      if (!node) return;

      if (node instanceof HTMLAnchorElement) {
        const href = node.getAttribute('href') || '';
        if (href.includes('/product/')) {
          const normalized = href.split('?')[0];
          if (!seen.has(normalized)) {
            seen.add(normalized);
            links.push(node);
          }
        }
      }

      if (node.shadowRoot) {
        walk(node.shadowRoot);
      }

      node.childNodes.forEach((child) => {
        if (child.nodeType === Node.ELEMENT_NODE) walk(child);
      });
    }

    walk(root);
    return links;
  }

  function findTilePanel(link) {
    let best = link.closest('li, article, [class*="product"], [class*="search"], [class*="grid"], [class*="card"]') || link.parentElement;
    let el = link.parentElement;

    while (el && el !== document.body) {
      const productLinks = el.querySelectorAll('a[href*="/product/"]');
      const rect = el.getBoundingClientRect();

      if (productLinks.length === 1 && rect.width >= 100 && rect.height >= 50) {
        best = el;
      }

      el = el.parentElement;
    }

    return best || link.parentElement;
  }

  function removeCountBadge(panel) {
    panel.querySelectorAll('.' + COUNT_BADGE_CLASS).forEach((badge) => badge.remove());
  }

  function ensureCountBadge(panel, status, count) {
    removeCountBadge(panel);

    const badge = document.createElement('div');
    badge.className = COUNT_BADGE_CLASS + ' ' + status;
    badge.setAttribute('role', 'img');

    if (status === 'owned') {
      badge.textContent = count > 1 ? '\u00d7' + count : '\u2713';
      const label = count + ' cop' + (count === 1 ? 'y' : 'ies') + ' owned';
      badge.title = label;
      badge.setAttribute('aria-label', 'In collection: ' + label);
      badge.style.background = getStatusColors('owned').badge || '#15803d';
    } else if (status === 'ordered') {
      badge.textContent = count > 1 ? '\u00d7' + count + ' ORD' : 'ORDERED';
      const label = count + ' cop' + (count === 1 ? 'y' : 'ies') + ' on order (not in collection yet)';
      badge.title = label;
      badge.setAttribute('aria-label', 'Ordered: ' + label);
      badge.style.background = getStatusColors('ordered').badge || '#ca8a04';
    } else {
      badge.textContent = 'NEED';
      badge.title = 'Not in your collection';
      badge.setAttribute('aria-label', 'Missing from collection');
      badge.style.background = getStatusColors('missing').badge || '#b91c1c';
    }

    panel.appendChild(badge);
  }

  // --- Grid tile styling, visibility filters, and summary chip counts ---
  function applyPanelStyle(panel, status, count, cardName) {
    markOverlayTile(panel);
    panel.classList.add(PANEL_CLASS);
    panel.classList.remove(OWNED_CLASS, MISSING_CLASS, ORDERED_CLASS);
    panel.removeAttribute('data-mtg-owned-count');
    panel.setAttribute('data-mtg-status', status);

    panel.style.removeProperty('background-color');
    panel.style.removeProperty('border');
    panel.style.removeProperty('box-shadow');

    const colors = getStatusColors(status === 'ordered' ? 'ordered' : status === 'owned' ? 'owned' : 'missing');

    if (status === 'owned') {
      panel.classList.add(OWNED_CLASS);
      panel.style.setProperty('background-color', colors.bg || '#dcfce7', 'important');
      panel.style.setProperty('border', '2px solid ' + (colors.border || '#22c55e'), 'important');
      panel.style.setProperty('box-shadow', 'inset 6px 0 0 ' + (colors.accent || '#16a34a'), 'important');
      panel.title = cardName + ' — Owned: ' + count + ' cop' + (count === 1 ? 'y' : 'ies');
      ensureCountBadge(panel, 'owned', count);
    } else if (status === 'ordered') {
      panel.classList.add(ORDERED_CLASS);
      panel.style.setProperty('background-color', colors.bg || '#fef9c3', 'important');
      panel.style.setProperty('border', '2px solid ' + (colors.border || '#eab308'), 'important');
      panel.style.setProperty('box-shadow', 'inset 6px 0 0 ' + (colors.accent || '#ca8a04'), 'important');
      panel.title = cardName + ' — Ordered: ' + count + ' cop' + (count === 1 ? 'y' : 'ies') + ' (not in collection yet)';
      ensureCountBadge(panel, 'ordered', count);
    } else {
      panel.classList.add(MISSING_CLASS);
      panel.style.setProperty('background-color', colors.bg || '#fee2e2', 'important');
      panel.style.setProperty('border', '2px solid ' + (colors.border || '#ef4444'), 'important');
      panel.style.setProperty('box-shadow', 'inset 6px 0 0 ' + (colors.accent || '#dc2626'), 'important');
      panel.title = cardName + ' — Missing from your collection';
      ensureCountBadge(panel, 'missing', 0);
    }

    applyPanelVisibilityClasses(panel, !isPanelVisible(panel));
  }

  function panelQualifiesAsDeal(panel) {
    const badge = panel.querySelector('.' + PRICE_BADGE_CLASS);
    if (!badge) return false;

    const tier = badge.getAttribute('data-mtg-price-tier') || '';
    if (isDealTierGoodOrBetter(tier)) return true;
    return false;
  }

  function panelQualifiesAsSteal(panel) {
    const badge = panel.querySelector('.' + PRICE_BADGE_CLASS);
    if (!badge) return false;
    return badge.getAttribute('data-mtg-price-tier') === 'steal';
  }

  function panelQualifiesAsBudget(panel) {
    if (!panelQualifiesAsDeal(panel) && !panelQualifiesAsSteal(panel)) return false;

    const rarity = panel.getAttribute('data-mtg-rarity') || '';
    const lowestPrice = parseFloat(panel.getAttribute('data-mtg-lowest-price') || '');
    return qualifiesForBudget(lowestPrice, rarity);
  }

  function isMissingForBargainFilter(panel) {
    const status = panel.getAttribute('data-mtg-status');
    if (!status) return true;
    return status === 'missing';
  }

  function isPanelVisible(panel) {
    const status = panel.getAttribute('data-mtg-status');
    if (status && panelFilters[status] === false) return false;

    const tier = panel.getAttribute('data-mtg-price-tier') || '';
    if (tier && panelFilters.priceTier[tier] === false) return false;

    if (panelFilters.dealsOnly) {
      if (!isMissingForBargainFilter(panel)) return false;
      if (!panelQualifiesAsDeal(panel)) return false;
    }

    if (panelFilters.stealsOnly) {
      if (!isMissingForBargainFilter(panel)) return false;
      if (!panelQualifiesAsSteal(panel)) return false;
    }

    if (panelFilters.budgetOnly) {
      if (!isMissingForBargainFilter(panel)) return false;
      if (!panelQualifiesAsBudget(panel)) return false;
    }

    return true;
  }

  function countPagePriceTiers() {
    const counts = { over: 0, fair: 0, ok: 0, good: 0, steal: 0 };
    document.querySelectorAll('[' + TILE_ATTR + ']').forEach((panel) => {
      const tier = panel.getAttribute('data-mtg-price-tier') || '';
      if (counts[tier] !== undefined) counts[tier]++;
    });
    return counts;
  }

  function hasAnyPriceTierCounts(tierCounts) {
    return PRICE_TIER_KEYS.some((tier) => (tierCounts[tier] || 0) > 0);
  }

  function buildPriceTierChipsHtml(tierCounts) {
    let html = '';
    PRICE_TIER_KEYS.forEach((tier) => {
      const count = tierCounts[tier] || 0;
      if (!count) return;

      const active = panelFilters.priceTier[tier] !== false;
      html +=
        '<button type="button" class="mtg-chip mtg-chip-tier-' +
        tier +
        (active ? ' mtg-chip-active' : ' mtg-chip-inactive') +
        '" data-mtg-filter="tier-' +
        tier +
        '" aria-pressed="' +
        (active ? 'true' : 'false') +
        '" title="Show or hide ' +
        PRICE_TIER_LABELS[tier] +
        ' priced cards">' +
        count +
        ' ' +
        PRICE_TIER_LABELS[tier] +
        '</button>';
    });
    return html;
  }

  function countPageDeals() {
    let deals = 0;
    document.querySelectorAll('[' + TILE_ATTR + ']').forEach((panel) => {
      if (isMissingForBargainFilter(panel) && panelQualifiesAsDeal(panel)) deals++;
    });
    return deals;
  }

  function countPageSteals() {
    let steals = 0;
    document.querySelectorAll('[' + TILE_ATTR + ']').forEach((panel) => {
      if (isMissingForBargainFilter(panel) && panelQualifiesAsSteal(panel)) steals++;
    });
    return steals;
  }

  function countPageBudget() {
    let budget = 0;
    document.querySelectorAll('[' + TILE_ATTR + ']').forEach((panel) => {
      if (isMissingForBargainFilter(panel) && panelQualifiesAsBudget(panel)) budget++;
    });
    return budget;
  }

  function shouldShowBargainFilters(stats) {
    if (stats.showBargainFilters) return true;
    return (
      (stats.deals || 0) > 0 ||
      (stats.steals || 0) > 0 ||
      (stats.budget || 0) > 0 ||
      hasAnyPriceTierCounts(stats.tierCounts || {})
    );
  }

  function buildBargainChipsHtml(stats) {
    if (!shouldShowBargainFilters(stats)) return '';

    const dealCount = stats.deals || 0;
    const stealCount = stats.steals || 0;
    const budgetCount = stats.budget || 0;
    const budgetTitle = getBudgetFilterTitle();

    function bargainChipState(count, active) {
      let cls = active ? 'mtg-chip-active' : 'mtg-chip-inactive';
      if (count === 0) cls += ' mtg-chip-empty';
      return cls;
    }

    return (
      '<button type="button" class="mtg-chip mtg-chip-deals ' +
      bargainChipState(dealCount, panelFilters.dealsOnly) +
      '" data-mtg-filter="deals" aria-pressed="' +
      (panelFilters.dealsOnly ? 'true' : 'false') +
      '" title="Show only missing cards that are GOOD deals">' +
      dealCount +
      ' deals</button>' +
      '<button type="button" class="mtg-chip mtg-chip-steals ' +
      bargainChipState(stealCount, panelFilters.stealsOnly) +
      '" data-mtg-filter="steals" aria-pressed="' +
      (panelFilters.stealsOnly ? 'true' : 'false') +
      '" title="Show only missing cards rated STEAL">' +
      stealCount +
      ' steals</button>' +
      '<button type="button" class="mtg-chip mtg-chip-budget ' +
      bargainChipState(budgetCount, panelFilters.budgetOnly) +
      '" data-mtg-filter="budget" aria-pressed="' +
      (panelFilters.budgetOnly ? 'true' : 'false') +
      '" title="' +
      budgetTitle +
      '">' +
      budgetCount +
      ' budget</button>'
    );
  }

  function findSearchCardTiles() {
    const setSlug = getSearchSetSlug();
    const pageSetCode = resolveSetCode(getSearchSetCode() || setSlug);
    const gridRoot = findGridRoot();
    const links = collectProductLinks(gridRoot);
    const seenHrefs = new Set();
    const tiles = [];

    links.forEach((link) => {
      const href = link.getAttribute('href') || '';
      const normalizedHref = href.split('?')[0];
      if (seenHrefs.has(normalizedHref)) return;

      const panel = findTilePanel(link);
      const parsed = extractCardNameFromTile(panel || link, link, setSlug, pageSetCode);
      if (!parsed || isNoiseCardName(parsed.cardName)) return;

      seenHrefs.add(normalizedHref);
      tiles.push({
        panel: panel || link,
        cardName: parsed.cardName,
        setCode: parsed.setCode || pageSetCode,
        href: normalizedHref
      });
    });

    return tiles;
  }

  // --- Grid layout: visible tiles first, then next-page tile, then hidden ---
  function findTileListParent(tiles) {
    if (!tiles.length) return null;

    const panels = tiles.map((tile) => tile.panel);
    let parent = panels[0].parentElement;

    while (parent && parent !== document.body) {
      if (panels.every((panel) => panel.parentElement === parent)) {
        return parent;
      }
      parent = parent.parentElement;
    }

    return panels[0].parentElement;
  }

  function findNextPageButton() {
    const candidates = document.querySelectorAll(
      'a[aria-label="Next page"], button[aria-label="Next page"]'
    );

    for (const btn of candidates) {
      if (btn.getAttribute('aria-disabled') === 'true') continue;
      if (btn instanceof HTMLButtonElement && btn.disabled) continue;
      if (btn.classList.contains('is-disabled') || btn.classList.contains('disabled')) continue;
      return btn;
    }

    return null;
  }

  function gridOrderMatches(parent, orderedNodes) {
    const relevant = new Set(orderedNodes);
    const current = [...parent.children].filter((child) => relevant.has(child));
    if (current.length !== orderedNodes.length) return false;
    return orderedNodes.every((node, index) => current[index] === node);
  }

  function getOrCreateNextPagePanel() {
    let panel = document.getElementById(NEXT_PAGE_PANEL_ID);
    if (panel) return panel;

    panel = document.createElement('div');
    panel.id = NEXT_PAGE_PANEL_ID;
    panel.className = NEXT_PAGE_PANEL_CLASS;
    panel.setAttribute(TILE_ATTR, '1');
    panel.setAttribute('role', 'button');
    panel.tabIndex = 0;
    panel.title = 'Go to next page';
    panel.innerHTML =
      '<span class="mtg-next-page-panel__icon" aria-hidden="true">' +
      '<svg viewBox="0 0 320 512" xmlns="http://www.w3.org/2000/svg" focusable="false">' +
      '<path fill="currentColor" d="M305 239c9.4 9.4 9.4 24.6 0 33.9L113 465c-9.4 9.4-24.6 9.4-33.9 0s-9.4-24.6 0-33.9l175-175L79 81c-9.4-9.4-9.4-24.6 0-33.9s24.6-9.4 33.9 0L305 239z"></path>' +
      '</svg></span>' +
      '<span class="mtg-next-page-panel__label">Next page</span>' +
      '<span class="mtg-next-page-panel__hint">More cards on the next page</span>';

    panel.addEventListener('click', navigateToNextPage);
    panel.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        navigateToNextPage();
      }
    });

    return panel;
  }

  function layoutGridPanels(tiles, nextPanel) {
    const panels = tiles.map((tile) => tile.panel);
    const byParent = new Map();
    const mainParent = findTileListParent(tiles);

    panels.forEach((panel) => {
      const parent = panel.parentElement;
      if (!parent) return;
      if (!byParent.has(parent)) byParent.set(parent, []);
      byParent.get(parent).push(panel);
    });

    byParent.forEach((groupPanels, parent) => {
      const visible = [];
      const hidden = [];

      groupPanels.forEach((panel) => {
        if (panel.classList.contains(PANEL_HIDDEN_CLASS)) hidden.push(panel);
        else visible.push(panel);
      });

      const includeNext = nextPanel && parent === mainParent;
      const ordered = [...visible];
      if (includeNext) ordered.push(nextPanel);
      ordered.push(...hidden);

      if (gridOrderMatches(parent, ordered)) return;

      const fragment = document.createDocumentFragment();
      ordered.forEach((node) => fragment.appendChild(node));
      parent.insertBefore(fragment, parent.firstChild);
    });
  }

  function removeNextPagePanel() {
    const panel = document.getElementById(NEXT_PAGE_PANEL_ID);
    if (panel) panel.remove();
  }

  function navigateToNextPage() {
    const nextBtn = findNextPageButton();
    if (!nextBtn) return;
    nextBtn.click();
  }

  function ensureNextPagePanel(tiles) {
    if (!findNextPageButton()) {
      removeNextPagePanel();
      return null;
    }

    return getOrCreateNextPagePanel();
  }

  function applyGridLayout(tiles) {
    tiles = tiles || findSearchCardTiles();
    if (!tiles.length) {
      removeNextPagePanel();
      return;
    }

    let nextPanel = null;
    if (featureEnabled('nextPagePanel')) {
      nextPanel = ensureNextPagePanel(tiles);
    } else {
      removeNextPagePanel();
    }

    if (!featureEnabled('gridReorder')) {
      if (nextPanel) {
        const parent = findTileListParent(tiles);
        if (parent) parent.appendChild(nextPanel);
      }
      return;
    }

    layoutGridPanels(tiles, nextPanel);
  }

  // --- Injected CSS for tiles, summary bar, product tools, next-page panel ---
  function ensureGridStyles() {
    let style = document.getElementById(STYLE_ID);
    if (!style) {
      style = document.createElement('style');
      style.id = STYLE_ID;
      document.head.appendChild(style);
    }

    const owned = getStatusColors('owned');
    const missing = getStatusColors('missing');
    const ordered = getStatusColors('ordered');

    style.textContent = `
      .${PANEL_CLASS} {
        transition: background-color 0.15s ease, border-color 0.15s ease, box-shadow 0.15s ease;
        border-radius: 8px !important;
        position: relative !important;
        overflow: visible !important;
      }
      .${PANEL_CLASS}.${OWNED_CLASS} {
        background-color: ${owned.bg || '#dcfce7'} !important;
        border: 2px solid ${owned.border || '#22c55e'} !important;
        box-shadow: inset 6px 0 0 ${owned.accent || '#16a34a'} !important;
      }
      .${PANEL_CLASS}.${MISSING_CLASS} {
        background-color: ${missing.bg || '#fee2e2'} !important;
        border: 2px solid ${missing.border || '#ef4444'} !important;
        box-shadow: inset 6px 0 0 ${missing.accent || '#dc2626'} !important;
      }
      .${PANEL_CLASS}.${ORDERED_CLASS} {
        background-color: ${ordered.bg || '#fef9c3'} !important;
        border: 2px solid ${ordered.border || '#eab308'} !important;
        box-shadow: inset 6px 0 0 ${ordered.accent || '#ca8a04'} !important;
      }
      .${COUNT_BADGE_CLASS} {
        position: absolute;
        bottom: 8px;
        right: 8px;
        top: auto;
        z-index: 5;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        min-width: 28px;
        height: 24px;
        padding: 0 8px;
        border-radius: 6px;
        font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
        font-size: 12px;
        font-weight: 800;
        letter-spacing: 0.02em;
        line-height: 1;
        box-shadow: 0 1px 3px rgba(0, 0, 0, 0.18);
        pointer-events: none;
      }
      .${COUNT_BADGE_CLASS}.owned {
        background: #15803d;
        color: #ffffff;
        border: 1px solid #14532d;
      }
      .${COUNT_BADGE_CLASS}.missing {
        background: #b91c1c;
        color: #ffffff;
        border: 1px solid #7f1d1d;
        font-size: 10px;
        font-weight: 800;
        letter-spacing: 0.06em;
        padding: 0 6px;
      }
      .${COUNT_BADGE_CLASS}.ordered {
        background: #ca8a04;
        color: #ffffff;
        border: 1px solid #854d0e;
        font-size: 10px;
        font-weight: 800;
        letter-spacing: 0.04em;
        padding: 0 6px;
      }
      .${PRICE_BADGE_CLASS} {
        position: absolute;
        top: 8px;
        right: 8px;
        bottom: auto;
        left: auto;
        z-index: 6;
        display: inline-flex;
        flex-direction: column;
        align-items: flex-end;
        justify-content: center;
        min-width: 52px;
        height: auto;
        padding: 3px 7px;
        border-radius: 6px;
        font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
        font-size: 11px;
        font-weight: 800;
        letter-spacing: 0.02em;
        line-height: 1.15;
        box-shadow: 0 1px 3px rgba(0, 0, 0, 0.18);
        pointer-events: none;
        gap: 1px;
      }
      .${PRICE_BADGE_CLASS} .mtg-price-badge__tier {
        font-size: 9px;
        font-weight: 800;
        letter-spacing: 0.07em;
        opacity: 0.92;
      }
      .${PRICE_BADGE_CLASS} .mtg-price-badge__amount {
        font-size: 11px;
        font-weight: 800;
        white-space: nowrap;
      }
      .${PRICE_BADGE_CLASS}.price-over {
        background: #fecaca;
        color: #991b1b;
        border: 1px solid #ef4444;
      }
      .${PRICE_BADGE_CLASS}.price-fair {
        background: #e5e7eb;
        color: #374151;
        border: 1px solid #9ca3af;
      }
      .${PRICE_BADGE_CLASS}.price-ok {
        background: #fef9c3;
        color: #854d0e;
        border: 1px solid #eab308;
      }
      .${PRICE_BADGE_CLASS}.price-good {
        background: #bbf7d0;
        color: #14532d;
        border: 1px solid #22c55e;
      }
      .${PRICE_BADGE_CLASS}.price-steal {
        background: #14532d;
        color: #ffffff;
        border: 1px solid #052e16;
      }
      .${PANEL_BUDGET_STEAL_CLASS}::before {
        content: "\\2605";
        position: absolute;
        top: 4px;
        left: 4px;
        z-index: 9;
        display: flex;
        align-items: center;
        justify-content: center;
        width: 66px;
        height: 66px;
        font-size: 42px;
        font-weight: 800;
        line-height: 1;
        color: #fbbf24;
        text-shadow: 0 0 12px rgba(251, 191, 36, 0.95), 0 0 22px rgba(245, 158, 11, 0.75), 0 2px 4px rgba(0, 0, 0, 0.55);
        pointer-events: none;
      }
      #${SUMMARY_ID} {
        display: flex;
        flex-direction: column;
        align-items: stretch;
        gap: 12px;
        padding: 14px 18px;
        border-radius: 12px;
        margin: 0 0 16px;
        font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
        font-size: 14px;
        line-height: 1.4;
        background: #ffffff;
        border: 1px solid #e4e7ec;
        box-shadow: 0 2px 8px rgba(16, 24, 40, 0.08);
        color: #344054;
      }
      #${SUMMARY_ID} > .mtg-summary-header {
        display: flex;
        align-items: center;
        justify-content: space-between;
        flex-wrap: wrap;
        gap: 8px;
      }
      #${SUMMARY_ID} .mtg-summary-title {
        font-weight: 700;
        font-size: 15px;
        color: #101828;
        margin-right: 4px;
      }
      #${SUMMARY_ID} .mtg-summary-chips {
        display: flex;
        flex-wrap: wrap;
        gap: 10px;
      }
      #${SUMMARY_ID} .mtg-chip {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        padding: 6px 12px;
        border-radius: 999px;
        font-size: 13px;
        font-weight: 700;
        border: 1px solid transparent;
        cursor: pointer;
        font-family: inherit;
        appearance: none;
        -webkit-appearance: none;
        transition: opacity 0.15s ease, transform 0.1s ease, box-shadow 0.15s ease;
      }
      #${SUMMARY_ID} .mtg-chip-owned {
        background: #dcfce7;
        color: #166534;
        border-color: #86efac;
      }
      #${SUMMARY_ID} .mtg-chip-missing {
        background: #fee2e2;
        color: #991b1b;
        border-color: #fca5a5;
      }
      #${SUMMARY_ID} .mtg-chip-ordered {
        background: #fef9c3;
        color: #854d0e;
        border-color: #fde047;
      }
      #${SUMMARY_ID} .mtg-chip-total {
        background: #f3f4f6;
        color: #374151;
        border-color: #d1d5db;
      }
      #${SUMMARY_ID} .mtg-chip-deals {
        background: #ecfdf5;
        color: #065f46;
        border-color: #6ee7b7;
      }
      #${SUMMARY_ID} .mtg-chip-steals {
        background: #14532d;
        color: #ffffff;
        border-color: #052e16;
      }
      #${SUMMARY_ID} .mtg-chip-budget {
        background: #fef3c7;
        color: #92400e;
        border-color: #fbbf24;
      }
      #${SUMMARY_ID} .mtg-summary-section {
        display: flex;
        flex-direction: column;
        gap: 8px;
        width: 100%;
      }
      #${SUMMARY_ID} .mtg-summary-subtitle {
        font-size: 12px;
        font-weight: 700;
        letter-spacing: 0.04em;
        text-transform: uppercase;
        color: #667085;
      }
      #${SUMMARY_ID} .mtg-chip-tier-over {
        background: #fecaca;
        color: #991b1b;
        border-color: #ef4444;
      }
      #${SUMMARY_ID} .mtg-chip-tier-fair {
        background: #e5e7eb;
        color: #374151;
        border-color: #9ca3af;
      }
      #${SUMMARY_ID} .mtg-chip-tier-ok {
        background: #fef9c3;
        color: #854d0e;
        border-color: #eab308;
      }
      #${SUMMARY_ID} .mtg-chip-tier-good {
        background: #bbf7d0;
        color: #14532d;
        border-color: #22c55e;
      }
      #${SUMMARY_ID} .mtg-chip-tier-steal {
        background: #14532d;
        color: #ffffff;
        border-color: #052e16;
      }
      #${SUMMARY_ID} .mtg-summary-note {
        color: #667085;
        font-size: 13px;
      }
      #${SUMMARY_ID} .mtg-chip:hover {
        transform: translateY(-1px);
        box-shadow: 0 2px 6px rgba(16, 24, 40, 0.12);
      }
      #${SUMMARY_ID} .mtg-chip:focus-visible {
        outline: 2px solid #2563eb;
        outline-offset: 2px;
      }
      #${SUMMARY_ID} .mtg-chip-inactive {
        opacity: 0.42;
        filter: grayscale(0.35);
      }
      #${SUMMARY_ID} .mtg-chip-empty {
        opacity: 0.72;
      }
      #${SUMMARY_ID} .mtg-chip-empty.mtg-chip-inactive {
        opacity: 0.38;
      }
      #${PRODUCT_TOOLS_ID} {
        display: flex;
        flex-direction: column;
        gap: 10px;
        margin: 8px 0 16px;
        max-width: 100%;
      }
      #${PRODUCT_CART_ID} .mtg-summary-section {
        display: flex;
        flex-direction: column;
        gap: 8px;
        width: 100%;
      }
      #${PRODUCT_CART_ID} {
        width: 100%;
      }
      #${PRODUCT_CART_ID} .mtg-summary-section--cart {
        padding: 12px 14px;
        background: #f9fafb;
        border: 1px solid #e5e7eb;
        border-radius: 8px;
      }
      #${PRODUCT_CART_ID} .mtg-summary-subtitle {
        display: block;
        font-size: 11px;
        font-weight: 700;
        color: #6b7280;
        letter-spacing: 0.05em;
        text-transform: uppercase;
        margin-bottom: 6px;
      }
      #${PRODUCT_CART_ID} .mtg-cart-estimate {
        max-width: none;
      }
      #${PRODUCT_TOOLS_ID} #${BADGE_ID} {
        margin-top: 0;
      }
      .${PANEL_HIDDEN_CLASS} {
        opacity: 0 !important;
        pointer-events: none !important;
        user-select: none !important;
      }
      .${PANEL_GONE_CLASS} {
        display: none !important;
        pointer-events: none !important;
        user-select: none !important;
      }
      .${NEXT_PAGE_PANEL_CLASS} {
        display: flex;
        flex-direction: column;
        align-items: center;
        justify-content: center;
        gap: 10px;
        min-height: 220px;
        padding: 20px 16px;
        border: 2px dashed #cbd5e1;
        border-radius: 8px;
        background: linear-gradient(135deg, #f8fafc 0%, #eef2ff 100%);
        color: #1e3a8a;
        cursor: pointer;
        box-sizing: border-box;
        font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
        text-align: center;
        transition: border-color 0.15s ease, background 0.15s ease, box-shadow 0.15s ease;
      }
      .${NEXT_PAGE_PANEL_CLASS}:hover {
        border-color: #3b82f6;
        background: linear-gradient(135deg, #eff6ff 0%, #dbeafe 100%);
        box-shadow: 0 4px 14px rgba(59, 130, 246, 0.18);
      }
      .${NEXT_PAGE_PANEL_CLASS}:focus-visible {
        outline: 2px solid #3b82f6;
        outline-offset: 2px;
      }
      .${NEXT_PAGE_PANEL_CLASS} .mtg-next-page-panel__icon {
        display: flex;
        align-items: center;
        justify-content: center;
        width: 48px;
        height: 48px;
        border-radius: 999px;
        background: #dbeafe;
        color: #1d4ed8;
      }
      .${NEXT_PAGE_PANEL_CLASS} .mtg-next-page-panel__icon svg {
        width: 18px;
        height: 18px;
      }
      .${NEXT_PAGE_PANEL_CLASS} .mtg-next-page-panel__label {
        font-size: 16px;
        font-weight: 800;
        letter-spacing: 0.01em;
      }
      .${NEXT_PAGE_PANEL_CLASS} .mtg-next-page-panel__hint {
        font-size: 12px;
        font-weight: 600;
        color: #64748b;
        max-width: 12rem;
        line-height: 1.35;
      }
    `;
  }

  function updateSummaryBargainStats(stats) {
    const summary = document.getElementById(SUMMARY_ID);
    if (!summary) return;

    const chipsRow = summary.querySelector('.mtg-summary-section--collection .mtg-summary-chips');
    if (!chipsRow) return;

    chipsRow.querySelectorAll('[data-mtg-filter="deals"], [data-mtg-filter="steals"], [data-mtg-filter="budget"]').forEach((chip) => {
      chip.remove();
    });

    const bargainHtml = buildBargainChipsHtml(stats);
    if (!bargainHtml) return;

    const totalChip = chipsRow.querySelector('[data-mtg-filter="total"]');
    const wrapper = document.createElement('div');
    wrapper.innerHTML = bargainHtml;
    const newChips = [...wrapper.children];

    newChips.forEach((chip) => {
      chip.addEventListener('click', () => {
        togglePanelFilter(chip.getAttribute('data-mtg-filter'));
      });
      if (totalChip) {
        totalChip.insertAdjacentElement('beforebegin', chip);
      } else {
        chipsRow.appendChild(chip);
      }
    });

    updateSummaryChipStates();
  }

  function updateSummaryDealStat(deals, steals, budget, tierCounts) {
    updateSummaryBargainStats({
      deals,
      steals: steals || 0,
      budget: budget || 0,
      tierCounts: tierCounts || {},
      showBargainFilters: true
    });
  }

  function updateSummaryPriceTierStats(tierCounts) {
    const summary = document.getElementById(SUMMARY_ID);
    if (!summary) return;

    const tierHtml = buildPriceTierChipsHtml(tierCounts);
    let section = summary.querySelector('.mtg-summary-section--prices');

    if (!tierHtml) {
      if (section) section.remove();
      return;
    }

    if (!section) {
      section = document.createElement('div');
      section.className = 'mtg-summary-section mtg-summary-section--prices';
      section.innerHTML =
        '<span class="mtg-summary-subtitle">Price rating</span><div class="mtg-summary-chips"></div>';
      summary.appendChild(section);
    }

    const chips = section.querySelector('.mtg-summary-chips');
    chips.innerHTML = tierHtml;
    chips.querySelectorAll('[data-mtg-filter]').forEach((chip) => {
      chip.addEventListener('click', () => {
        togglePanelFilter(chip.getAttribute('data-mtg-filter'));
      });
    });
    updateSummaryChipStates();
  }

  // --- Seller cart UI on grid / search / seller product pages ---
  function removeSearchSummary() {
    const existing = document.getElementById(SUMMARY_ID);
    if (existing) existing.remove();
    const tools = document.getElementById(PRODUCT_TOOLS_ID);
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
      );
      panel.removeAttribute('data-mtg-owned-count');
      panel.removeAttribute('data-mtg-status');
      panel.removeAttribute('data-mtg-href');
      panel.removeAttribute('data-mtg-price-tier');
      panel.removeAttribute('data-mtg-rarity');
      panel.removeAttribute('data-mtg-lowest-price');
      panel.removeAttribute('title');
      panel.style.removeProperty('background-color');
      panel.style.removeProperty('border');
      panel.style.removeProperty('box-shadow');
      removeCountBadge(panel);
      removePriceBadge(panel);
      panel.removeAttribute('data-mtg-price-key');
      panel.removeAttribute(TILE_ATTR);
    });
  }

  function panelsNeedPriceUpdate(tiles) {
    return tiles.some(({ panel }) => {
      if (!panel.getAttribute(TILE_ATTR)) return true;
      const priceKey = buildPriceKey(extractPricesFromTile(panel));
      return panel.getAttribute('data-mtg-price-key') !== priceKey;
    });
  }

  function panelsNeedRecolor(tiles) {
    return tiles.some(({ panel, href }) => {
      if (!panel.classList.contains(PANEL_CLASS)) return true;
      return panel.getAttribute('data-mtg-href') !== href;
    });
  }

  // --- Main grid pass: color tiles, inject summary, apply filters + layout ---
  async function colorSearchGrid() {
    try {
      if (isOverlayQuiet()) {
        return;
      }

      if (!featureEnabled('collectionOverlay') && !featureEnabled('priceBadges')) {
        return;
      }

      const tiles = findSearchCardTiles();
      if (!tiles.length) return;

      const signature = tiles.map((tile) => tile.href).sort().join('|');
      const needsRecolor = panelsNeedRecolor(tiles);
      const needsPriceUpdate = panelsNeedPriceUpdate(tiles);
      const gridChanged = signature !== lastGridSignature;

      if (!gridChanged && !needsRecolor && !needsPriceUpdate) {
        applyPanelFilters(tiles);
        applyBudgetStars();
        return;
      }

      beginOverlayUpdate();

      await refreshPriceDealPreset();

      const { collection, pendingOrders } = await loadCollectionData();
      const hasCollection = Object.keys(collection).length > 0 || Object.keys(pendingOrders).length > 0;

      ensureGridStyles();

      if (hasCollection && (needsRecolor || gridChanged)) {
        clearGridColors();
      }

      const pageSetSlug = getSearchSetSlug();
      const pageIndex = buildPageSetIndex(collection, pageSetSlug);
      const pendingIndex = buildPageSetIndex(pendingOrders, pageSetSlug);

      let owned = 0;
      let ordered = 0;
      let missing = 0;

      tiles.forEach(({ panel, cardName, href, setCode: tileSetCode }) => {
        if (needsPriceUpdate || gridChanged || needsRecolor) {
          applyPriceBadge(panel);
        }

        if (hasCollection && featureEnabled('collectionOverlay') && (needsRecolor || gridChanged)) {
          const status = resolveCardStatus(
            collection,
            pendingOrders,
            pageIndex,
            pendingIndex,
            tileSetCode || pageSetSlug,
            cardName
          );
          applyPanelStyle(panel, status.type, status.count, cardName);
          panel.setAttribute('data-mtg-href', href);

          if (status.type === 'owned') owned++;
          else if (status.type === 'ordered') ordered++;
          else missing++;
        }
      });

      applyBudgetStars();
      const deals = countPageDeals();
      const steals = countPageSteals();
      const budget = countPageBudget();
      const tierCounts = countPagePriceTiers();
      const hasPriceTiers = hasAnyPriceTierCounts(tierCounts);
      const summaryStats = {
        owned,
        ordered,
        missing,
        total: tiles.length,
        deals,
        steals,
        budget,
        tierCounts,
        hasCollection,
        showBargainFilters: hasPriceTiers || deals > 0 || steals > 0 || budget > 0
      };

      if (!displayEnabled('showGridSummary')) {
        removeSearchSummary();
      } else if (hasCollection && featureEnabled('collectionOverlay') && (needsRecolor || gridChanged)) {
        injectSearchSummary(summaryStats);
      } else if (!hasCollection) {
        if (featureEnabled('priceBadges') && (deals > 0 || steals > 0 || budget > 0 || hasPriceTiers)) {
          injectSearchSummary(summaryStats);
        } else {
          removeSearchSummary();
        }
      } else {
        updateSummaryDealStat(deals, steals, budget, tierCounts);
        updateSummaryPriceTierStats(tierCounts);
        updateSummaryChipStates();
      }

      applyPanelFilters(tiles);
      ensureSellerCartUi();
      lastGridSignature = signature;
    } catch (err) {
      console.warn('[ManaMatch] Search grid coloring failed:', err);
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
})();
