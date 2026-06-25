/**
 * Deal / price tier logic for comparing lowest listing vs market price.
 *
 * Tiers: over, fair, ok, good, steal — thresholds vary by price band (bulk/mid/high)
 * and user preset (balanced, strict, bulk). No DOM access; used by content.js.
 *
 * Globals on globalThis: computeDealInfo, getDealChipStyles, qualifiesForBudget, etc.
 */
(function () {
  'use strict';

  const FAIR_BAND_PCT = 5;

  const DEAL_PRESET_LABELS = {
    balanced: 'Balanced',
    strict: 'Strict — fewer deal highlights',
    bulk: 'Bulk buyer — emphasize savings on cheap cards'
  };

  const BASE_BY_BAND = {
    bulk: {
      ok: { pctOr: 0.08, absOr: 0.05 },
      good: { pctAnd: 0.1, absAnd: 0.08 },
      steal: { pctAnd: 0.25, absAnd: 0.2 }
    },
    mid: {
      ok: { pctOr: 0.05, absOr: 0.1 },
      good: { pctAnd: 0.12, absAnd: 0.25 },
      steal: { pctAnd: 0.25, absAnd: 1.0 }
    },
    high: {
      ok: { pctOr: 0.05, absOr: 0.25 },
      good: { pctAnd: 0.08, absAnd: 1.0 },
      steal: { pctAnd: 0.15, absAnd: 3.0 }
    }
  };

  const TIER_LABELS = {
    over: 'OVER',
    fair: 'FAIR',
    ok: 'OK',
    good: 'GOOD',
    steal: 'STEAL'
  };

  function getPriceBand(marketPrice) {
    if (marketPrice < 1) return 'bulk';
    if (marketPrice < 10) return 'mid';
    return 'high';
  }

  function scaleThresholds(base, preset, band) {
    const scaled = {
      ok: { pctOr: base.ok.pctOr, absOr: base.ok.absOr },
      good: { pctAnd: base.good.pctAnd, absAnd: base.good.absAnd },
      steal: { pctAnd: base.steal.pctAnd, absAnd: base.steal.absAnd }
    };

    if (preset === 'strict') {
      scaled.ok.pctOr *= 1.45;
      scaled.ok.absOr *= 1.35;
      scaled.good.pctAnd *= 1.45;
      scaled.good.absAnd *= 1.35;
      scaled.steal.pctAnd *= 1.45;
      scaled.steal.absAnd *= 1.35;
    } else if (preset === 'bulk' && band === 'bulk') {
      scaled.ok.pctOr *= 0.65;
      scaled.ok.absOr *= 0.85;
      scaled.good.pctAnd *= 0.75;
      scaled.good.absAnd *= 0.9;
      scaled.steal.pctAnd *= 0.8;
      scaled.steal.absAnd *= 0.9;
    }

    return scaled;
  }

  function meetsOk(discountPct, saveAbs, thresholds) {
    return discountPct / 100 >= thresholds.ok.pctOr || saveAbs >= thresholds.ok.absOr;
  }

  function meetsGood(discountPct, saveAbs, thresholds) {
    return discountPct / 100 >= thresholds.good.pctAnd && saveAbs >= thresholds.good.absAnd;
  }

  function meetsSteal(discountPct, saveAbs, thresholds) {
    return discountPct / 100 >= thresholds.steal.pctAnd && saveAbs >= thresholds.steal.absAnd;
  }

  function formatDealMoney(amount) {
    const value = Math.abs(amount);
    if (value < 10) return '$' + value.toFixed(2);
    if (value < 1000) return '$' + value.toFixed(2);
    return '$' + value.toFixed(0);
  }

  function formatSignedDealMoney(saveAbs) {
    const absLabel = formatDealMoney(saveAbs);
    if (saveAbs > 0.001) return '\u2212' + absLabel;
    if (saveAbs < -0.001) return '+' + absLabel;
    return absLabel;
  }

  /** Main entry: classify a listing from market and lowest prices. */
  function computeDealInfo(marketPrice, lowestPrice, preset) {
    if (!Number.isFinite(marketPrice) || marketPrice <= 0) {
      return buildDealResult(
        'price-fair',
        'fair',
        0,
        0,
        0,
        formatDealMoney(0),
        marketPrice || 0,
        lowestPrice || 0
      );
    }

    const diffPct = ((lowestPrice - marketPrice) / marketPrice) * 100;
    const discountPct = -diffPct;
    const saveAbs = marketPrice - lowestPrice;
    const saveLabel = formatDealMoney(saveAbs);

    if (discountPct < -0.5) {
      return buildDealResult('price-over', 'over', diffPct, discountPct, saveAbs, saveLabel, marketPrice, lowestPrice);
    }

    if (Math.abs(diffPct) <= FAIR_BAND_PCT) {
      return buildDealResult('price-fair', 'fair', diffPct, discountPct, saveAbs, saveLabel, marketPrice, lowestPrice);
    }

    const band = getPriceBand(marketPrice);
    const thresholds = scaleThresholds(BASE_BY_BAND[band], preset || 'balanced', band);

    if (meetsSteal(discountPct, saveAbs, thresholds)) {
      return buildDealResult('price-steal', 'steal', diffPct, discountPct, saveAbs, saveLabel, marketPrice, lowestPrice);
    }
    if (meetsGood(discountPct, saveAbs, thresholds)) {
      return buildDealResult('price-good', 'good', diffPct, discountPct, saveAbs, saveLabel, marketPrice, lowestPrice);
    }
    if (meetsOk(discountPct, saveAbs, thresholds)) {
      return buildDealResult('price-ok', 'ok', diffPct, discountPct, saveAbs, saveLabel, marketPrice, lowestPrice);
    }

    return buildDealResult('price-fair', 'fair', diffPct, discountPct, saveAbs, saveLabel, marketPrice, lowestPrice);
  }

  function buildDealResult(variant, tier, diffPct, discountPct, saveAbs, saveLabel, marketPrice, lowestPrice) {
    const moneyPart = formatSignedDealMoney(saveAbs);
    const badgeText = moneyPart;

    let productChipText;
    if (saveAbs < -0.001) {
      productChipText = TIER_LABELS[tier] + ' · ' + moneyPart + ' over';
    } else if (saveAbs > 0.001) {
      productChipText = TIER_LABELS[tier] + ' · save ' + saveLabel;
    } else {
      productChipText = TIER_LABELS[tier] + ' · at market';
    }

    const title =
      TIER_LABELS[tier] +
      ' — Lowest: ' +
      formatDealMoney(lowestPrice) +
      ' · Market: ' +
      formatDealMoney(marketPrice) +
      ' · ' +
      moneyPart;

    return {
      variant,
      tier,
      tierLabel: TIER_LABELS[tier],
      label: badgeText,
      productChipText,
      title,
      diffPct,
      discountPct,
      saveAbs,
      marketPrice,
      lowestPrice,
      dealScore: computeDealScore(saveAbs, discountPct, marketPrice)
    };
  }

  function computeDealScore(saveAbs, discountPct, marketPrice) {
    return saveAbs + (discountPct / 100) * Math.min(marketPrice, 25);
  }

  function isDealTierGoodOrBetter(tier) {
    return tier === 'good' || tier === 'steal';
  }

  const BUDGET_CEILING = globalThis.ManaMatchShared?.DEFAULT_BUDGET_CEILINGS || {
    mythic: 0.25,
    rare: 0.25,
    uncommon: 0.1,
    common: 0.05,
    token: 0.1,
    land: 0.05
  };

  function normalizeRarityKey(rarity) {
    if (!rarity) return '';
    const lower = String(rarity).toLowerCase();
    if (/\bmythic\b/.test(lower)) return 'mythic';
    if (/\buncommon\b/.test(lower)) return 'uncommon';
    if (/\bcommon\b/.test(lower)) return 'common';
    if (/\btoken\b/.test(lower)) return 'token';
    if (/\bland\b/.test(lower)) return 'land';
    if (/\brare\b/.test(lower)) return 'rare';
    if (/\bspecial\b/.test(lower)) return 'rare';
    return '';
  }

  function getBudgetCeiling(rarity) {
    const ceilings = globalThis.__mtgExtensionSettings?.budgetCeilings;
    const map = ceilings && typeof ceilings === 'object' ? ceilings : BUDGET_CEILING;
    const key = normalizeRarityKey(rarity);
    const value = key ? map[key] : null;
    return value === undefined || value === null ? null : value;
  }

  function qualifiesForBudget(lowestPrice, rarity) {
    const ceiling = getBudgetCeiling(rarity);
    if (ceiling === null || !Number.isFinite(lowestPrice) || lowestPrice <= 0) return false;
    return lowestPrice <= ceiling + 0.0001;
  }

  function getBudgetFilterTitle() {
    const c = globalThis.__mtgExtensionSettings?.budgetCeilings || BUDGET_CEILING;
    return (
      'Missing cards that are deals or steals under rarity budget: ' +
      'M/R ≤ $' + c.mythic + ', Uncommon/Token ≤ $' + c.uncommon + ', Common/Land ≤ $' + c.common
    );
  }

  function getDealChipStyles(variant) {
    const styles = {
      'price-over': { bg: '#fecaca', border: '#ef4444', color: '#991b1b' },
      'price-fair': { bg: '#e5e7eb', border: '#9ca3af', color: '#374151' },
      'price-ok': { bg: '#fef9c3', border: '#eab308', color: '#854d0e' },
      'price-good': { bg: '#bbf7d0', border: '#22c55e', color: '#14532d' },
      'price-steal': { bg: '#14532d', border: '#052e16', color: '#ffffff' }
    };
    return styles[variant] || styles['price-fair'];
  }

  globalThis.computeDealInfo = computeDealInfo;
  globalThis.getDealChipStyles = getDealChipStyles;
  globalThis.isDealTierGoodOrBetter = isDealTierGoodOrBetter;
  globalThis.computeDealScore = computeDealScore;
  globalThis.DEAL_PRESET_LABELS = DEAL_PRESET_LABELS;
  globalThis.normalizeRarityKey = normalizeRarityKey;
  globalThis.getBudgetCeiling = getBudgetCeiling;
  globalThis.qualifiesForBudget = qualifiesForBudget;
  globalThis.getBudgetFilterTitle = getBudgetFilterTitle;
})();
