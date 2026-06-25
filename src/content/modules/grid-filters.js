// --- grid-filters.js ---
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
