// --- grid-layout.js ---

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
