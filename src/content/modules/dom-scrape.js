// --- dom-scrape.js ---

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

