export function parseMoneyFromText(text) {
  if (!text) return null;
  const match = String(text).match(/\$\s*([\d,]+(?:\.\d{1,2})?)/);
  if (!match) return null;
  const value = parseFloat(match[1].replace(/,/g, ''));
  return Number.isFinite(value) ? value : null;
}

export const DEFAULT_BUDGET_CEILINGS = Object.freeze({
  mythic: 0.25,
  rare: 0.25,
  uncommon: 0.1,
  common: 0.05,
  token: 0.1,
  land: 0.05
});

export function mergeProductIds(existing, next) {
  const set = new Set([...(existing || []).map(String), ...(next || []).map(String)]);
  return [...set];
}

export function mergeCartEntries(existingEntry, incomingEntry, mergeProductIdsFn = mergeProductIds) {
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
      ? mergeProductIdsFn(existingEntry.productIds, incomingIds)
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
    productIds,
    updatedAt: now,
    source,
    totalKind: incomingEntry.totalKind || existingEntry.totalKind || 'item',
    isSeller:
      incomingEntry.isSeller !== undefined ? !!incomingEntry.isSeller : !!existingEntry.isSeller
  };
}

export function serializeCartTotals(totals) {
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
        productIds
      };
    });
  return JSON.stringify(normalized);
}

export function buildOrderRowId(parts) {
  return parts.join('::');
}

export function normalizeString(str) {
  if (!str) return '';
  return String(str)
    .normalize('NFKC')
    .replace(/[\u2018\u2019\u201A\u201B]/g, "'")
    .replace(/[\u201C\u201D\u201E\u201F]/g, '"')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

export function buildCollectionKey(cardName, setCode) {
  return `${normalizeString(cardName)} | ${normalizeString(setCode)}`;
}
