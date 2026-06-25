// --- prices-collection.js ---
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
