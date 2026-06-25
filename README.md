# MTG Collection Overlay

A Chrome extension (Manifest V3) that enhances [TCGplayer](https://www.tcgplayer.com) for Magic: The Gathering buyers. It cross-references your **ManaBox** collection against live listings, highlights deals, tracks seller cart totals toward free shipping, and helps you scan order history for cards still in transit.

## Features

### Collection overlay
- Import a ManaBox collection CSV in the extension options page.
- **Product pages** show an ownership badge: Owned (green), Ordered (yellow), or Missing (red).
- **Search and seller inventory grids** color each card tile and show count badges (e.g. ×3 owned, NEED).
- Filter chips above the grid let you show/hide owned, ordered, missing, deal tiers, steals, and budget picks.
- Visible tiles are moved to the **front of the grid**; hidden tiles fade out but stay in place.
- A **Next page** tile appears after the last visible card when pagination exists.

### Price ratings
- Compares lowest listing vs. market price on product and grid tiles.
- Tiers: OVER, FAIR, OK, GOOD, STEAL (configurable preset: Balanced, Strict, Bulk buyer).
- Budget-star highlight for cheap missing cards that are also good deals.

### Pending orders
- On TCGplayer **order history**, scan visible orders into a temporary “ordered but not owned” list (yellow badges).

### Seller cart estimator
- Syncs per-seller **item totals** (not order total with shipping) from the cart page.
- Shows free-shipping progress on seller inventory, seller product pages, and filtered search.
- Estimates increment when you click **Add to Cart** on seller pages.
- Gray “in cart with this seller” badge on a product only when that **specific product ID** is in the synced cart.

## Installation (developer)

1. Clone this repo.
2. Open `chrome://extensions`.
3. Enable **Developer mode**.
4. Click **Load unpacked** and select this folder.
5. Open extension **Options** and import your ManaBox CSV.

After code changes, click **Reload** on the extension card and refresh any open TCGplayer tabs.

## Options page

| Setting | Purpose |
|--------|---------|
| ManaBox CSV import | Builds `myCollection` in `chrome.storage.local` |
| Clear collection | Removes imported collection data |
| Clear ordered list | Removes `pendingOrders` |
| Deal rating preset | `balanced`, `strict`, or `bulk` |
| Free shipping minimum | Default $5; used for progress bars |
| Reset cart estimates | Clears all `sellerCartTotals` |

## Project layout

| File | Role |
|------|------|
| `manifest.json` | MV3 entry, content script routes, permissions |
| `content.js` | Main overlay: badges, grid coloring, filters, layout |
| `cart_estimator.js` | Cart sync, seller detection, free-shipping UI |
| `cart_hook_page.js` | MAIN-world fetch/XHR hook on cart page (API capture) |
| `deal_tiers.js` | Price tier math and budget rules |
| `sets_map.js` | Set name ↔ set code map + `resolveSetCode` |
| `options.html` / `options.js` | Settings and CSV import UI |
| `orders.js` | Order history scan UI |

See **[AGENTS.md](./AGENTS.md)** for architecture, storage keys, fragile DOM selectors, and debugging guidance when TCGplayer changes their site.

## Storage keys (`chrome.storage.local`)

| Key | Contents |
|-----|----------|
| `myCollection` | `{ "cardname \| setcode": quantity }` |
| `pendingOrders` | Same shape; cards ordered but not in collection |
| `pendingOrdersMeta` | Scan metadata |
| `collectionMeta` | Import stats |
| `priceDealPreset` | `balanced` \| `strict` \| `bulk` |
| `sellerCartTotals` | Per-seller cart entries (subtotal, itemCount, productIds, …) |
| `cartEstimatorSettings` | `{ freeShippingMin: 5 }` |

## Supported TCGplayer URLs

- `/product/*` — standard product pages
- `/search/*` — set/search results
- `/sellers/*` — seller inventory and seller-specific product pages
- `/cart*` — cart sync panel
- `/myaccount/orderhistory*` — order scan

## License

Private / personal project unless otherwise noted by the repository owner.
