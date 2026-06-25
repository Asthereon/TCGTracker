import {
  parseMoneyFromText,
  mergeCartEntries,
  mergeProductIds,
  serializeCartTotals,
  buildCollectionKey,
  buildOrderRowId,
  DEFAULT_BUDGET_CEILINGS
} from '../src/lib/shared.js';
import { computeDealInfo } from '../src/lib/deal-tiers.js';

describe('parseMoneyFromText', () => {
  it('parses dollar amounts', () => {
    expect(parseMoneyFromText('Market Price $1.25')).toBe(1.25);
    expect(parseMoneyFromText('$1,234.50')).toBe(1234.5);
  });

  it('returns null for invalid input', () => {
    expect(parseMoneyFromText('')).toBeNull();
    expect(parseMoneyFromText('no price')).toBeNull();
  });
});

describe('mergeCartEntries', () => {
  it('preserves productIds when API omits them', () => {
    const existing = {
      subtotal: 3,
      itemCount: 1,
      productIds: ['123'],
      source: 'estimate'
    };
    const incoming = { subtotal: 5, itemCount: 2, productIds: [] };
    const merged = mergeCartEntries(existing, incoming);
    expect(merged.productIds).toEqual(['123']);
    expect(merged.subtotal).toBe(5);
    expect(merged.source).toBe('mixed');
  });

  it('unions productIds when API provides them', () => {
    const existing = { subtotal: 1, productIds: ['1'], source: 'estimate' };
    const incoming = { subtotal: 2, productIds: ['2'] };
    const merged = mergeCartEntries(existing, incoming);
    expect(merged.productIds.sort()).toEqual(['1', '2']);
  });
});

describe('serializeCartTotals', () => {
  it('includes sorted productIds', () => {
    const a = serializeCartTotals({ seller: { subtotal: 1, productIds: ['2', '1'] } });
    const b = serializeCartTotals({ seller: { subtotal: 1, productIds: ['1', '2'] } });
    expect(a).toBe(b);
  });
});

describe('computeDealInfo', () => {
  it('returns fair tier for zero market', () => {
    const info = computeDealInfo(0, 1, 'balanced');
    expect(info.tier).toBe('fair');
  });
});

describe('buildCollectionKey', () => {
  it('normalizes card and set', () => {
    expect(buildCollectionKey('Lightning Bolt', 'LEA')).toBe('lightning bolt | lea');
  });
});

describe('buildOrderRowId', () => {
  it('joins stable parts', () => {
    expect(buildOrderRowId(['a', 'b'])).toBe('a::b');
  });
});

describe('DEFAULT_BUDGET_CEILINGS', () => {
  it('has expected keys', () => {
    expect(DEFAULT_BUDGET_CEILINGS.rare).toBe(0.25);
  });
});

describe('mergeProductIds', () => {
  it('dedupes string ids', () => {
    expect(mergeProductIds(['1', '2'], ['2', '3']).sort()).toEqual(['1', '2', '3']);
  });
});
