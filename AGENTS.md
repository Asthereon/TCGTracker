# Agent guide — ManaMatch

Chrome MV3 extension: match your MTG collection, deals, and cart on TCGplayer.

This document is for humans and **coding agents** maintaining this Chrome MV3 extension when TCGplayer changes markup, routes, or APIs.

## High-level purpose

Help MTG buyers on TCGplayer answer:

1. **Do I already own this card** (from this set)?
2. **Is it a good price** vs. market?
3. **How close am I to free shipping** with this seller?
4. **Is this specific listing already in my cart** with this seller?

The extension does **not** call external APIs except optional Scryfall usage inside `content.js` for edge cases. It **scrapes the live DOM** and reads **ManaBox CSV** + **chrome.storage.local**.

## Architecture

```
manifest.json → dist/*.js bundles (npm run build)
├── Content scripts (tcgplayer.com)
│   ├── dist/shared.js
│   ├── dist/sets_map.js
│   ├── dist/deal_tiers.js
│   ├── dist/extension_settings.js
│   ├── dist/cart_estimator.js
│   └── dist/content.js   ← concatenated from src/content/modules/
│
├── Cart page (document_start)
│   ├── dist/cart_hook_page.js  → MAIN world
│   └── dist/cart_estimator.js
│
├── Order history → dist/orders.js
└── background.js → opens options on install
```

### Cart hook security

`cart_hook_page.js` generates a per-page **nonce** stored on `#mtg-cart-buffer` (`data-mtg-nonce`). The isolated `cart_estimator.js` rejects `postMessage` / buffer payloads without a matching nonce and validates JSON size/shape before applying cart API updates. API cart sync **merges** into existing seller entries so click-estimated `productIds` are preserved.

### Execution worlds

| Script | World | Why |
|--------|-------|-----|
| `cart_hook_page.js` | MAIN | Must patch `window.fetch` / `XHR` to see cart API responses |
| Everything else | isolated (default) | Uses `chrome.storage` |

Bridge: hook writes JSON to hidden `#mtg-cart-buffer` (with `data-mtg-nonce`) and `postMessage` (origin-scoped, nonce in envelope); `cart_estimator.js` validates and listens.

### Page routing (`content.js`)

| Helper | URL pattern | Behavior |
|--------|-------------|----------|
| `isProductPage()` | `/product/` in path | Single-card badge + price chip |
| `isSearchPage()` | `/search/` | Grid overlay |
| `isSellerPage()` | `/sellers/` | Grid or seller product |
| `isSellerProductPage()` | seller + product | Badge + cart block under title |
| `isGridPage()` | search or seller, not seller-product | Grid coloring + summary |

**Seller product URL example:**  
`/sellers/PlantCityCardShop/{sellerKey}/product/{productId}/...`

### Main loop (`content.js`)

1. `runPageUpdate()` on load, debounced MutationObserver, and SPA navigation (`history.pushState` hook).
2. Product path: `injectBadge()` then `ensureSellerCartUi()`.
3. Grid path: `colorSearchGrid()` → tile scrape → style → `applyPanelFilters()` → `applyGridLayout()`.
4. `beginOverlayUpdate()` / `isOverlayQuiet()` suppress observer feedback loops when we mutate the DOM.

### Grid layout order

After filters apply, `layoutGridPanels()` orders siblings:

**visible tiles → next-page tile → hidden tiles**

Next page button selector: `a[aria-label="Next page"], button[aria-label="Next page"]` (skip if `aria-disabled="true"`).

## Storage contract

### Extension preferences (`extensionSettings`)

Loaded via `extension_settings.js` → `ExtensionSettings.loadExtensionSettings()`. Content script caches in `extensionSettings` / `globalThis.__mtgExtensionSettings`.

