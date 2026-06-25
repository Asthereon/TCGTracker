/**
 * TCGplayer order history scanner — builds pendingOrders from visible order rows.
 *
 * Injected toolbar on /myaccount/orderhistory lets users merge scanned lines into
 * chrome.storage.local pendingOrders (yellow "ordered" badges on TCGplayer).
 *
 * Depends on sets_map.js for resolveSetCode / buildCollectionKey.
 */
(function () {
  'use strict';

  const BAR_ID = 'mtg-order-scan-bar';
  const BTN_ID = 'mtg-order-scan-btn';
  const CLEAR_BTN_ID = 'mtg-order-clear-btn';
  const STATUS_ID = 'mtg-order-scan-status';
  const STYLE_ID = 'mtg-order-scan-styles';

  function isOrderHistoryPage() {
    return /\/myaccount\/orderhistory/i.test(location.pathname);
  }

  /** Parse one order table row into card name, set code, and quantity. */
  function parseOrderRow(row) {
    const link = row.querySelector('a[href*="/magic/"]');
    if (!link) return null;

    const href = link.getAttribute('href') || '';
    const urlMatch = href.match(/\/magic\/([^/]+)\/([^/?#]+)/i);
    if (!urlMatch) return null;

    const setSlug = urlMatch[1].toLowerCase();
    const cardName =
      (link.textContent || link.getAttribute('title') || '').trim() ||
      row.querySelector('.orderThumbnail')?.getAttribute('alt')?.trim() ||
      '';

    if (!cardName) return null;

    const itemsCell = row.querySelector('.orderHistoryItems') || row.querySelector('td.orderHistoryItems');
    let setName = '';
    if (itemsCell) {
      const span = itemsCell.querySelector('span[style*="padding-left"]');
      const lines = (span?.innerText || itemsCell.innerText || '')
        .split('\n')
        .map((line) => line.trim())
        .filter(Boolean);
      if (lines.length >= 2) {
        setName = lines[1];
      }
    }

    const setCode = resolveSetCode(setSlug) || resolveSetCode(setName) || setSlug;

    const qtyEl = row.querySelector('.orderHistoryQuantity');
    const quantity = parseInt(qtyEl?.textContent?.trim() || '1', 10) || 1;

    return { cardName, setCode, setSlug, setName, quantity };
  }

  /** Stable id for a scanned order line (dedupe on re-scan). */
  function buildOrderRowId(row, parsed) {
    const orderWrap = row.closest('.orderWrap');
    const orderHeading =
      orderWrap?.querySelector('.orderNumber, [class*="orderNumber"], h2, h3')?.textContent?.trim() || '';
    const link = row.querySelector('a[href*="/magic/"]');
    const href = link?.getAttribute('href') || '';
    return [orderHeading, href, parsed.cardName, parsed.setCode, String(parsed.quantity)].join('::');
  }

  function parseVisibleOrders() {
    const rows = document.querySelectorAll('.orderWrap table.orderTable tbody tr, .orderWrap table[data-aid*="ordertable"] tbody tr');
    const items = [];

    rows.forEach((row) => {
      const parsed = parseOrderRow(row);
      if (!parsed) return;
      items.push({ ...parsed, rowId: buildOrderRowId(row, parsed) });
    });

    return items;
  }

  async function savePendingOrders(newItems, merge) {
    const data = await chrome.storage.local.get(['pendingOrders', 'pendingOrdersMeta', 'myCollection']);
    const map = merge && data.pendingOrders ? { ...data.pendingOrders } : {};
    const collection = data.myCollection || {};
    const priorRowIds = new Set(
      merge && Array.isArray(data.pendingOrdersMeta?.scannedRowIds)
        ? data.pendingOrdersMeta.scannedRowIds
        : []
    );
    const scannedRowIds = merge ? new Set(priorRowIds) : new Set();
    let newLineCount = 0;

    newItems.forEach((item) => {
      if (merge && item.rowId && priorRowIds.has(item.rowId)) {
        return;
      }
      if (item.rowId) {
        scannedRowIds.add(item.rowId);
      }
      newLineCount++;
      const key = buildCollectionKey(item.cardName, item.setCode);
      map[key] = (map[key] || 0) + item.quantity;
    });

    const uniqueKeys = Object.keys(map).length;
    const totalCopies = Object.values(map).reduce((sum, qty) => sum + qty, 0);

    let notInCollection = 0;
    Object.entries(map).forEach(([key, qty]) => {
      if (!(collection[key] > 0)) notInCollection += qty;
    });

    await chrome.storage.local.set({
      pendingOrders: map,
      pendingOrdersMeta: {
        updatedAt: Date.now(),
        uniqueKeys,
        totalCopies,
        lastScanCount: newItems.length,
        newLineCount,
        scannedRowIds: [...scannedRowIds],
        notInCollection
      }
    });

    return { uniqueKeys, totalCopies, lastScanCount: newItems.length, newLineCount, notInCollection };
  }

  function ensureStyles() {
    if (document.getElementById(STYLE_ID)) return;

    const style = document.createElement('style');
    style.id = STYLE_ID;
    style.textContent = `
      #${BAR_ID} {
        position: fixed;
        bottom: 20px;
        right: 20px;
        z-index: 99999;
        display: flex;
        flex-direction: column;
        align-items: flex-end;
        gap: 8px;
        max-width: min(420px, calc(100vw - 40px));
        font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      }
      #${BAR_ID} .mtg-order-scan-panel {
        background: #ffffff;
        border: 1px solid #e4e7ec;
        border-radius: 12px;
        box-shadow: 0 8px 24px rgba(16, 24, 40, 0.16);
        padding: 14px 16px;
      }
      #${BAR_ID} .mtg-order-scan-title {
        font-size: 14px;
        font-weight: 700;
        color: #101828;
        margin-bottom: 4px;
      }
      #${BAR_ID} .mtg-order-scan-desc {
        font-size: 12px;
        color: #667085;
        margin-bottom: 12px;
        line-height: 1.4;
      }
      #${BAR_ID} .mtg-order-scan-actions {
        display: flex;
        flex-wrap: wrap;
        gap: 8px;
      }
      #${BTN_ID}, #${CLEAR_BTN_ID} {
        border: none;
        border-radius: 8px;
        padding: 8px 14px;
        font-size: 13px;
        font-weight: 600;
        cursor: pointer;
      }
      #${BTN_ID} {
        background: #eab308;
        color: #422006;
      }
      #${BTN_ID}:hover { background: #ca8a04; }
      #${BTN_ID}:disabled { opacity: 0.6; cursor: wait; }
      #${CLEAR_BTN_ID} {
        background: #f3f4f6;
        color: #374151;
        border: 1px solid #d1d5db;
      }
      #${CLEAR_BTN_ID}:hover { background: #e5e7eb; }
      #${STATUS_ID} {
        font-size: 12px;
        line-height: 1.4;
        color: #344054;
        min-height: 0;
      }
      #${STATUS_ID}.success { color: #166534; }
      #${STATUS_ID}.error { color: #b91c1c; }
    `;
    document.head.appendChild(style);
  }

  function injectScanBar() {
    if (document.getElementById(BAR_ID)) return;

    ensureStyles();

    const bar = document.createElement('div');
    bar.id = BAR_ID;

    const panel = document.createElement('div');
    panel.className = 'mtg-order-scan-panel';

    const title = document.createElement('div');
    title.className = 'mtg-order-scan-title';
    title.textContent = 'ManaMatch';

    const desc = document.createElement('div');
    desc.className = 'mtg-order-scan-desc';
    desc.textContent =
      'Scan the orders currently shown on this page and mark cards you ordered but do not own yet with a yellow badge on TCGplayer.';

    const actions = document.createElement('div');
    actions.className = 'mtg-order-scan-actions';

    const scanBtn = document.createElement('button');
    scanBtn.type = 'button';
    scanBtn.id = BTN_ID;
    scanBtn.textContent = 'Scan visible orders';

    const clearBtn = document.createElement('button');
    clearBtn.type = 'button';
    clearBtn.id = CLEAR_BTN_ID;
    clearBtn.textContent = 'Clear ordered list';

    const status = document.createElement('div');
    status.id = STATUS_ID;

    actions.appendChild(scanBtn);
    actions.appendChild(clearBtn);
    panel.appendChild(title);
    panel.appendChild(desc);
    panel.appendChild(actions);
    panel.appendChild(status);
    bar.appendChild(panel);
    document.body.appendChild(bar);

    scanBtn.addEventListener('click', handleScan);
    clearBtn.addEventListener('click', handleClear);
    loadStatus();
  }

  function setStatus(message, type) {
    const el = document.getElementById(STATUS_ID);
    if (!el) return;
    el.textContent = message;
    el.className = type || '';
  }

  async function loadStatus() {
    try {
      const data = await chrome.storage.local.get('pendingOrdersMeta');
      if (data.pendingOrdersMeta) {
        const meta = data.pendingOrdersMeta;
        setStatus(
          'Stored: ' +
            meta.uniqueKeys.toLocaleString() +
            ' unique ordered entries (' +
            meta.totalCopies.toLocaleString() +
            ' copies). Last scan: ' +
            new Date(meta.updatedAt).toLocaleString() +
            '.',
          'success'
        );
      }
    } catch (err) {
      console.warn('[ManaMatch] Could not load pending order meta:', err);
    }
  }

  async function handleScan() {
    const btn = document.getElementById(BTN_ID);
    if (!btn) return;

    btn.disabled = true;
    setStatus('Scanning visible orders…');

    try {
      const items = parseVisibleOrders();
      if (!items.length) {
        setStatus('No Magic card rows found on this page. Expand an order or scroll to load more orders first.', 'error');
        return;
      }

      const result = await savePendingOrders(items, true);
      const newMsg =
        result.newLineCount === 0
          ? 'No new order lines found (already scanned).'
          : 'Added ' + result.newLineCount.toLocaleString() + ' new line item(s).';
      setStatus(
        newMsg +
          ' Total stored: ' +
          result.uniqueKeys.toLocaleString() +
          ' unique entries (' +
          result.totalCopies.toLocaleString() +
          ' copies). ' +
          result.notInCollection.toLocaleString() +
          ' ordered copies are not in your collection yet.',
        result.newLineCount === 0 ? '' : 'success'
      );
    } catch (err) {
      console.warn('[ManaMatch] Order scan failed:', err);
      setStatus(err.message || 'Failed to scan orders.', 'error');
    } finally {
      btn.disabled = false;
    }
  }

  async function handleClear() {
    if (!confirm('Clear all scanned pending orders? Yellow "Ordered" badges will be removed until you scan again.')) {
      return;
    }

    try {
      await chrome.storage.local.remove(['pendingOrders', 'pendingOrdersMeta']);
      setStatus('Pending orders cleared.', 'success');
    } catch (err) {
      setStatus(err.message || 'Failed to clear pending orders.', 'error');
    }
  }

  function init() {
    if (!isOrderHistoryPage()) return;

    const start = () => {
      if (globalThis.ExtensionSettings) {
        ExtensionSettings.loadExtensionSettings().then((settings) => {
          globalThis.__mtgExtensionSettings = settings;
          if (settings.features?.orderHistoryScanner === false) return;
          injectScanBar();
        });
      } else {
        injectScanBar();
      }
    };

    start();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
