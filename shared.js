/**
 * Shared utilities loaded before other extension scripts.
 *
 * Globals: ManaMatchShared.parseMoneyFromText, ManaMatchShared.DEFAULT_BUDGET_CEILINGS
 */
(function () {
  'use strict';

  const DEFAULT_BUDGET_CEILINGS = Object.freeze({
    mythic: 0.25,
    rare: 0.25,
    uncommon: 0.1,
    common: 0.05,
    token: 0.1,
    land: 0.05
  });

  function parseMoneyFromText(text) {
    if (!text) return null;
    const match = String(text).match(/\$\s*([\d,]+(?:\.\d{1,2})?)/);
    if (!match) return null;
    const value = parseFloat(match[1].replace(/,/g, ''));
    return Number.isFinite(value) ? value : null;
  }

  globalThis.ManaMatchShared = {
    DEFAULT_BUDGET_CEILINGS,
    parseMoneyFromText
  };
})();
