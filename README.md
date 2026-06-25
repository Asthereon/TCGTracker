# ManaMatch

Match your MTG collection, deals, and cart on [TCGplayer](https://www.tcgplayer.com). A Chrome extension (Manifest V3) for Magic: The Gathering buyers — import a collection CSV, see what you own, spot deals, track seller cart totals toward free shipping, and scan order history for cards in transit.

## Features

### Collection overlay
- Import a ManaBox (or compatible) collection CSV in the extension options page.
- **Product pages** show an ownership badge: Owned (green), Ordered (yellow), or Missing (red).
- **Search and seller inventory grids** color each card tile and show count badges.
- Filter chips above the grid; visible tiles can move to the front; optional next-page shortcut tile.

### Price ratings
- Compares lowest listing vs. market price (OVER / FAIR / OK / GOOD / STEAL).
- Presets: Balanced, Strict, Bulk buyer.

### Pending orders
- Scan TCGplayer **order history** into a temporary “ordered but not owned” list.

### Seller cart estimator
- Per-seller **item totals** from the cart page; free-shipping progress on seller pages.

## Installation (developer)

1. Clone this repo.
2. Run `npm install` and `npm run build` (outputs `dist/` bundles and `icons/`).
3. Open `chrome://extensions` → **Developer mode** → **Load unpacked** → select this folder.
4. Open extension **Options** — import CSV and adjust preferences.

Reload the extension and refresh TCGplayer tabs after updates.

## Development

| Command | Purpose |
|---------|---------|
| `npm run build` | Generate icons, bundle `src/` → `dist/` |
| `npm run watch` | Rebuild on file changes |
| `npm test` | Vitest unit tests (`src/lib/`) |
| `npm run lint` | ESLint on `src/lib` and `tests/` |

Content script sources are split under `src/content/modules/` and concatenated at build time (see `esbuild.config.mjs`).

## Configurable preferences

Open **Options → Display & behavior** to control:

| Category | Examples |
|----------|----------|
| **Features** | Collection overlay, price badges, cart estimator, grid reorder, next-page tile, order scanner |
| **Display** | Grid summary bar, price on product badge, fade vs hide filtered tiles |
| **Default filters** | Which owned / missing / deal filters start enabled on new pages |
| **Colors** | Owned, missing, and ordered tile colors |
| **Budget ceilings** | Max price per rarity for “budget deal” highlights |

Also: deal rating preset, free-shipping minimum, cart estimate reset.

Settings are stored in `chrome.storage.local` under `extensionSettings` (see [AGENTS.md](./AGENTS.md)).

## Options page — data

| Setting | Purpose |
|--------|---------|
| ManaBox CSV import | Builds `myCollection` |
| Display & behavior | `extensionSettings` |
| Deal rating preset | `extensionSettings.dealPreset` (migrated from legacy `priceDealPreset`) |
| Free shipping minimum | `cartEstimatorSettings` |

## Project layout

| Path | Role |
|------|------|
| `src/entries/` | esbuild entry points |
| `src/content/modules/` | Logical content script sections (concatenated at build) |
| `src/lib/` | Shared pure functions (unit-tested) |
| `dist/` | Built scripts loaded by `manifest.json` |
| `extension_settings.js` | Shared preferences schema (source; also in `src/entries/`) |
| `background.js` | MV3 service worker (opens options on first install) |

## Storage keys (`chrome.storage.local`)

| Key | Contents |
|-----|----------|
| `extensionSettings` | Feature toggles, colors, default filters, budget ceilings, `dealPreset` |
| `myCollection` | `{ "cardname \| setcode": quantity }` |
| `pendingOrders` | Ordered-but-not-owned entries |
| `sellerCartTotals` | Per-seller cart entries |
| `cartEstimatorSettings` | `{ freeShippingMin: 5 }` |

## Related docs

- [AGENTS.md](./AGENTS.md) — architecture and TCGplayer breakage guide for maintainers
