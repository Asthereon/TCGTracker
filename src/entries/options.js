/**
 * Extension options page logic — ManaBox CSV import, presets, cart settings.
 *
 * Writes myCollection, collectionMeta, priceDealPreset, cartEstimatorSettings,
 * and manages pending order / cart estimate clears. UI in options.html.
 */
(function () {
  'use strict';

  const fileInput = document.getElementById('csv-file');
  const importBtn = document.getElementById('import-btn');
  const clearBtn = document.getElementById('clear-btn');
  const clearOrdersBtn = document.getElementById('clear-orders-btn');
  const statusEl = document.getElementById('status');
  const ordersStatusEl = document.getElementById('orders-status');
  const metaEl = document.getElementById('meta');
  const ordersMetaEl = document.getElementById('orders-meta');
  const presetStatusEl = document.getElementById('preset-status');
  const presetInputs = document.querySelectorAll('input[name="deal-preset"]');
  const shippingMinInput = document.getElementById('shipping-min');
  const saveShippingMinBtn = document.getElementById('save-shipping-min-btn');
  const resetCartEstimatesBtn = document.getElementById('reset-cart-estimates-btn');
  const cartEstimatorStatusEl = document.getElementById('cart-estimator-status');
  const cartEstimatorMetaEl = document.getElementById('cart-estimator-meta');
  const extensionSettingsStatusEl = document.getElementById('extension-settings-status');
  const saveExtensionSettingsBtn = document.getElementById('save-extension-settings-btn');
  const resetExtensionSettingsBtn = document.getElementById('reset-extension-settings-btn');

  let selectedFile = null;

  fileInput.addEventListener('change', () => {
    selectedFile = fileInput.files[0] || null;
    importBtn.disabled = !selectedFile;
  });

  importBtn.addEventListener('click', () => {
    if (selectedFile) {
      importCsvFile(selectedFile);
    }
  });

  clearBtn.addEventListener('click', clearCollection);
  clearOrdersBtn.addEventListener('click', clearPendingOrders);

  presetInputs.forEach((input) => {
    input.addEventListener('change', () => {
      if (input.checked) {
        saveDealPreset(input.value);
      }
    });
  });

  loadExistingMeta();
  loadPendingOrdersMeta();
  loadDealPreset();
  loadCartEstimatorSettings();
  loadExtensionSettingsUi();

  saveShippingMinBtn.addEventListener('click', saveShippingMinimum);
  resetCartEstimatesBtn.addEventListener('click', resetAllCartEstimates);
  saveExtensionSettingsBtn.addEventListener('click', saveExtensionSettingsFromForm);
  resetExtensionSettingsBtn.addEventListener('click', resetExtensionSettingsFromForm);

  function showExtensionSettingsStatus(message) {
    extensionSettingsStatusEl.textContent = message;
    extensionSettingsStatusEl.style.display = 'block';
  }

  function populateExtensionSettingsForm(settings) {
    document.querySelectorAll('[data-feature]').forEach((input) => {
      const key = input.getAttribute('data-feature');
      input.checked = settings.features[key] !== false;
    });
    document.querySelectorAll('[data-display]').forEach((input) => {
      const key = input.getAttribute('data-display');
      input.checked = settings.display[key] !== false;
    });
    document.querySelectorAll('[data-default-filter]').forEach((input) => {
      const key = input.getAttribute('data-default-filter');
      input.checked = !!settings.defaultFilters[key];
    });

    const colorMap = {
      'owned-bg': settings.colors.owned.bg,
      'owned-border': settings.colors.owned.border,
      'owned-accent': settings.colors.owned.accent,
      'missing-bg': settings.colors.missing.bg,
      'missing-border': settings.colors.missing.border,
      'missing-accent': settings.colors.missing.accent,
      'ordered-bg': settings.colors.ordered.bg,
      'ordered-border': settings.colors.ordered.border,
      'ordered-accent': settings.colors.ordered.accent
    };
    document.querySelectorAll('[data-color]').forEach((input) => {
      const key = input.getAttribute('data-color');
      if (colorMap[key]) input.value = colorMap[key];
    });

    document.getElementById('budget-mythic').value = settings.budgetCeilings.mythic;
    document.getElementById('budget-rare').value = settings.budgetCeilings.rare;
    document.getElementById('budget-uncommon').value = settings.budgetCeilings.uncommon;
    document.getElementById('budget-common').value = settings.budgetCeilings.common;
    document.getElementById('budget-token').value = settings.budgetCeilings.token;
    document.getElementById('budget-land').value = settings.budgetCeilings.land;
  }

  function collectExtensionSettingsFromForm() {
    const features = {};
    document.querySelectorAll('[data-feature]').forEach((input) => {
      features[input.getAttribute('data-feature')] = input.checked;
    });

    const display = {};
    document.querySelectorAll('[data-display]').forEach((input) => {
      display[input.getAttribute('data-display')] = input.checked;
    });

    const defaultFilters = { priceTier: { over: true, fair: true, ok: true, good: true, steal: true } };
    document.querySelectorAll('[data-default-filter]').forEach((input) => {
      defaultFilters[input.getAttribute('data-default-filter')] = input.checked;
    });

    const colors = {
      owned: {
        bg: document.querySelector('[data-color="owned-bg"]').value,
        border: document.querySelector('[data-color="owned-border"]').value,
        accent: document.querySelector('[data-color="owned-accent"]').value
      },
      missing: {
        bg: document.querySelector('[data-color="missing-bg"]').value,
        border: document.querySelector('[data-color="missing-border"]').value,
        accent: document.querySelector('[data-color="missing-accent"]').value
      },
      ordered: {
        bg: document.querySelector('[data-color="ordered-bg"]').value,
        border: document.querySelector('[data-color="ordered-border"]').value,
        accent: document.querySelector('[data-color="ordered-accent"]').value
      },
      incart: ExtensionSettings.DEFAULTS.colors.incart
    };

    const budgetCeilings = {
      mythic: parseFloat(document.getElementById('budget-mythic').value),
      rare: parseFloat(document.getElementById('budget-rare').value),
      uncommon: parseFloat(document.getElementById('budget-uncommon').value),
      common: parseFloat(document.getElementById('budget-common').value),
      token: parseFloat(document.getElementById('budget-token').value),
      land: parseFloat(document.getElementById('budget-land').value)
    };

    Object.keys(budgetCeilings).forEach((key) => {
      if (!Number.isFinite(budgetCeilings[key]) || budgetCeilings[key] < 0) {
        throw new Error('Budget ceiling values must be zero or positive numbers.');
      }
    });

    return { features, display, defaultFilters, colors, budgetCeilings };
  }

  async function loadExtensionSettingsUi() {
    try {
      const settings = await ExtensionSettings.loadExtensionSettings();
      globalThis.__mtgExtensionSettings = settings;
      populateExtensionSettingsForm(settings);
    } catch (err) {
      console.warn('[ManaMatch] Could not load extension settings:', err);
    }
  }

  async function saveExtensionSettingsFromForm() {
    try {
      const partial = collectExtensionSettingsFromForm();
      const saved = await ExtensionSettings.saveExtensionSettings(partial);
      globalThis.__mtgExtensionSettings = saved;
      showExtensionSettingsStatus('Preferences saved. Reload open TCGplayer tabs to apply.');
    } catch (err) {
      showExtensionSettingsStatus(err.message || 'Could not save preferences.');
    }
  }

  async function resetExtensionSettingsFromForm() {
    if (!confirm('Reset all display and behavior preferences to defaults?')) return;
    try {
      const defaults = await ExtensionSettings.resetExtensionSettings();
      globalThis.__mtgExtensionSettings = defaults;
      populateExtensionSettingsForm(defaults);
      showExtensionSettingsStatus('Preferences reset to defaults. Reload open TCGplayer tabs to apply.');
    } catch (err) {
      showExtensionSettingsStatus('Could not reset preferences.');
    }
  }

  function showStatus(message, type) {
    statusEl.textContent = message;
    statusEl.className = 'visible ' + type;
  }

  /** RFC-style CSV parser with quoted fields; returns array of row arrays. */
  function parseCsvRows(text) {
    const rows = [];
    let row = [];
    let field = '';
    let inQuotes = false;

    for (let i = 0; i < text.length; i++) {
      const char = text[i];
      const next = text[i + 1];

      if (inQuotes) {
        if (char === '"' && next === '"') {
          field += '"';
          i++;
        } else if (char === '"') {
          inQuotes = false;
        } else {
          field += char;
        }
        continue;
      }

      if (char === '"') {
        inQuotes = true;
      } else if (char === ',') {
        row.push(field);
        field = '';
      } else if (char === '\r') {
        continue;
      } else if (char === '\n') {
        row.push(field);
        if (row.some((cell) => cell.trim() !== '')) {
          rows.push(row);
        }
        row = [];
        field = '';
      } else {
        field += char;
      }
    }

    if (field.length > 0 || row.length > 0) {
      row.push(field);
      if (row.some((cell) => cell.trim() !== '')) {
        rows.push(row);
      }
    }

    return rows;
  }

  function findColumnIndex(headers, candidates) {
    const normalized = headers.map((h) => normalizeString(h));
    for (const candidate of candidates) {
      const idx = normalized.indexOf(normalizeString(candidate));
      if (idx !== -1) return idx;
    }
    return -1;
  }

  function parseQuantity(value) {
    if (value === undefined || value === null || String(value).trim() === '') {
      return 1;
    }
    const parsed = parseInt(String(value).trim(), 10);
    if (Number.isNaN(parsed) || parsed < 0) {
      return null;
    }
    return parsed;
  }

  function compileCollectionFromCsv(text) {
    const rows = parseCsvRows(text);
    if (rows.length < 2) {
      throw new Error('CSV file is empty or contains only a header row.');
    }

    const headers = rows[0];
    const nameIdx = findColumnIndex(headers, ['name', 'card name']);
    const setCodeIdx = findColumnIndex(headers, ['set code', 'setcode', 'edition']);
    const setNameIdx = findColumnIndex(headers, ['set name', 'setname', 'set']);
    const quantityIdx = findColumnIndex(headers, ['quantity', 'qty', 'count']);

    if (nameIdx === -1) {
      throw new Error('CSV is missing a "Name" column.');
    }
    if (setCodeIdx === -1 && setNameIdx === -1) {
      throw new Error('CSV is missing both "Set code" and "Set name" columns.');
    }

    const collectionMap = {};
    let skippedRows = 0;
    let processedRows = 0;
    let totalCopies = 0;

    for (let i = 1; i < rows.length; i++) {
      try {
        const row = rows[i];
        if (!row || row.every((cell) => !cell || !String(cell).trim())) {
          continue;
        }

        const rawName = row[nameIdx];
        if (!rawName || !String(rawName).trim()) {
          skippedRows++;
          continue;
        }

        let setCode = '';
        if (setCodeIdx !== -1 && row[setCodeIdx] && String(row[setCodeIdx]).trim()) {
          setCode = String(row[setCodeIdx]).trim().toLowerCase();
        } else if (setNameIdx !== -1 && row[setNameIdx] && String(row[setNameIdx]).trim()) {
          setCode = resolveSetCode(row[setNameIdx]);
        }

        if (!setCode) {
          skippedRows++;
          continue;
        }

        const quantity = quantityIdx !== -1 ? parseQuantity(row[quantityIdx]) : 1;
        if (quantity === null || quantity === 0) {
          if (quantity === 0) continue;
          skippedRows++;
          continue;
        }

        const key = buildCollectionKey(rawName, setCode);
        collectionMap[key] = (collectionMap[key] || 0) + quantity;
        processedRows++;
        totalCopies += quantity;
      } catch (rowErr) {
        skippedRows++;
        console.warn('[ManaMatch] Skipped CSV row', i + 1, rowErr);
      }
    }

    return {
      collectionMap,
      processedRows,
      skippedRows,
      uniqueKeys: Object.keys(collectionMap).length,
      totalCopies
    };
  }

  function importCsvFile(file) {
    importBtn.disabled = true;
    showStatus('Reading CSV file…', 'info');

    const reader = new FileReader();
    reader.onload = async (event) => {
      try {
        const text = event.target.result;
        const result = compileCollectionFromCsv(text);

        if (result.uniqueKeys === 0) {
          throw new Error('No valid card rows were found in the CSV.');
        }

        await chrome.storage.local.set({
          myCollection: result.collectionMap,
          collectionMeta: {
            importedAt: Date.now(),
            rowCount: result.processedRows,
            uniqueKeys: result.uniqueKeys,
            totalCopies: result.totalCopies,
            skippedRows: result.skippedRows
          }
        });

        updateMetaDisplay({
          importedAt: Date.now(),
          rowCount: result.processedRows,
          uniqueKeys: result.uniqueKeys,
          totalCopies: result.totalCopies
        });

        let message = `Imported ${result.uniqueKeys.toLocaleString()} unique card/set entries (${result.totalCopies.toLocaleString()} total copies).`;
        if (result.skippedRows > 0) {
          message += ` Skipped ${result.skippedRows} invalid row(s).`;
        }
        showStatus(message, 'success');
      } catch (err) {
        showStatus(err.message || 'Failed to import CSV.', 'error');
      } finally {
        importBtn.disabled = !selectedFile;
      }
    };

    reader.onerror = () => {
      showStatus('Could not read the selected file.', 'error');
      importBtn.disabled = !selectedFile;
    };

    reader.readAsText(file);
  }

  async function clearCollection() {
    if (!confirm('Clear your imported collection? Ownership badges will stop working until you re-import.')) {
      return;
    }

    await chrome.storage.local.remove(['myCollection', 'collectionMeta']);
    metaEl.hidden = true;
    showStatus('Collection cleared.', 'info');
  }

  function showOrdersStatus(message, type) {
    ordersStatusEl.textContent = message;
    ordersStatusEl.className = 'visible ' + type;
  }

  async function clearPendingOrders() {
    if (!confirm('Clear all scanned pending orders? Yellow "Ordered" badges will be removed until you scan again.')) {
      return;
    }

    await chrome.storage.local.remove(['pendingOrders', 'pendingOrdersMeta']);
    ordersMetaEl.hidden = true;
    showOrdersStatus('Pending orders cleared.', 'info');
  }

  async function loadPendingOrdersMeta() {
    try {
      const data = await chrome.storage.local.get('pendingOrdersMeta');
      if (data.pendingOrdersMeta) {
        updateOrdersMetaDisplay(data.pendingOrdersMeta);
        showOrdersStatus('Pending orders loaded from your last order history scan.', 'info');
      }
    } catch (err) {
      console.warn('[ManaMatch] Could not load pending orders meta:', err);
    }
  }

  function updateOrdersMetaDisplay(meta) {
    document.getElementById('orders-meta-keys').textContent = meta.uniqueKeys.toLocaleString();
    document.getElementById('orders-meta-copies').textContent = meta.totalCopies.toLocaleString();
    document.getElementById('orders-meta-pending').textContent = (meta.notInCollection || 0).toLocaleString();
    document.getElementById('orders-meta-date').textContent = new Date(meta.updatedAt).toLocaleString();
    ordersMetaEl.hidden = false;
  }

  async function loadExistingMeta() {
    try {
      const data = await chrome.storage.local.get('collectionMeta');
      if (data.collectionMeta) {
        updateMetaDisplay(data.collectionMeta);
        showStatus('Collection loaded from previous import.', 'info');
      }
    } catch (err) {
      console.warn('[ManaMatch] Could not load collection meta:', err);
    }
  }

  function updateMetaDisplay(meta) {
    document.getElementById('meta-keys').textContent = meta.uniqueKeys.toLocaleString();
    document.getElementById('meta-copies').textContent = meta.totalCopies.toLocaleString();
    document.getElementById('meta-rows').textContent = meta.rowCount.toLocaleString();
    document.getElementById('meta-date').textContent = new Date(meta.importedAt).toLocaleString();
    metaEl.hidden = false;
  }

  function showPresetStatus(message) {
    presetStatusEl.textContent = message;
    presetStatusEl.style.display = 'block';
  }

  async function loadDealPreset() {
    try {
      const settings = await ExtensionSettings.loadExtensionSettings();
      const preset = settings.dealPreset || 'balanced';
      presetInputs.forEach((input) => {
        input.checked = input.value === preset;
      });
    } catch (err) {
      console.warn('[ManaMatch] Could not load deal preset:', err);
    }
  }

  async function saveDealPreset(preset) {
    try {
      await ExtensionSettings.saveExtensionSettings({ dealPreset: preset });
      const label = (globalThis.DEAL_PRESET_LABELS && globalThis.DEAL_PRESET_LABELS[preset]) || preset;
      showPresetStatus('Saved: ' + label + '. Reload open TCGplayer tabs to apply immediately.');
    } catch (err) {
      showPresetStatus('Could not save deal preset.');
      console.warn('[ManaMatch] Could not save deal preset:', err);
    }
  }

  function showCartEstimatorStatus(message) {
    cartEstimatorStatusEl.textContent = message;
    cartEstimatorStatusEl.style.display = 'block';
  }

  async function loadCartEstimatorSettings() {
    try {
      const data = await chrome.storage.local.get(['cartEstimatorSettings', 'sellerCartTotals']);
      const settings = data.cartEstimatorSettings || { freeShippingMin: 5 };
      shippingMinInput.value = String(settings.freeShippingMin ?? 5);
      updateCartEstimatorMetaDisplay(data.sellerCartTotals || {});
    } catch (err) {
      console.warn('[ManaMatch] Could not load cart estimator settings:', err);
    }
  }

  function updateCartEstimatorMetaDisplay(totals) {
    const keys = Object.keys(totals);
    const combined = keys.reduce((sum, key) => sum + (totals[key]?.subtotal || 0), 0);
    document.getElementById('cart-estimator-sellers').textContent = keys.length.toLocaleString();
    document.getElementById('cart-estimator-total').textContent = '$' + combined.toFixed(2);
    cartEstimatorMetaEl.hidden = keys.length === 0;
  }

  async function saveShippingMinimum() {
    const value = parseFloat(shippingMinInput.value);
    if (!Number.isFinite(value) || value < 0) {
      showCartEstimatorStatus('Enter a valid shipping minimum of $0 or more.');
      return;
    }

    try {
      await chrome.storage.local.set({
        cartEstimatorSettings: { freeShippingMin: value }
      });
      showCartEstimatorStatus('Saved free shipping minimum: $' + value.toFixed(2) + '.');
    } catch (err) {
      showCartEstimatorStatus('Could not save shipping minimum.');
      console.warn('[ManaMatch] Could not save cart estimator settings:', err);
    }
  }

  async function resetAllCartEstimates() {
    if (!confirm('Reset all saved cart estimates for every seller?')) {
      return;
    }

    try {
      await chrome.storage.local.set({ sellerCartTotals: {} });
      updateCartEstimatorMetaDisplay({});
      showCartEstimatorStatus('All cart estimates cleared.');
    } catch (err) {
      showCartEstimatorStatus('Could not reset cart estimates.');
      console.warn('[ManaMatch] Could not reset cart estimates:', err);
    }
  }
})();