```js
{
  features: { collectionOverlay, priceBadges, cartEstimator, gridReorder, nextPagePanel, budgetStars, inCartBadge, orderHistoryScanner },
  display: { showPriceOnProductBadge, showGridSummary, fadeHiddenGridTiles },
  defaultFilters: { owned, ordered, missing, dealsOnly, stealsOnly, budgetOnly, priceTier: { ... } },
  colors: { owned, missing, ordered, incart },
  budgetCeilings: { mythic, rare, uncommon, common, token, land }
}
```

Options page: **Display & behavior** card. Changes require reload of open TCGplayer tabs (storage listener triggers `scheduleUpdate()` when possible).

### Collection keys

```js
buildCollectionKey(cardName, setCode)  // "lightning bolt | mh3"
```

Normalization: `normalizeString()` in `sets_map.js` (lowercase, NFKC, collapse whitespace).

Lookup tries exact set code plus `resolveSetCode()` aliases. Wrong set matching is a common bug when TCGplayer shows a different set string than ManaBox.

### Cart entries (`sellerCartTotals`)

```js
{
  [sellerKey]: {
    subtotal: number,      // item total ONLY — never shipping-inclusive totals
    itemCount: number,
    sellerName: string,
    sellerSlug: string,
    productIds: string[],    // TCGplayer product IDs in cart for this seller
    source: 'cart-page' | 'estimate' | 'mixed',
    isSeller: true,
    updatedAt: number
  }
}
```

Seller key usually from URL: `/sellers/{slug}/{key}/...` → `key` (e.g. `1d24abe2`).  
`resolveSellerEntry()` also matches by `sellerSlug` or name slug.

**Important:** Item totals exclude lines matching `SHIPPING_INCLUSIVE_LINE` regex in `cart_estimator.js` (`cart total`, `order total`, `shipping`, etc.).

## Fragile integration points (TCGplayer changes)

When something breaks, check these **in order**:

### 1. Product title / set (`content.js`)

Constants: `TITLE_SELECTORS`, `SET_SELECTORS`, `findProductTitleElement()`, `scrapeProductData()`.

If badge missing on product page: title `h1` class or structure likely changed.

### 2. Grid tile discovery (`content.js`)

- `findGridRoot()` — picks container with most `a[href*="/product/"]` links among candidate class patterns.
- `collectProductLinks()` — walks DOM including shadow roots.
- `findTilePanel(link)` — walks up to find single-product card wrapper (min width/height heuristics).
- `extractCardNameFromTile()` — `GRID_NAME_SELECTORS`, link text, href parsing via `parseProductFromHref()`.

If grid not coloring: links still present but panel wrapper or name selectors wrong.

### 3. Prices (`content.js`)

- Grid: `extractPricesFromTile()`
- Product: `extractPricesFromProductPage()`, `extractMarketPriceFromProductPage()`, `extractLowestListingFromProductPage()`

Uses text patterns like “Market Price”, “Lowest”, `$X.XX`. Class-based selectors are secondary.

### 4. Seller detection (`cart_estimator.js`)

`getSellerFromPage()` chain:

1. `getSellerFromLocation()` — URL `/sellers/{slug}/{key}`
2. Query params: `seller`, `partner`, `store`, …
3. `getSellerFromFilterBanner()` — “filtered to store” UI
4. `getSellerFromDomLinks()` — seller links in DOM (rejects `/product/` links to avoid card-name false positives)

### 5. Cart page sync (`cart_estimator.js` + `cart_hook_page.js`)

DOM scrape fallbacks (try in order inside `scrapeCartBySeller()`):

- Seller package blocks with seller links
- Per-seller “Item Total” / “Items Total” labels
- Subtotal labels (careful to exclude shipping)
- API JSON from hook (`extractSellerEntriesFromApi`)

Hook URL filter: `/marketplace|shoppingcart|carts?|cartitems/i`

If cart totals wrong: dump cart page text for “Item Total” vs “Cart Total” wording changes.

### 6. Add to Cart tracking (`cart_estimator.js`)

`isAddToCartControl()` — buttons with “add to cart” text or TCGplayer button classes.  
`wireAddToCartTracking()` called from `content.js` `initCartClickTracking()`.

### 7. Pagination

