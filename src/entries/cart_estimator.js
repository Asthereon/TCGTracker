/**
 * Seller cart estimator — sync, storage, and free-shipping UI.
 *
 * On /cart: scrapes per-seller item totals (not shipping-inclusive totals), reads
 * API payloads from cart_hook_page.js, renders sidebar panel.
 * On seller/search pages: exposed as globalThis.CartEstimator for content.js.
 *
 * Storage: sellerCartTotals, cartEstimatorSettings. See AGENTS.md.
 */
(function () {
  'use strict';

  const STORAGE_KEY = 'sellerCartTotals';
  const SETTINGS_KEY = 'cartEstimatorSettings';
  const CART_STYLE_ID = 'mtg-cart-estimator-styles';
  const CART_SECTION_CLASS = 'mtg-summary-section--cart';
  const CART_PANEL_ID = 'mtg-cart-estimator-panel';

  const DEFAULT_SETTINGS = { freeShippingMin: 5 };

  let cartSyncDisabled = false;
  let cartPageObserver = null;
  let cartSyncTimer = null;
  let cartSyncAttempts = 0;
  let cartSyncPaused = false;
  let lastSavedTotalsJson = '';
  let cartSyncInFlight = null;
  const MAX_CART_SYNC_ATTEMPTS = 25;

  function isExtensionContextValid() {
    try {
      return typeof chrome !== 'undefined' && !!chrome.runtime?.id;
    } catch (err) {
      return false;
    }
  }

  function isContextInvalidatedError(err) {
    const message = String(err?.message || err || '');
    return message.includes('Extension context invalidated');
  }

  function disableCartPageSync() {
    if (cartSyncDisabled) return;
    cartSyncDisabled = true;
    if (cartSyncTimer) {
      clearTimeout(cartSyncTimer);
      cartSyncTimer = null;
    }
    if (cartPageObserver) {
      cartPageObserver.disconnect();
      cartPageObserver = null;
    }
  }

  async function storageGet(keys) {
    if (!isExtensionContextValid()) {
      disableCartPageSync();
      throw new Error('Extension context invalidated');
    }
    try {
      return await chrome.storage.local.get(keys);
    } catch (err) {
      if (isContextInvalidatedError(err)) disableCartPageSync();
      throw err;
    }
  }

  async function storageSet(payload) {
    if (!isExtensionContextValid()) {
      disableCartPageSync();
      throw new Error('Extension context invalidated');
    }
    try {
      await chrome.storage.local.set(payload);
    } catch (err) {
      if (isContextInvalidatedError(err)) disableCartPageSync();
      throw err;
    }
  }

  function roundMoney(value) {
    return Math.round(value * 100) / 100;
  }

  function parseMoneyFromText(text) {
    return globalThis.ManaMatchShared?.parseMoneyFromText(text) ?? null;
  }

  function parseSellerHref(href) {
    if (!href) return null;
    const match = href.match(/\/sellers\/([^/]+)\/([^/?#]+)/i);
    if (!match) return null;
    return { slug: match[1].toLowerCase(), key: match[2] };
  }

  // --- Seller detection (URL, query params, filter banner, DOM links) ---

  function getSellerFromLocation(loc) {
    const parsed = parseSellerHref(loc.pathname);
    if (!parsed) return null;
    return { ...parsed, name: titleCaseFromSlug(parsed.slug) };
  }

  function getSellerFromSearchParams(loc) {
    const params = new URLSearchParams(loc?.search || '');
    for (const param of ['seller', 'Seller', 'partner', 'store', 'sellerKey', 'sellerName']) {
      const raw = params.get(param);
      if (!raw) continue;
      const slug = slugifySellerName(raw);
      if (slug) return { slug, key: slug, name: raw.trim() };
    }
    return null;
  }

  function getSellerFromFilterBanner() {
    const cacheKey = location.href;
    if (getSellerFromFilterBanner._cacheKey === cacheKey) {
      return getSellerFromFilterBanner._cache;
    }

    const bannerRoots = document.querySelectorAll(
      '[class*="banner"], [class*="Banner"], [class*="alert"], [class*="notice"], [class*="filter"], [data-aid*="filter"], [data-aid*="banner"]'
    );

    for (const el of bannerRoots) {
      const text = (el.textContent || '').trim();
      if (!text || text.length > 160) continue;

      const match = text.match(/filtered to store:\s*(.+)$/i);
      if (!match) continue;

      const name = match[1].replace(/\.\s*$/, '').trim();
      const slug = slugifySellerName(name);
      if (!slug) continue;

      const result = { slug, key: slug, name };
      getSellerFromFilterBanner._cacheKey = cacheKey;
      getSellerFromFilterBanner._cache = result;
      return result;
    }

    const sellerLink = document.querySelector(
      '[class*="filter"] a[href*="/sellers/"], [class*="banner"] a[href*="/sellers/"], [data-aid*="filter"] a[href*="/sellers/"]'
    );
    if (sellerLink) {
      const parsed = parseSellerHref(sellerLink.getAttribute('href') || '');
      if (parsed) {
        const result = {
          ...parsed,
          name: (sellerLink.textContent || '').trim() || titleCaseFromSlug(parsed.slug)
        };
        getSellerFromFilterBanner._cacheKey = cacheKey;
        getSellerFromFilterBanner._cache = result;
        return result;
      }
    }

    getSellerFromFilterBanner._cacheKey = cacheKey;
    getSellerFromFilterBanner._cache = null;
    return null;
  }

  function getSellerFromDomLinks() {
    const link = document.querySelector('a[href*="/sellers/"]');
    if (!link) return null;
    const parsed = parseSellerHref(link.getAttribute('href') || '');
    if (!parsed) return null;
    return {
      ...parsed,
      name: (link.textContent || '').trim() || titleCaseFromSlug(parsed.slug)
    };
  }

  function getSellerFromPage(loc) {
    loc = loc || location;
    return (
      getSellerFromLocation(loc) ||
      getSellerFromSearchParams(loc) ||
      getSellerFromFilterBanner() ||
      getSellerFromDomLinks()
    );
  }

  function titleCaseFromSlug(slug) {
    return slug
      .split('-')
      .filter(Boolean)
      .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
      .join(' ');
  }

  async function loadSettings() {
    try {
      const data = await storageGet(SETTINGS_KEY);
      return { ...DEFAULT_SETTINGS, ...(data[SETTINGS_KEY] || {}) };
    } catch (err) {
      if (!isContextInvalidatedError(err)) {
        console.warn('[ManaMatch] Could not load cart settings:', err);
      }
      return { ...DEFAULT_SETTINGS };
    }
  }

  async function saveSettings(settings) {
    await storageSet({ [SETTINGS_KEY]: settings });
  }

  async function loadTotals() {
    try {
      const data = await storageGet(STORAGE_KEY);
      return data[STORAGE_KEY] || {};
    } catch (err) {
      if (!isContextInvalidatedError(err)) {
        console.warn('[ManaMatch] Could not load cart totals:', err);
      }
      return {};
    }
  }

  async function saveTotals(totals) {
    await storageSet({ [STORAGE_KEY]: totals });
  }

  function isCartPage() {
    return /\/cart/i.test(location.pathname);
  }

  function isCartPageEmpty() {
    const text = (document.body?.innerText || '').toLowerCase();
    if (!text) return true;
    if (text.includes('your cart is empty')) return true;
    if (text.includes('cart is empty') && !text.includes('subtotal')) return true;
    return false;
  }

  function findSellerContainer(anchor) {
    let node = anchor;
    for (let depth = 0; depth < 10 && node; depth++) {
      if (
        node.matches?.(
          '[class*="cart-group"], [class*="CartGroup"], [class*="seller-group"], [class*="SellerGroup"], [class*="seller"], [class*="Seller"], section, article, li, [class*="order"]'
        )
      ) {
        return node;
      }
      node = node.parentElement;
    }
    return anchor.parentElement?.parentElement?.parentElement || anchor.parentElement;
  }

  function lineAtIndex(text, index) {
    const lineStart = text.lastIndexOf('\n', index) + 1;
    const lineEnd = text.indexOf('\n', index);
    return text.slice(lineStart, lineEnd === -1 ? undefined : lineEnd);
  }

  const SHIPPING_INCLUSIVE_LINE =
    /cart\s+total|order\s+total|grand\s+total|shipping|estimated\s+total|checkout\s+total/i;

  const ITEM_TOTAL_TEXT_PATTERNS = [
    /item(?:s)?\s+total\s*[:\s]*\$\s*([\d,]+(?:\.\d{1,2})?)/i,
    /item(?:s)?\s+subtotal\s*[:\s]*\$\s*([\d,]+(?:\.\d{1,2})?)/i,
    /merchandise\s+total\s*[:\s]*\$\s*([\d,]+(?:\.\d{1,2})?)/i,
    /seller\s+total\s*[:\s]*\$\s*([\d,]+(?:\.\d{1,2})?)/i
  ];

  // --- Cart page DOM scraping (prefer item totals; exclude shipping-inclusive lines) ---

  function extractItemTotalFromText(text) {
    if (!text) return null;

    for (const pattern of ITEM_TOTAL_TEXT_PATTERNS) {
      const match = text.match(pattern);
      if (!match) continue;

      const line = lineAtIndex(text, match.index);
      if (SHIPPING_INCLUSIVE_LINE.test(line) && !/item(?:s)?\s+total/i.test(line)) continue;

      const value = parseFloat(match[1].replace(/,/g, ''));
      if (Number.isFinite(value) && value > 0) return value;
    }

    const subMatch = text.match(/(?:^|\n)\s*subtotal\s*(?:\([^)]*\))?\s*[:\s]*\$\s*([\d,]+(?:\.\d{1,2})?)/im);
    if (subMatch) {
      const line = lineAtIndex(text, subMatch.index);
      if (!SHIPPING_INCLUSIVE_LINE.test(line)) {
        const value = parseFloat(subMatch[1].replace(/,/g, ''));
        if (Number.isFinite(value) && value > 0) return value;
      }
    }

    return null;
  }

  function parseMoneyNearLabel(el) {
    if (!el) return null;

    const fromSelf = extractItemTotalFromText(el.textContent || '');
    if (fromSelf !== null) return fromSelf;

    const parent = el.parentElement;
    if (parent) {
      const fromParent = extractItemTotalFromText(parent.innerText || '');
      if (fromParent !== null) return fromParent;
    }

    let sib = el.nextElementSibling;
    for (let i = 0; i < 4 && sib; i++) {
      const value = parseMoneyFromText(sib.textContent);
      if (value !== null) return value;
      sib = sib.nextElementSibling;
    }

    return null;
  }

  function entryTotalScore(entry) {
    if (entry?.totalKind === 'item') return 2;
    return 1;
  }

  function slugifySellerName(name) {
    return String(name || '')
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '');
  }

  function isOverlayNode(node) {
    if (!node) return false;
    const el = node.nodeType === 1 ? node : node.parentElement;
    return !!el?.closest?.(`#${CART_PANEL_ID}, #mtg-cart-buffer, #${CART_STYLE_ID}`);
  }

  function shouldIgnoreCartMutations(mutations) {
    if (!mutations?.length) return true;
    return mutations.every((mutation) => {
      if (isOverlayNode(mutation.target)) return true;
      const nodes = [...mutation.addedNodes, ...mutation.removedNodes];
      return nodes.length > 0 && nodes.every((node) => isOverlayNode(node));
    });
  }

  function serializeCartTotals(totals) {
    const normalized = {};
    Object.entries(totals || {})
      .sort(([a], [b]) => a.localeCompare(b))
      .forEach(([key, entry]) => {
        const productIds = [...(entry?.productIds || []).map(String)].sort();
        normalized[key] = {
          subtotal: entry?.subtotal ?? 0,
          itemCount: entry?.itemCount ?? 0,
          sellerName: entry?.sellerName || '',
          sellerSlug: entry?.sellerSlug || '',
          productIds: productIds
        };
      });
    return JSON.stringify(normalized);
  }

  const HOOK_SOURCE = 'mtg-cart-hook';
  let cartHookNonce = null;

  function readCartHookNonce() {
    if (cartHookNonce) return cartHookNonce;
    const buf = document.getElementById('mtg-cart-buffer');
    const fromDom = buf?.getAttribute?.('data-mtg-nonce');
    if (fromDom) {
      cartHookNonce = fromDom;
      return cartHookNonce;
    }
    return null;
  }

  function isTrustedCartHookEnvelope(envelope) {
    if (!envelope || envelope.source !== HOOK_SOURCE) return false;
    const nonce = envelope.nonce;
    if (!nonce || typeof nonce !== 'string') return false;
    const expected = readCartHookNonce();
    if (!expected) {
      cartHookNonce = nonce;
      return true;
    }
    return nonce === expected;
  }

  function extractCartHookPayload(envelopeOrPayload) {
    if (envelopeOrPayload && envelopeOrPayload.source === HOOK_SOURCE) {
      if (!isTrustedCartHookEnvelope(envelopeOrPayload)) return null;
      return envelopeOrPayload.payload;
    }
    return envelopeOrPayload;
  }

  function isValidCartApiPayload(payload) {
    return payload !== null && typeof payload === 'object';
  }

  function mergeCartEntries(existingEntry, incomingEntry) {
    const now = Date.now();
    if (!existingEntry) {
      return {
        subtotal: incomingEntry.subtotal,
        itemCount: incomingEntry.itemCount || 0,
        sellerName: incomingEntry.sellerName || '',
        sellerSlug: incomingEntry.sellerSlug || '',
        productIds: incomingEntry.productIds || [],
        updatedAt: now,
        source: incomingEntry.source || 'cart-page',
        totalKind: incomingEntry.totalKind || 'item',
        isSeller: !!incomingEntry.isSeller
      };
    }

    const incomingIds = incomingEntry.productIds || [];
    const productIds =
      incomingIds.length > 0
        ? mergeProductIds(existingEntry.productIds, incomingIds)
        : existingEntry.productIds || [];

    let source = 'cart-page';
    if (existingEntry.source === 'estimate' || existingEntry.source === 'mixed') {
      source = 'mixed';
    }

    return {
      subtotal: incomingEntry.subtotal,
      itemCount: incomingEntry.itemCount ?? existingEntry.itemCount ?? 0,
      sellerName: incomingEntry.sellerName || existingEntry.sellerName || '',
      sellerSlug: incomingEntry.sellerSlug || existingEntry.sellerSlug || '',
      productIds: productIds,
      updatedAt: now,
      source: source,
      totalKind: incomingEntry.totalKind || existingEntry.totalKind || 'item',
      isSeller:
        incomingEntry.isSeller !== undefined ? !!incomingEntry.isSeller : !!existingEntry.isSeller
    };
  }

  function isProductLink(href) {
    return /\/product(?:\/|\?|$)/i.test(String(href || ''));
  }

  function isSellerishLink(href) {
    const value = String(href || '');
    if (!value || isProductLink(value)) return false;
    return /\/sellers\//i.test(value) || /\/seller\//i.test(value) || /[?&]partner=/i.test(value);
  }

  function findSellerInfoInBlock(block) {
    if (!block) return null;

    const sellerLinks = block.querySelectorAll('a[href*="/sellers/"]');
    for (const sellerLink of sellerLinks) {
      const parsed = parseSellerHref(sellerLink.getAttribute('href') || '');
      if (!parsed) continue;
      return {
        name: (sellerLink.textContent || '').trim() || titleCaseFromSlug(parsed.slug),
        parsed,
        slug: parsed.slug,
        isSeller: true
      };
    }

    const links = block.querySelectorAll('a[href*="tcgplayer.com"], a[href^="/"]');
    for (const link of links) {
      const href = link.getAttribute('href') || '';
      if (!isSellerishLink(href)) continue;

      const parsed = parseSellerHref(href);
      const name = (link.textContent || '').trim();
      if (!name || name.length > 80 || /^(view|shop|seller|feedback)$/i.test(name)) continue;

      const slugMatch = href.match(/\/sellers\/([^/]+)/i);
      const partnerMatch = href.match(/[?&]partner=([^&#]+)/i);
      const slug =
        parsed?.slug ||
        (slugMatch ? slugMatch[1].toLowerCase() : '') ||
        (partnerMatch ? slugifySellerName(decodeURIComponent(partnerMatch[1])) : '');

      if (!slug) continue;

      return {
        name,
        parsed: parsed || null,
        slug,
        isSeller: true
      };
    }

    return null;
  }

  function findCartOrderSummary() {
    const candidates = document.querySelectorAll('aside, section, div');
    for (const el of candidates) {
      const text = el.innerText || '';
      if (text.length < 40 || text.length > 1800) continue;
      if (/cart\s+subtotal/i.test(text) && /item\s+total/i.test(text) && /\bitems?\s*:\s*\d+/i.test(text)) {
        return el;
      }
    }
    return document.querySelector('main') || null;
  }

  function findCartPanelAnchor() {
    const summary = findCartOrderSummary();
    if (summary) return summary;

    const main = document.querySelector('main');
    return main?.querySelector('h1')?.parentElement || main || document.body;
  }

  function resolveSellerEntry(totals, seller) {
    if (!seller) return { storageKey: null, entry: null };

    if (totals[seller.key]) {
      return { storageKey: seller.key, entry: totals[seller.key] };
    }

    for (const [key, entry] of Object.entries(totals || {})) {
      if (entry.sellerSlug && entry.sellerSlug === seller.slug) {
        return { storageKey: key, entry };
      }
      if (entry.sellerName && slugifySellerName(entry.sellerName) === seller.slug) {
        return { storageKey: key, entry };
      }
    }

    const keys = Object.keys(totals || {});
    if (keys.length === 1) {
      return { storageKey: keys[0], entry: totals[keys[0]] };
    }

    if (totals.__cart__) {
      return { storageKey: '__cart__', entry: totals.__cart__ };
    }

    return { storageKey: seller.key, entry: null };
  }

  function normalizeCartScrapeResults(results) {
    const summary = results.__summary__;
    if (summary) delete results.__summary__;

    const keys = Object.keys(results);
    if (summary && keys.length === 1) {
      const key = keys[0];
      results[key] = {
        ...results[key],
        subtotal: summary.subtotal || results[key].subtotal,
        itemCount: summary.itemCount || results[key].itemCount,
        totalKind: 'item'
      };
    } else if (summary && !keys.length) {
      results.__cart__ = {
        ...summary,
        sellerName: summary.sellerName || 'Your cart'
      };
    }

    return results;
  }

  function countLineItems(lineItems) {
    if (!Array.isArray(lineItems) || !lineItems.length) return 0;
    return lineItems.reduce((sum, item) => {
      const qty = Number(item.quantity ?? item.qty ?? item.count ?? 1);
      return sum + (Number.isFinite(qty) && qty > 0 ? qty : 0);
    }, 0);
  }

  function extractProductIdsFromLineItems(lineItems) {
    if (!Array.isArray(lineItems)) return [];
    const ids = [];
    lineItems.forEach((item) => {
      const id =
        item.productId ??
        item.productID ??
        item.tcgplayerProductId ??
        item.product?.productId ??
        item.product?.id;
      if (id != null && id !== '') ids.push(String(id));
    });
    return ids;
  }

  function extractProductIdsFromBlock(container) {
    if (!container) return [];
    const ids = new Set();
    container.querySelectorAll('a[href*="/product/"]').forEach((link) => {
      const match = (link.getAttribute('href') || '').match(/\/product\/(\d+)/i);
      if (match) ids.add(match[1]);
    });
    return [...ids];
  }

  function mergeProductIds(existing, next) {
    const set = new Set([...(existing || []).map(String), ...(next || []).map(String)]);
    return [...set];
  }

  function scrapeItemTotalFromContainer(container) {
    return extractItemTotalFromText(container?.innerText || '');
  }

  function countItemsInContainer(container) {
    if (!container) return 0;
    const text = container.innerText || '';

    const itemsLabel = text.match(/\bitems?\s*:\s*(\d+)\b/i);
    if (itemsLabel) {
      const count = parseInt(itemsLabel[1], 10);
      if (Number.isFinite(count) && count >= 0 && count <= 200) return count;
    }

    const qtyInputs = container.querySelectorAll(
      'input[type="number"], input[name*="qty" i], input[name*="quantity" i]'
    );
    if (qtyInputs.length) {
      let total = 0;
      qtyInputs.forEach((input) => {
        const qty = parseInt(input.value || '0', 10);
        if (Number.isFinite(qty) && qty > 0) total += qty;
      });
      if (total > 0 && total <= 200) return total;
    }

    for (const line of text.split('\n')) {
      const trimmed = line.trim();
      if (trimmed.length > 24) continue;
      const match = trimmed.match(/^(\d+)\s+items?$/i);
      if (match) {
        const count = parseInt(match[1], 10);
        if (Number.isFinite(count) && count <= 200) return count;
      }
    }

    return 0;
  }

  function makeCartEntry(subtotal, itemCount, sellerInfo, sourceLabel, productIds) {
    const key = sellerInfo?.parsed?.key || sellerInfo?.slug || '__cart__';
    return {
      key,
      entry: {
        subtotal: roundMoney(subtotal),
        itemCount: itemCount || 0,
        sellerName: sellerInfo?.name || '',
        sellerSlug: sellerInfo?.slug || sellerInfo?.parsed?.slug || '',
        productIds: productIds || [],
        source: sourceLabel || 'cart-page',
        totalKind: 'item',
        isSeller: !!sellerInfo?.isSeller
      }
    };
  }

  function scrapeFromSellerPackages(root) {
    const results = {};
    const labels = root.querySelectorAll('span, div, p, strong, td, th, dt, dd');

    labels.forEach((el) => {
      const label = (el.textContent || '').trim();
      if (!/^item(?:s)?\s+total$/i.test(label)) return;

      let block = el.parentElement;
      for (let depth = 0; depth < 14 && block; depth++) {
        const amount = parseMoneyNearLabel(el);
        if (amount === null) {
          block = block.parentElement;
          continue;
        }

        const blockText = block.innerText || '';
        const sellerInfo = findSellerInfoInBlock(block);
        const items = countItemsInContainer(block);
        const isOrderSummary =
          blockText.length <= 1200 && /cart\s+subtotal/i.test(blockText) && !sellerInfo;

        if (!sellerInfo && !isOrderSummary) {
          block = block.parentElement;
          continue;
        }

        if (sellerInfo) {
          const { key, entry } = makeCartEntry(amount, items, sellerInfo, 'cart-page', extractProductIdsFromBlock(block));
          if (!results[key]) results[key] = entry;
        } else if (!results.__summary__) {
          results.__summary__ = {
            subtotal: roundMoney(amount),
            itemCount: items,
            sellerName: '',
            source: 'cart-page',
            totalKind: 'item'
          };
        }
        return;
      }
    });

    return results;
  }

  function scrapeFromSellerLinks(root) {
    const results = {};
    const seenKeys = new Set();

    root.querySelectorAll('a[href*="/sellers/"]').forEach((link) => {
      const parsed = parseSellerHref(link.getAttribute('href') || '');
      if (!parsed || seenKeys.has(parsed.key)) return;

      const container = findSellerContainer(link);
      const subtotal = scrapeItemTotalFromContainer(container);
      if (subtotal === null) return;

      const sellerName = (link.textContent || '').trim() || titleCaseFromSlug(parsed.slug);
      seenKeys.add(parsed.key);
      results[parsed.key] = {
        subtotal: roundMoney(subtotal),
        itemCount: countItemsInContainer(container),
        sellerName,
        sellerSlug: parsed.slug,
        productIds: extractProductIdsFromBlock(container),
        source: 'cart-page',
        totalKind: 'item',
        isSeller: true
      };
    });

    return results;
  }

  function scrapeFromItemTotalLabels(root) {
    const results = {};
    const labels = root.querySelectorAll('span, div, p, strong, td, th, dt, dd');

    labels.forEach((el) => {
      const label = (el.textContent || '').trim();
      if (!/^item(?:s)?\s+total\b/i.test(label)) return;
      if (/cart\s+total|order\s+total/i.test(label)) return;

      const amount = parseMoneyNearLabel(el);
      if (amount === null) return;

      let container = el.parentElement;
      for (let depth = 0; depth < 12 && container; depth++) {
        const sellerInfo = findSellerInfoInBlock(container);
        if (sellerInfo) {
          const storageKey = sellerInfo.parsed?.key || sellerInfo.slug;
          if (!storageKey || results[storageKey]) return;

          results[storageKey] = {
            subtotal: roundMoney(amount),
            itemCount: countItemsInContainer(container),
            sellerName: sellerInfo.name,
            sellerSlug: sellerInfo.slug,
            productIds: extractProductIdsFromBlock(container),
            source: 'cart-page',
            totalKind: 'item',
            isSeller: true
          };
          return;
        }
        container = container.parentElement;
      }
    });

    return results;
  }

  function scrapeFromSubtotalLabels(root) {
    const results = {};
    const labels = root.querySelectorAll('span, div, p, strong, td, th, h2, h3, h4');

    labels.forEach((el) => {
      const label = (el.textContent || '').trim();
      if (
        !/^item(?:s)?\s+total\b/i.test(label) &&
        !/^subtotal\b/i.test(label) &&
        !/^item(?:s)?\s+subtotal\b/i.test(label)
      ) {
        return;
      }
      if (/cart\s+total|order\s+total/i.test(label)) return;

      let container = el.parentElement;
      for (let depth = 0; depth < 12 && container; depth++) {
        const sellerInfo = findSellerInfoInBlock(container);
        if (sellerInfo) {
          const storageKey = sellerInfo.parsed?.key || sellerInfo.slug;
          if (!storageKey || results[storageKey]) return;

          const subtotal =
            parseMoneyNearLabel(el) ||
            scrapeItemTotalFromContainer(container) ||
            extractItemTotalFromText(container.innerText);
          if (subtotal === null) return;

          results[storageKey] = {
            subtotal: roundMoney(subtotal),
            itemCount: countItemsInContainer(container),
            sellerName: sellerInfo.name,
            sellerSlug: sellerInfo.slug,
            productIds: extractProductIdsFromBlock(container),
            source: 'cart-page',
            totalKind: /^item(?:s)?\s+total\b/i.test(label) ? 'item' : 'unknown',
            isSeller: true
          };
          return;
        }
        container = container.parentElement;
      }
    });

    return results;
  }

  function scrapeFallbackItemTotal() {
    if (isCartPageEmpty()) return {};

    const summary = findCartOrderSummary();
    const scope = summary || document.querySelector('main');
    if (!scope) return {};

    const subtotal = scrapeItemTotalFromContainer(scope);
    if (subtotal === null) return {};

    const sellerInfo = findSellerInfoInBlock(scope) || findSellerInfoInBlock(document.querySelector('main'));
    const itemCount = countItemsInContainer(scope);
    const key = sellerInfo?.parsed?.key || sellerInfo?.slug || '__cart__';

    return {
      [key]: {
        subtotal: roundMoney(subtotal),
        itemCount,
        sellerName: sellerInfo?.name || 'Your cart',
        sellerSlug: sellerInfo?.slug || '',
        productIds: extractProductIdsFromBlock(scope) || extractProductIdsFromBlock(document.querySelector('main')),
        source: 'cart-page',
        totalKind: 'item',
        isSeller: !!sellerInfo?.isSeller
      }
    };
  }

  function mergeScrapeResults(target, source) {
    Object.entries(source || {}).forEach(([key, entry]) => {
      const existing = target[key];
      if (!existing) {
        target[key] = entry;
        return;
      }

      const mergedIds = mergeProductIds(existing.productIds, entry.productIds);
      const nextScore = entryTotalScore(entry);
      const existingScore = entryTotalScore(existing);
      if (nextScore > existingScore) {
        target[key] = { ...entry, productIds: mergedIds };
      } else if (nextScore === existingScore && entry.subtotal < existing.subtotal) {
        target[key] = { ...entry, productIds: mergedIds };
      } else {
        existing.productIds = mergedIds;
      }
    });
    return target;
  }

  function scrapeCartBySeller() {
    const root = document.querySelector('main') || document.body;
    let results = {};

    mergeScrapeResults(results, scrapeFromSellerPackages(root));
    mergeScrapeResults(results, scrapeFromItemTotalLabels(root));
    mergeScrapeResults(results, scrapeFromSellerLinks(root));
    mergeScrapeResults(results, scrapeFromSubtotalLabels(root));
    mergeScrapeResults(results, scrapeFallbackItemTotal());

    return normalizeCartScrapeResults(dropNonSellerEntries(results));
  }

  function dropNonSellerEntries(results) {
    const keys = Object.keys(results);
    const hasSeller = keys.some((key) => results[key]?.isSeller);
    if (!hasSeller) return results;

    keys.forEach((key) => {
      if (key === '__summary__') return;
      if (!results[key]?.isSeller) delete results[key];
    });

    return results;
  }

  // --- Parse cart API JSON from cart_hook_page.js ---

  function pickItemTotalFromApiObject(obj) {
    const itemFields = [
      obj.itemTotal,
      obj.itemsTotal,
      obj.itemSubtotal,
      obj.itemsSubtotal,
      obj.merchandiseTotal,
      obj.merchantSubtotal,
      obj.merchantItemTotal
    ];

    for (const value of itemFields) {
      if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
        return { amount: value, totalKind: 'item' };
      }
    }

    const lineItems = obj.lineItems || obj.items || obj.cartItems;
    if (Array.isArray(lineItems) && lineItems.length) {
      const amount = lineItems.reduce((sum, item) => {
        const price = item.price ?? item.unitPrice ?? item.itemPrice ?? item.amount ?? 0;
        const qty = item.quantity ?? item.qty ?? item.count ?? 1;
        return sum + Number(price) * Number(qty);
      }, 0);
      if (Number.isFinite(amount) && amount > 0) {
        return { amount, totalKind: 'item' };
      }
    }

    const hasShipping =
      obj.shipping !== undefined ||
      obj.shippingCost !== undefined ||
      obj.shippingTotal !== undefined ||
      obj.shippingAmount !== undefined;

    if (hasShipping) return null;

    if (
      typeof obj.cartTotal === 'number' ||
      typeof obj.orderTotal === 'number' ||
      typeof obj.grandTotal === 'number'
    ) {
      return null;
    }

    const generic = obj.subtotal ?? obj.total;
    if (typeof generic === 'number' && Number.isFinite(generic) && generic > 0) {
      return { amount: generic, totalKind: 'unknown' };
    }

    return null;
  }

  function extractSellerEntriesFromApi(data) {
    const results = {};

    function tryAdd(obj) {
      if (!obj || typeof obj !== 'object') return;

      const sellerId = obj.sellerId || obj.sellerKey || obj.merchantId || obj.vendorId || obj.sellerProfileId;
      const sellerName = obj.sellerName || obj.merchantName || obj.vendorName || obj.storeName;
      const sellerHref = obj.sellerUrl || obj.merchantUrl || obj.sellerProfileUrl || '';
      if (isProductLink(sellerHref)) return;

      const parsedHref = parseSellerHref(sellerHref);

      const picked = pickItemTotalFromApiObject(obj);
      if (!picked) return;

      const subtotal = picked.amount;
      const lineItems = obj.lineItems || obj.items || obj.cartItems;
      if (!sellerId && !parsedHref && !sellerName) return;

      const key = parsedHref?.key || slugifySellerName(sellerName) || String(sellerId || '').toLowerCase();
      if (!key) return;

      const lineItemCount = countLineItems(lineItems);
      const rawCount = lineItemCount || obj.itemCount || obj.itemsCount || 0;
      const itemCount = rawCount > 0 && rawCount <= 200 ? rawCount : lineItemCount || (lineItems?.length === 1 ? 1 : 0);

      const entry = {
        subtotal: roundMoney(subtotal),
        itemCount,
        sellerName: sellerName || (parsedHref ? titleCaseFromSlug(parsedHref.slug) : 'Seller'),
        sellerSlug: parsedHref?.slug || slugifySellerName(sellerName),
        productIds: extractProductIdsFromLineItems(lineItems),
        source: 'cart-page',
        totalKind: picked.totalKind,
        isSeller: !!(sellerId || parsedHref || sellerName)
      };

      const existing = results[key];
      if (
        !existing ||
        entryTotalScore(entry) > entryTotalScore(existing) ||
        (entryTotalScore(entry) === entryTotalScore(existing) && entry.subtotal < existing.subtotal)
      ) {
        results[key] = { ...entry, productIds: mergeProductIds(existing?.productIds, entry.productIds) };
      } else if (existing) {
        existing.productIds = mergeProductIds(existing.productIds, entry.productIds);
      }
    }

    function walk(node, depth) {
      if (!node || depth > 14) return;
      if (Array.isArray(node)) {
        node.forEach((item) => walk(item, depth + 1));
        return;
      }
      if (typeof node === 'object') {
        tryAdd(node);
        Object.values(node).forEach((value) => walk(value, depth + 1));
      }
    }

    walk(data, 0);
    return results;
  }

  async function applyCartTotals(totals, replace) {
    const existing = await loadTotals();
    const payload = replace ? {} : { ...existing };

    Object.entries(totals).forEach(([key, entry]) => {
      if (replace) {
        payload[key] = {
          subtotal: entry.subtotal,
          itemCount: entry.itemCount || 0,
          sellerName: entry.sellerName || '',
          sellerSlug: entry.sellerSlug || '',
          productIds: entry.productIds || [],
          updatedAt: Date.now(),
          source: 'cart-page',
          totalKind: entry.totalKind || 'item',
          isSeller: !!entry.isSeller
        };
      } else {
        payload[key] = mergeCartEntries(existing[key], entry);
      }
    });

    const nextJson = serializeCartTotals(payload);
    if (nextJson === serializeCartTotals(existing)) {
      return existing;
    }

    await saveTotals(payload);
    lastSavedTotalsJson = nextJson;
    return payload;
  }

  async function handleCartApiPayload(payload) {
    const extracted = dropNonSellerEntries(extractSellerEntriesFromApi(payload));
    if (!Object.keys(extracted).length) return null;

    const totals = await applyCartTotals(extracted, false);
    if (isCartPage()) {
      await renderCartPagePanel(totals);
    }
    return totals;
  }

  async function syncCartPage() {
    const scraped = scrapeCartBySeller();
    const isEmpty = isCartPageEmpty();

    if (!Object.keys(scraped).length) {
      if (isEmpty) {
        await saveTotals({});
        return {};
      }
      return loadTotals();
    }

    // Full DOM scrape replaces storage — it represents the entire cart page.
    return applyCartTotals(scraped, true);
  }

  async function addClickEstimate(seller, amount, sellerName, productId) {
    const sellerRef =
      typeof seller === 'string' ? { key: seller, slug: '' } : seller;
    const sellerKey = sellerRef?.key;
    if (!sellerKey || !Number.isFinite(amount) || amount <= 0) return;

    const totals = await loadTotals();
    const resolved = resolveSellerEntry(totals, sellerRef);
    const storageKey = resolved.storageKey || sellerKey;
    const existing = resolved.entry
      ? { ...resolved.entry }
      : {
          subtotal: 0,
          itemCount: 0,
          sellerName: sellerName || sellerRef.name || '',
          sellerSlug: sellerRef.slug || '',
          productIds: [],
          source: 'estimate',
          isSeller: true
        };

    existing.subtotal = roundMoney((existing.subtotal || 0) + amount);
    existing.itemCount = (existing.itemCount || 0) + 1;
    if (productId) {
      existing.productIds = mergeProductIds(existing.productIds, [String(productId)]);
    }
    if (sellerName) existing.sellerName = sellerName;
    else if (sellerRef.name && !existing.sellerName) existing.sellerName = sellerRef.name;
    if (sellerRef.slug) existing.sellerSlug = sellerRef.slug;
    existing.isSeller = true;
    existing.updatedAt = Date.now();
    if (existing.source === 'cart-page') {
      existing.source = 'mixed';
    } else if (!existing.source) {
      existing.source = 'estimate';
    }

    totals[storageKey] = existing;
    await saveTotals(totals);
    lastSavedTotalsJson = serializeCartTotals(totals);
    return existing;
  }

  async function isProductInSellerCart(seller, productId) {
    if (!seller || productId == null || productId === '') return false;

    const totals = await loadTotals();
    const resolved = resolveSellerEntry(totals, seller);
    const ids = resolved.entry?.productIds || [];
    return ids.some((id) => String(id) === String(productId));
  }

  function getProductIdFromLocation(loc) {
    const match = String(loc?.pathname || location.pathname).match(/\/product\/(\d+)/i);
    return match ? match[1] : null;
  }

  async function resetSeller(sellerKey) {
    const totals = await loadTotals();
    if (!totals[sellerKey]) return;
    delete totals[sellerKey];
    await saveTotals(totals);
  }

  async function resetAllSellers() {
    await saveTotals({});
  }

  // --- Free-shipping UI (grid summary, product page, cart sidebar) ---

  function formatMoney(amount) {
    return '$' + amount.toFixed(2);
  }

  function buildCartEstimateMarkup(entry, settings) {
    const min = settings.freeShippingMin || DEFAULT_SETTINGS.freeShippingMin;
    const subtotal = entry?.subtotal || 0;
    const itemCount = entry?.itemCount || 0;
    const pct = min > 0 ? Math.min(100, (subtotal / min) * 100) : 0;
    const remaining = Math.max(0, roundMoney(min - subtotal));
    const reached = subtotal >= min - 0.001;

    let statusText;
    if (reached) {
      statusText = formatMoney(subtotal) + ' — free shipping unlocked';
    } else {
      statusText =
        formatMoney(subtotal) + ' / ' + formatMoney(min) + ' · ' + formatMoney(remaining) + ' to go';
    }

    const sourceNote =
      entry?.source === 'cart-page'
        ? 'Synced item total from cart'
        : entry?.source === 'mixed'
          ? 'Cart item total + adds on seller pages'
          : 'Estimated from adds on seller pages';

    return (
      '<div class="mtg-cart-estimate">' +
      '<div class="mtg-cart-estimate__row">' +
      '<span class="mtg-cart-estimate__status">' +
      statusText +
      '</span>' +
      (itemCount > 0
        ? '<span class="mtg-cart-estimate__items">' +
          itemCount +
          (itemCount === 1 ? ' item' : ' items') +
          '</span>'
        : '') +
      '</div>' +
      '<div class="mtg-cart-estimate__track" aria-hidden="true">' +
      '<div class="mtg-cart-estimate__fill' +
      (reached ? ' mtg-cart-estimate__fill--done' : '') +
      '" style="width:' +
      pct.toFixed(1) +
      '%"></div>' +
      '</div>' +
      '<div class="mtg-cart-estimate__meta">' +
      '<span class="mtg-cart-estimate__source">' +
      sourceNote +
      '</span>' +
      '<button type="button" class="mtg-cart-estimate__reset" data-mtg-cart-reset>Reset</button>' +
      '</div>' +
      '</div>'
    );
  }

  function ensureCartStyles() {
    if (document.getElementById(CART_STYLE_ID)) return;

    const style = document.createElement('style');
    style.id = CART_STYLE_ID;
    style.textContent = `
      .${CART_SECTION_CLASS} {
        width: 100%;
      }
      .mtg-cart-estimate {
        display: flex;
        flex-direction: column;
        gap: 8px;
        width: 100%;
        max-width: 420px;
      }
      .mtg-cart-estimate__row {
        display: flex;
        align-items: baseline;
        justify-content: space-between;
        gap: 12px;
        flex-wrap: wrap;
      }
      .mtg-cart-estimate__status {
        font-size: 14px;
        font-weight: 700;
        color: #101828;
      }
      .mtg-cart-estimate__items {
        font-size: 12px;
        font-weight: 600;
        color: #667085;
      }
      .mtg-cart-estimate__track {
        width: 100%;
        height: 10px;
        border-radius: 999px;
        background: #e5e7eb;
        overflow: hidden;
      }
      .mtg-cart-estimate__fill {
        height: 100%;
        border-radius: 999px;
        background: linear-gradient(90deg, #fbbf24, #f59e0b);
        transition: width 0.25s ease;
      }
      .mtg-cart-estimate__fill--done {
        background: linear-gradient(90deg, #34d399, #10b981);
      }
      .mtg-cart-estimate__meta {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 10px;
        font-size: 12px;
        color: #667085;
      }
      .mtg-cart-estimate__reset {
        border: 1px solid #d1d5db;
        background: #fff;
        color: #374151;
        border-radius: 6px;
        padding: 4px 10px;
        font-size: 12px;
        font-weight: 600;
        cursor: pointer;
        font-family: inherit;
      }
      .mtg-cart-estimate__reset:hover {
        background: #f9fafb;
      }
      #${CART_PANEL_ID} {
        font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
        background: #f8fafc;
        border: 1px solid #dbe2ea;
        border-radius: 10px;
        padding: 14px 16px;
        margin: 0 0 14px;
        color: #344054;
        box-sizing: border-box;
      }
      #${CART_PANEL_ID}.mtg-cart-panel--sidebar {
        width: 100%;
        max-width: none;
        margin: 0 0 16px;
        box-shadow: none;
      }
      #${CART_PANEL_ID} .mtg-cart-panel__title {
        font-size: 15px;
        font-weight: 700;
        color: #101828;
        margin: 0 0 4px;
      }
      #${CART_PANEL_ID} .mtg-cart-panel__note {
        font-size: 13px;
        color: #667085;
        margin: 0 0 14px;
      }
      #${CART_PANEL_ID} .mtg-cart-panel__seller {
        padding: 12px 0;
        border-top: 1px solid #eef2f6;
      }
      #${CART_PANEL_ID} .mtg-cart-panel__seller:first-of-type {
        border-top: none;
        padding-top: 0;
      }
      #${CART_PANEL_ID} .mtg-cart-panel__seller-name {
        font-size: 14px;
        font-weight: 700;
        color: #101828;
        margin-bottom: 8px;
      }
      #${CART_PANEL_ID} .mtg-cart-panel__empty {
        font-size: 13px;
        color: #667085;
      }
      #${CART_PANEL_ID} .mtg-cart-panel__actions {
        display: flex;
        justify-content: flex-end;
        margin-top: 12px;
      }
    `;
    document.head.appendChild(style);
  }

  async function renderCartSection(summaryRoot, seller) {
    if (!summaryRoot || !seller) return;

    const sellerRef =
      typeof seller === 'string' ? { key: seller, slug: '' } : seller;

    ensureCartStyles();
    const [settings, totals] = await Promise.all([loadSettings(), loadTotals()]);
    const resolved = resolveSellerEntry(totals, sellerRef);
    const storageKey = resolved.storageKey || sellerRef.key;
    const entry = resolved.entry || { subtotal: 0, itemCount: 0, source: 'estimate' };

    let section = summaryRoot.querySelector('.' + CART_SECTION_CLASS);
    if (!section) {
      section = document.createElement('div');
      section.className = 'mtg-summary-section ' + CART_SECTION_CLASS;
      const subtitle = document.createElement('span');
      subtitle.className = 'mtg-summary-subtitle';
      subtitle.textContent = 'Free shipping';
      const hostEl = document.createElement('div');
      hostEl.className = 'mtg-cart-estimate-host';
      section.appendChild(subtitle);
      section.appendChild(hostEl);
      summaryRoot.appendChild(section);
    }

    let host = section.querySelector('.mtg-cart-estimate-host');
    if (!host) {
      host = document.createElement('div');
      host.className = 'mtg-cart-estimate-host';
      section.appendChild(host);
    }
    if (!host) return;

    host.innerHTML = buildCartEstimateMarkup(entry, settings);

    const resetBtn = host.querySelector('[data-mtg-cart-reset]');
    if (resetBtn) {
      resetBtn.onclick = async () => {
        await resetSeller(storageKey);
        await renderCartSection(summaryRoot, sellerRef);
      };
    }
  }

  async function renderCartPagePanel(totals) {
    if (!isCartPage()) return;

    ensureCartStyles();
    const settings = await loadSettings();
    const data = totals || (await loadTotals());
    const hasSellerEntry = Object.values(data).some((entry) => entry?.isSeller);
    const entries = Object.entries(data).filter(([key, entry]) => {
      if (entry?.isSeller) return true;
      if (!hasSellerEntry && (key === '__cart__' || entry?.sellerName)) return true;
      return false;
    });
    const renderKey =
      serializeCartTotals(data) + '|' + String(settings.freeShippingMin || DEFAULT_SETTINGS.freeShippingMin);
    const panel = document.getElementById(CART_PANEL_ID);
    if (panel?.dataset?.mtgRenderKey === renderKey) {
      return;
    }

    let panelEl = panel;
    const anchor = findCartPanelAnchor();
    const inSidebar = anchor && anchor !== document.body && findCartOrderSummary() === anchor;

    cartSyncPaused = true;
    try {
      if (!panelEl) {
        panelEl = document.createElement('div');
        panelEl.id = CART_PANEL_ID;
        if (inSidebar) {
          panelEl.className = 'mtg-cart-panel--sidebar';
          anchor.insertAdjacentElement('afterbegin', panelEl);
        } else if (anchor) {
          anchor.insertAdjacentElement('afterbegin', panelEl);
        } else {
          document.body.insertAdjacentElement('afterbegin', panelEl);
        }
      } else if (inSidebar && !panelEl.classList.contains('mtg-cart-panel--sidebar')) {
        panelEl.classList.add('mtg-cart-panel--sidebar');
        if (anchor && panelEl.parentElement !== anchor) {
          anchor.insertAdjacentElement('afterbegin', panelEl);
        }
      }

      let bodyHtml = '';
      if (!entries.length) {
        bodyHtml =
          '<p class="mtg-cart-panel__empty">No seller totals synced yet. If your cart has items, wait a moment or refresh — totals appear after TCGplayer loads cart data.</p>';
      } else {
        bodyHtml = entries
          .map(([sellerKey, entry]) => {
            return (
              '<div class="mtg-cart-panel__seller" data-seller-key="' +
              sellerKey +
              '">' +
              '<div class="mtg-cart-panel__seller-name">' +
              (entry.sellerName || (sellerKey === '__cart__' ? 'Your cart' : 'Seller')) +
              '</div>' +
              buildCartEstimateMarkup(entry, settings) +
              '</div>'
            );
          })
          .join('');
      }

      panelEl.innerHTML =
        '<div class="mtg-cart-panel__title">Free shipping</div>' +
        '<p class="mtg-cart-panel__note">Item total toward ' +
        formatMoney(settings.freeShippingMin || DEFAULT_SETTINGS.freeShippingMin) +
        ' minimum</p>' +
        bodyHtml +
        '<div class="mtg-cart-panel__actions">' +
        '<button type="button" class="mtg-cart-estimate__reset" data-mtg-cart-reset-all>Reset all</button>' +
        '</div>';

      panelEl.dataset.mtgRenderKey = renderKey;

      panelEl.querySelectorAll('[data-mtg-cart-reset]').forEach((btn) => {
        if (btn.dataset.mtgCartWired) return;
        btn.dataset.mtgCartWired = '1';
        btn.addEventListener('click', async () => {
          const sellerKey = btn.closest('[data-seller-key]')?.getAttribute('data-seller-key');
          if (sellerKey) {
            await resetSeller(sellerKey);
            lastSavedTotalsJson = '';
            await renderCartPagePanel();
          }
        });
      });

      const resetAllBtn = panelEl.querySelector('[data-mtg-cart-reset-all]');
      if (resetAllBtn && !resetAllBtn.dataset.mtgCartWired) {
        resetAllBtn.dataset.mtgCartWired = '1';
        resetAllBtn.addEventListener('click', async () => {
          await resetAllSellers();
          lastSavedTotalsJson = '';
          await renderCartPagePanel({});
        });
      }
    } finally {
      requestAnimationFrame(() => {
        cartSyncPaused = false;
      });
    }
  }

  // --- Add-to-cart click estimates on seller pages ---

  function isAddToCartControl(el) {
    if (!el || el.nodeType !== 1) return false;

    const text = (
      (el.textContent || '') +
      ' ' +
      (el.getAttribute('aria-label') || '') +
      ' ' +
      (el.getAttribute('title') || '') +
      ' ' +
      (el.getAttribute('data-testid') || '')
    ).toLowerCase();

    if (/\badd\b/.test(text) && /\bcart\b/.test(text)) return true;

    const cls = String(el.className || '');
    if (/addtocart|add-to-cart|add_to_cart/i.test(cls)) return true;

    return false;
  }

  function findTileFromControl(control) {
    if (!control) return null;
    const marked = control.closest('[data-mtg-tile]');
    if (marked) return marked;

    const productRoot = document.querySelector(
      '[class*="product-details"], [class*="productDetails"], [class*="listing-details"], main'
    );
    if (productRoot && productRoot.contains(control)) {
      return productRoot;
    }

    const scope =
      control.closest('li, article, [class*="product"], [class*="search"], [class*="grid"], [class*="card"], tr') ||
      control.parentElement;
    if (!scope) return null;

    const productLink = scope.querySelector('a[href*="/product/"]');
    if (productLink) {
      let best = scope;
      let el = productLink.parentElement;
      while (el && el !== document.body) {
        const links = el.querySelectorAll('a[href*="/product/"]');
        const rect = el.getBoundingClientRect();
        if (links.length === 1 && rect.width >= 100 && rect.height >= 50) {
          best = el;
        }
        el = el.parentElement;
      }
      return best;
    }

    return scope;
  }

  function readQuantityNearControl(control) {
    const scope = findTileFromControl(control);
    if (!scope) return 1;

    const input = scope.querySelector('input[type="number"], input[name*="qty"], input[name*="quantity"]');
    if (!input) return 1;

    const qty = parseInt(input.value || '1', 10);
    return Number.isFinite(qty) && qty > 0 ? qty : 1;
  }

  function readPriceFromTile(tile) {
    if (!tile) return null;

    const fromAttr = parseFloat(tile.getAttribute('data-mtg-lowest-price') || '');
    if (Number.isFinite(fromAttr) && fromAttr > 0) return fromAttr;

    const text = tile.innerText || '';
    const conditionPrice = text.match(
      /(?:near mint|lightly played|moderately played|heavily played|damaged)[^\n$]*\$\s*([\d,]+(?:\.\d{1,2})?)/i
    );
    if (conditionPrice) {
      return parseFloat(conditionPrice[1].replace(/,/g, ''));
    }

    const prices = [];
    text.split('\n').forEach((line) => {
      if (/market price/i.test(line)) return;
      const price = parseMoneyFromText(line);
      if (price !== null && price > 0) prices.push(price);
    });

    return prices.length ? Math.min(...prices) : null;
  }

  let addToCartListenerAttached = false;

  function wireAddToCartTracking(getTileFromControl, getPriceFromControl) {
    if (addToCartListenerAttached) return;
    addToCartListenerAttached = true;

    document.addEventListener(
      'click',
      async (event) => {
        try {
        const control = event.target.closest('button, a, [role="button"]');
        if (!control || !isAddToCartControl(control)) return;

        const seller = getSellerFromPage();
        if (!seller) return;

        const tile = getTileFromControl
          ? getTileFromControl(control)
          : findTileFromControl(control);
        let unitPrice = getPriceFromControl ? getPriceFromControl(control, tile) : null;
        if (unitPrice === null) unitPrice = readPriceFromTile(tile);
        if (unitPrice === null) return;

        const qty = readQuantityNearControl(control);
        const sellerName =
          seller.name ||
          (document.querySelector('h1')?.textContent || '').trim() ||
          titleCaseFromSlug(seller.slug);

        const productId = getProductIdFromLocation();
        await addClickEstimate(seller, roundMoney(unitPrice * qty), sellerName, productId);

        if (typeof globalThis.mtgRefreshProductBadgeCartStatus === 'function') {
          globalThis.mtgRefreshProductBadgeCartStatus();
        }

        const summary = document.getElementById('mtg-collection-summary');
        if (summary) {
          await renderCartSection(summary, seller);
        }
      } catch (err) {
        if (!isContextInvalidatedError(err)) {
          console.warn('[ManaMatch] Add-to-cart estimate failed:', err);
        }
      }
      },
      true
    );
  }

  async function runCartPageSync() {
    if (cartSyncDisabled || !isExtensionContextValid()) return;
    if (cartSyncInFlight) return cartSyncInFlight;

    cartSyncInFlight = (async () => {
      let totals = {};
      try {
        totals = await syncCartPage();
        await renderCartPagePanel(totals);
      } catch (err) {
        if (!isContextInvalidatedError(err)) {
          console.warn('[ManaMatch] Cart sync failed:', err);
        }
        return;
      }

      const hasData = Object.keys(totals).length > 0;
      const isEmpty = isCartPageEmpty();

      if (!hasData && !isEmpty && cartSyncAttempts < MAX_CART_SYNC_ATTEMPTS) {
        cartSyncAttempts++;
        setTimeout(runCartPageSync, 1000);
      } else if (hasData) {
        cartSyncAttempts = MAX_CART_SYNC_ATTEMPTS;
      }
    })();

    try {
      await cartSyncInFlight;
    } finally {
      cartSyncInFlight = null;
    }
  }

  // --- Cart page: sync loop, API listeners, MutationObserver ---

  function scheduleCartPageSync() {
    if (cartSyncDisabled || !isExtensionContextValid() || cartSyncPaused) return;

    if (cartSyncTimer) clearTimeout(cartSyncTimer);
    cartSyncTimer = setTimeout(() => {
      cartSyncTimer = null;
      runCartPageSync();
    }, 1500);
  }

  function readBufferedCartPayload() {
    const buf = document.getElementById('mtg-cart-buffer');
    if (!buf?.textContent) return null;
    const nonce = buf.getAttribute('data-mtg-nonce');
    if (!nonce) return null;
    if (cartHookNonce && nonce !== cartHookNonce) return null;
    if (!cartHookNonce) cartHookNonce = nonce;
    try {
      const payload = JSON.parse(buf.textContent);
      return isValidCartApiPayload(payload) ? payload : null;
    } catch (err) {
      return null;
    }
  }

  function wireCartApiListeners() {
    if (wireCartApiListeners._wired) return;
    wireCartApiListeners._wired = true;

    const onEnvelope = (envelope) => {
      const payload = extractCartHookPayload(envelope);
      if (!isValidCartApiPayload(payload)) return;
      handleCartApiPayload(payload).catch((err) => {
        if (!isContextInvalidatedError(err)) {
          console.warn('[ManaMatch] Cart API parse failed:', err);
        }
      });
    };

    window.addEventListener('message', (event) => {
      if (event.source !== window) return;
      if (event.origin && event.origin !== location.origin) return;
      if (event.data?.source !== HOOK_SOURCE) return;
      if (!isTrustedCartHookEnvelope(event.data)) return;
      onEnvelope(event.data);
    });

    document.documentElement.addEventListener('mtg-cart-hook', (event) => {
      onEnvelope(event.detail);
    });

    const buffered = readBufferedCartPayload();
    if (buffered) onEnvelope({ source: HOOK_SOURCE, nonce: cartHookNonce, payload: buffered });
  }

  function initCartPageSync() {
    if (!isCartPage()) return;
    if (!isExtensionContextValid()) return;

    wireCartApiListeners();

    if (chrome.storage && chrome.storage.onChanged) {
      chrome.storage.onChanged.addListener((changes, area) => {
        if (area !== 'local' || !changes.sellerCartTotals || !isCartPage()) return;
        const nextJson = serializeCartTotals(changes.sellerCartTotals.newValue || {});
        if (nextJson === lastSavedTotalsJson) return;
        renderCartPagePanel(changes.sellerCartTotals.newValue || {});
      });
    }

    cartSyncAttempts = 0;

    const startSync = () => {
      scheduleCartPageSync();
    };

    if (document.body) {
      startSync();
    } else {
      document.addEventListener('DOMContentLoaded', startSync, { once: true });
    }

    if (cartPageObserver) return;
    cartPageObserver = new MutationObserver((mutations) => {
      if (cartSyncPaused || shouldIgnoreCartMutations(mutations)) return;
      scheduleCartPageSync();
    });

    const startObserver = () => {
      const root = document.querySelector('main') || document.body;
      if (root) {
        cartPageObserver.observe(root, { childList: true, subtree: true });
      }
    };

    if (document.body) {
      startObserver();
    } else {
      document.addEventListener('DOMContentLoaded', startObserver, { once: true });
    }
  }

  globalThis.CartEstimator = {
    STORAGE_KEY,
    SETTINGS_KEY,
    getSellerFromLocation,
    getSellerFromPage,
    loadSettings,
    saveSettings,
    loadTotals,
    syncCartPage,
    addClickEstimate,
    resetSeller,
    resetAllSellers,
    resolveSellerEntry,
    isProductInSellerCart,
    getProductIdFromLocation,
    renderCartSection,
    renderCartPagePanel,
    wireAddToCartTracking,
    initCartPageSync,
    parseMoneyFromText
  };

  initCartPageSync();
})();
