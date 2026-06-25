import { DEFAULT_BUDGET_CEILINGS } from './shared.js';

const FAIR_BAND_PCT = 5;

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
    dealScore: saveAbs + (discountPct / 100) * Math.min(marketPrice, 25)
  };
}

export function computeDealInfo(marketPrice, lowestPrice, preset) {
  if (!Number.isFinite(marketPrice) || marketPrice <= 0) {
    return buildDealResult('price-fair', 'fair', 0, 0, 0, formatDealMoney(0), marketPrice || 0, lowestPrice || 0);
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

export { DEFAULT_BUDGET_CEILINGS };