`findNextPageButton()` — `aria-label="Next page"`. TCGplayer uses Vue router links; programmatic `.click()` is used.

### 8. Order history (`orders.js`)

Rows: `.orderWrap table.orderTable tbody tr`  
Card link: `a[href*="/magic/"]` with `/magic/{setSlug}/{cardSlug}`  
Quantity: `.orderHistoryQuantity`

## Injected DOM IDs (do not collide)

| ID | Script |
|----|--------|
| `mtg-collection-badge` | Product ownership badge |
| `mtg-collection-summary` | Grid summary chips |
| `mtg-product-tools` | Seller product page wrapper |
| `mtg-product-cart` | Free-shipping block on product page |
| `mtg-next-page-panel` | Pagination tile |
| `mtg-cart-estimator-panel` | Cart page sidebar |
| `mtg-cart-buffer` | API hook payload (hidden) |
| `mtg-order-scan-bar` | Order history toolbar |

Tiles marked with `data-mtg-tile="1"`. Mutation observer treats these as overlay-owned to avoid infinite loops.

## Debugging checklist

1. **Reload extension** at `chrome://extensions`, then hard-refresh TCGplayer tab.
2. Open DevTools → Console; filter `[ManaMatch]` or `[cart]`.
3. Verify storage: DevTools → Application → Extension storage → `myCollection`, `sellerCartTotals`.
4. For cart: open `/cart` once after extension reload to resync; confirm `#mtg-cart-estimator-panel` appears.
5. If context invalidated: extension was reloaded while tab open — refresh tab.
6. Test URLs:
   - Search grid: `/search/magic/{set}/...`
   - Seller inventory: `/sellers/{slug}/{key}?...`
   - Seller product: `/sellers/{slug}/{key}/product/{id}/...`
   - Cart: `/cart`

## Change guidelines

- **Minimize scope** — selector fixes should be localized; prefer adding selector fallbacks over rewrites.
- **Preserve item-total semantics** — never treat cart/order/grand totals as merchandise subtotal.
- **Avoid observer loops** — wrap DOM writes with `beginOverlayUpdate()`; mark injected nodes for `isOwnedOverlayNode()`.
- **Seller product pages** — cart UI goes in `#mtg-product-cart`, not `#mtg-collection-summary`.
- **productIds** — required for per-card “in cart” badge; populated from cart sync and add-to-cart clicks.
- **No git config changes** unless user asks.
- Bump `manifest.json` `version` when shipping user-visible fixes.

## File-specific notes

### `content.js` (~2600 lines)

Largest file. Sections (search for comment headers):

- Page type helpers
- Product badge + cart UI
- DOM scraping / selectors
- Price badges + deal tiers
- Collection lookup
- Grid discovery
- Grid layout (reorder + next page)
- Summary panel + filters
- `colorSearchGrid` / `injectBadge`
- Observer + lifecycle

### `cart_estimator.js` (~1600 lines)

Cart sync, seller resolution, `renderCartSection`, `renderCartPagePanel`, add-to-cart estimates. Exports `globalThis.CartEstimator`.

### `deal_tiers.js`

Pure functions; `computeDealInfo(market, lowest, preset)`. No DOM.

### `sets_map.js`

Large frozen `SETS_MAP`. `resolveSetCode()` handles slugs, punctuation variants. Add new sets here when ManaBox/TCGplayer names diverge.

### `options.js`

CSV parser expects ManaBox export columns (see `normalizeHeader` / column detection in file). Writes `myCollection` + `collectionMeta`.

## Testing after TCGplayer changes

1. Import a small known CSV (2–3 cards).
2. Open a search page for a set you own — owned/missing colors and chips.
3. Toggle filters — hidden tiles fade; visible move to front.
4. Click next-page tile if present.
5. Open a seller product URL — badge + free shipping block.
6. Add to cart — cart total updates; revisit product — gray in-cart only for that product ID.
7. Open cart — sidebar panel shows per-seller item totals.

## Related docs

- User-facing overview: [README.md](./README.md)
