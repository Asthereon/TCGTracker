// --- grid-main.js ---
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
