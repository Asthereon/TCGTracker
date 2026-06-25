/**
 * Shared extension preferences (chrome.storage.local key: extensionSettings).
 *
 * Loaded before content.js and options.js. Merge partial saves with DEFAULTS
 * so new settings keys added in updates keep working for existing users.
 */
(function () {
  'use strict';

  const STORAGE_KEY = 'extensionSettings';
  const SETTINGS_VERSION = 2;

  const DEFAULT_BUDGET_CEILINGS =
    globalThis.ManaMatchShared?.DEFAULT_BUDGET_CEILINGS || {
      mythic: 0.25,
      rare: 0.25,
      uncommon: 0.1,
      common: 0.05,
      token: 0.1,
      land: 0.05
    };

  const DEFAULT_EXTENSION_SETTINGS = {
    settingsVersion: SETTINGS_VERSION,
    dealPreset: 'balanced',
    features: {
      collectionOverlay: true,
      priceBadges: true,
      cartEstimator: true,
      gridReorder: true,
      nextPagePanel: true,
      budgetStars: true,
      inCartBadge: true,
      orderHistoryScanner: true
    },
    display: {
      showPriceOnProductBadge: true,
      showGridSummary: true,
      fadeHiddenGridTiles: true
    },
    defaultFilters: {
      owned: true,
      ordered: true,
      missing: true,
      dealsOnly: false,
      stealsOnly: false,
      budgetOnly: false,
      priceTier: {
        over: true,
        fair: true,
        ok: true,
        good: true,
        steal: true
      }
    },
    colors: {
      owned: { bg: '#dcfce7', border: '#22c55e', accent: '#16a34a', badge: '#15803d' },
      missing: { bg: '#fee2e2', border: '#ef4444', accent: '#dc2626', badge: '#b91c1c' },
      ordered: { bg: '#fef9c3', border: '#eab308', accent: '#ca8a04', badge: '#ca8a04' },
      incart: { bg: '#f3f4f6', border: '#9ca3af', text: '#374151' }
    },
    budgetCeilings: { ...DEFAULT_BUDGET_CEILINGS }
  };

  function deepMerge(target, source) {
    if (!source || typeof source !== 'object') return target;
    Object.keys(source).forEach((key) => {
      const value = source[key];
      if (value && typeof value === 'object' && !Array.isArray(value)) {
        if (!target[key] || typeof target[key] !== 'object') {
          target[key] = {};
        }
        deepMerge(target[key], value);
      } else if (value !== undefined) {
        target[key] = value;
      }
    });
    return target;
  }

  function mergeSettings(saved) {
    const base = JSON.parse(JSON.stringify(DEFAULT_EXTENSION_SETTINGS));
    if (!saved || typeof saved !== 'object') return base;

    if (saved.features) Object.assign(base.features, saved.features);
    if (saved.display) Object.assign(base.display, saved.display);
    if (saved.defaultFilters) {
      deepMerge(base.defaultFilters, saved.defaultFilters);
    }
    if (saved.colors) {
      ['owned', 'missing', 'ordered', 'incart'].forEach((key) => {
        if (saved.colors[key]) Object.assign(base.colors[key], saved.colors[key]);
      });
    }
    if (saved.budgetCeilings) Object.assign(base.budgetCeilings, saved.budgetCeilings);
    if (saved.dealPreset) base.dealPreset = saved.dealPreset;
    if (saved.settingsVersion) base.settingsVersion = saved.settingsVersion;

    return base;
  }

  function patchSettings(current, partial) {
    const next = mergeSettings(current);
    if (!partial || typeof partial !== 'object') return next;

    if (partial.features) Object.assign(next.features, partial.features);
    if (partial.display) Object.assign(next.display, partial.display);
    if (partial.defaultFilters) {
      deepMerge(next.defaultFilters, partial.defaultFilters);
    }
    if (partial.colors) {
      ['owned', 'missing', 'ordered', 'incart'].forEach((key) => {
        if (partial.colors[key]) Object.assign(next.colors[key], partial.colors[key]);
      });
    }
    if (partial.budgetCeilings) Object.assign(next.budgetCeilings, partial.budgetCeilings);
    if (partial.dealPreset) next.dealPreset = partial.dealPreset;

    return next;
  }

  async function migrateLegacyStorage() {
    try {
      const data = await chrome.storage.local.get(['priceDealPreset', STORAGE_KEY]);
      const current = mergeSettings(data[STORAGE_KEY]);
      let changed = false;

      if (data.priceDealPreset && !data[STORAGE_KEY]?.dealPreset) {
        current.dealPreset = data.priceDealPreset;
        changed = true;
      }

      if ((current.settingsVersion || 0) < SETTINGS_VERSION) {
        current.settingsVersion = SETTINGS_VERSION;
        changed = true;
      }

      if (changed) {
        await chrome.storage.local.set({ [STORAGE_KEY]: current });
        if (data.priceDealPreset) {
          await chrome.storage.local.remove('priceDealPreset');
        }
      }

      return current;
    } catch (err) {
      console.warn('[ManaMatch] Settings migration failed:', err);
      return mergeSettings(null);
    }
  }

  async function saveExtensionSettings(partial) {
    const current = await loadExtensionSettings();
    const next = patchSettings(current, partial);
    await chrome.storage.local.set({ [STORAGE_KEY]: next });
    return next;
  }

  async function loadExtensionSettings() {
    try {
      await migrateLegacyStorage();
      const data = await chrome.storage.local.get(STORAGE_KEY);
      return mergeSettings(data[STORAGE_KEY]);
    } catch (err) {
      console.warn('[ManaMatch] Could not load extension settings:', err);
      return mergeSettings(null);
    }
  }

  async function resetExtensionSettings() {
    await chrome.storage.local.set({ [STORAGE_KEY]: mergeSettings(null) });
    return mergeSettings(null);
  }

  globalThis.ExtensionSettings = {
    STORAGE_KEY,
    DEFAULTS: DEFAULT_EXTENSION_SETTINGS,
    mergeSettings,
    loadExtensionSettings,
    saveExtensionSettings,
    resetExtensionSettings
  };
})();
