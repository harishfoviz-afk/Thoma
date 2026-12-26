/**
 * Dual local persistence engine:
 *  - Primary: IndexedDB ('thoma-blooms-db')
 *  - Mirror & fallback: localStorage ('thoma-blooms-mirror-v1')
 * Also handles JSON backup/restore with migration helpers and CSV export.
 */
import { createEmptyState, migrateDatabase, SCHEMA_VERSION, APP_ID } from './schema.js';
import { buildCSV, downloadTextFile, todayISO } from './format.js';

const DB_NAME = 'thoma-blooms-db';
const DB_VERSION = 1;
const STORE_NAME = 'appState';
const PRIMARY_KEY = 'current';
const LS_MIRROR_KEY = 'thoma-blooms-mirror-v1';

let idbInstance = null;
let idbAvailable = typeof indexedDB !== 'undefined';

function openIDB() {
  if (!idbAvailable) return Promise.resolve(null);
  if (idbInstance) return Promise.resolve(idbInstance);

  return new Promise((resolve) => {
    try {
      const request = indexedDB.open(DB_NAME, DB_VERSION);
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          db.createObjectStore(STORE_NAME);
        }
      };
      request.onsuccess = () => {
        idbInstance = request.result;
        resolve(idbInstance);
      };
      request.onerror = () => {
        idbAvailable = false;
        resolve(null);
      };
      request.onblocked = () => {
        resolve(null);
      };
    } catch {
      idbAvailable = false;
      resolve(null);
    }
  });
}

async function readFromIDB() {
  const db = await openIDB();
  if (!db) return null;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const store = tx.objectStore(STORE_NAME);
      const req = store.get(PRIMARY_KEY);
      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

async function writeToIDB(state) {
  const db = await openIDB();
  if (!db) return false;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      const req = store.put(state, PRIMARY_KEY);
      req.onsuccess = () => resolve(true);
      req.onerror = () => resolve(false);
    } catch {
      resolve(false);
    }
  });
}

function readFromLocalStorage() {
  try {
    const raw = localStorage.getItem(LS_MIRROR_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

function writeToLocalStorage(state) {
  try {
    const full = JSON.stringify(state);
    // Keep localStorage lean (~2.5 MB soft cap); full receipt images remain safely in IndexedDB.
    if (full.length <= 2_500_000) {
      localStorage.setItem(LS_MIRROR_KEY, full);
      return true;
    }
    const lite = {
      ...state,
      transactions: (state.transactions || []).map((t) =>
        t.receiptImage ? { ...t, receiptImage: '', receiptTrimmedInMirror: true } : t
      )
    };
    localStorage.setItem(LS_MIRROR_KEY, JSON.stringify(lite));
    return true;
  } catch {
    try {
      const lite = {
        ...state,
        transactions: (state.transactions || []).map((t) =>
          t.receiptImage ? { ...t, receiptImage: '', receiptTrimmedInMirror: true } : t
        )
      };
      localStorage.setItem(LS_MIRROR_KEY, JSON.stringify(lite));
      return true;
    } catch {
      return false;
    }
  }
}

export async function loadAppState() {
  const [idbRaw, lsRaw] = await Promise.all([readFromIDB(), Promise.resolve(readFromLocalStorage())]);

  let chosen = null;
  let source = 'seed';

  if (idbRaw && lsRaw) {
    const idbTime = Date.parse(idbRaw.updatedAt || '') || 0;
    const lsTime = Date.parse(lsRaw.updatedAt || '') || 0;
    if (lsTime > idbTime) {
      chosen = lsRaw;
      source = 'localStorage (newer mirror)';
    } else {
      chosen = idbRaw;
      source = 'IndexedDB';
    }
  } else if (idbRaw) {
    chosen = idbRaw;
    source = 'IndexedDB';
  } else if (lsRaw) {
    chosen = lsRaw;
    source = 'localStorage fallback';
  }

  if (!chosen) {
    const fresh = createEmptyState();
    const status = await saveAppState(fresh);
    return {
      state: fresh,
      meta: {
        source: 'fresh-empty',
        migrated: false,
        warnings: [],
        ...status
      }
    };
  }

  const { state, migrated, fromVersion, warnings } = migrateDatabase(chosen);
  const status = migrated ? await saveAppState(state) : { idbOk: Boolean(idbRaw || idbAvailable), lsOk: Boolean(lsRaw) };
  return {
    state,
    meta: {
      source,
      migrated,
      fromVersion,
      warnings,
      ...status
    }
  };
}

export async function saveAppState(state) {
  state.updatedAt = new Date().toISOString();
  state.schemaVersion = SCHEMA_VERSION;
  state.appId = APP_ID;
  const [idbOk, lsOk] = await Promise.all([
    writeToIDB(state),
    Promise.resolve(writeToLocalStorage(state))
  ]);
  return { idbOk, lsOk, savedAt: state.updatedAt };
}

export async function getStorageDiagnostics() {
  const db = await openIDB();
  let lsBytes = 0;
  try {
    const str = localStorage.getItem(LS_MIRROR_KEY) || '';
    lsBytes = new Blob([str]).size;
  } catch {
    lsBytes = 0;
  }

  let quotaEstimate = null;
  if (navigator.storage && navigator.storage.estimate) {
    try {
      quotaEstimate = await navigator.storage.estimate();
    } catch {
      quotaEstimate = null;
    }
  }

  return {
    idbSupported: typeof indexedDB !== 'undefined',
    idbActive: Boolean(db),
    lsMirrorBytes: lsBytes,
    schemaVersion: SCHEMA_VERSION,
    quotaEstimate
  };
}

export function exportJSONBackup(state) {
  const payload = {
    exportFormat: 'thoma-blooms-backup',
    exportedAt: new Date().toISOString(),
    appId: APP_ID,
    schemaVersion: SCHEMA_VERSION,
    data: state
  };
  const filename = `thoma-blooms-backup-${todayISO()}.json`;
  downloadTextFile(filename, JSON.stringify(payload, null, 2), 'application/json;charset=utf-8');
  return filename;
}

export function parseAndMigrateBackup(jsonText) {
  const parsed = JSON.parse(jsonText);
  const inner = parsed && parsed.data && typeof parsed.data === 'object' ? parsed.data : parsed;
  return migrateDatabase(inner);
}

/**
 * Safely merge imported state into current state without losing existing records.
 */
export function mergeStates(currentState, importedState) {
  const poolMap = new Map(currentState.pools.map((p) => [p.id, p]));
  for (const p of importedState.pools) {
    poolMap.set(p.id, p);
  }

  const txMap = new Map(currentState.transactions.map((t) => [t.id, t]));
  for (const t of importedState.transactions) {
    txMap.set(t.id, t);
  }

  const prodMap = new Map(currentState.products.map((p) => [p.id, p]));
  for (const p of importedState.products) {
    prodMap.set(p.id, p);
  }

  const orderMap = new Map((currentState.orders || []).map((o) => [o.id, o]));
  for (const o of importedState.orders || []) {
    orderMap.set(o.id, o);
  }

  const mergedOverrides = {
    ...currentState.catalogOverrides,
    ...importedState.catalogOverrides
  };

  return {
    ...currentState,
    schemaVersion: SCHEMA_VERSION,
    updatedAt: new Date().toISOString(),
    pools: Array.from(poolMap.values()),
    transactions: Array.from(txMap.values()),
    catalogOverrides: mergedOverrides,
    products: Array.from(prodMap.values()),
    orders: Array.from(orderMap.values()),
    settings: {
      ...currentState.settings,
      hasSampleData: currentState.settings.hasSampleData && importedState.settings.hasSampleData
    }
  };
}

export function exportLedgerCSV(state, poolMap) {
  const headers = [
    'Date',
    'Type',
    'Pool',
    'Category',
    'Item Name',
    'Quantity',
    'Unit Size',
    'Unit',
    'Effective Qty',
    'Total Amount (INR)',
    'Cost per Pack (INR)',
    'Cost per Effective Unit (INR)',
    'Payment Mode',
    'Vendor',
    'Asset Tag',
    'Useful Life / Depreciation',
    'Notes'
  ];

  const rows = [...state.transactions]
    .sort((a, b) => String(b.date).localeCompare(String(a.date)))
    .map((tx) => {
      const qty = Number(tx.quantity) || 1;
      const size = Number(tx.unitSize) || 1;
      const effQty = qty * size;
      const total = Number(tx.totalAmount) || 0;
      const perPack = qty > 0 ? total / qty : 0;
      const perEff = effQty > 0 ? total / effQty : 0;
      return [
        tx.date,
        tx.type.toUpperCase(),
        poolMap.get(tx.poolId)?.name || tx.poolId,
        tx.category,
        tx.itemName,
        qty,
        size,
        tx.unit,
        effQty,
        total.toFixed(2),
        perPack.toFixed(2),
        perEff.toFixed(4),
        tx.paymentMode,
        tx.vendor,
        tx.assetTag || '',
        tx.usefulLifeNote || '',
        tx.notes
      ];
    });

  const filename = `thoma-blooms-ledger-${todayISO()}.csv`;
  downloadTextFile(filename, buildCSV(headers, rows), 'text/csv;charset=utf-8');
  return filename;
}

export function exportCatalogCSV(catalogItems) {
  const headers = [
    'Item Name',
    'Unit',
    'Category',
    'Active Rate Source',
    'Active Rate (INR/unit)',
    'Latest Rate (INR/unit)',
    'Weighted Avg Rate (INR/unit)',
    'Simple Avg Rate (INR/unit)',
    'Manual Override (INR/unit)',
    'Min Rate',
    'Max Rate',
    'Total Effective Qty Bought',
    'Total Spent (INR)',
    'Purchases Count',
    'Last Purchase Date',
    'Last Vendor'
  ];

  const rows = catalogItems.map((item) => [
    item.itemName,
    item.unit,
    item.category,
    item.activeSource,
    item.activeRate.toFixed(4),
    item.latestRate.toFixed(4),
    item.weightedAvgRate.toFixed(4),
    item.simpleAvgRate.toFixed(4),
    item.overrideRate != null ? Number(item.overrideRate).toFixed(4) : '',
    item.minRate.toFixed(4),
    item.maxRate.toFixed(4),
    item.totalEffectiveQty.toFixed(2),
    item.totalSpent.toFixed(2),
    item.purchaseCount,
    item.lastDate,
    item.lastVendor
  ]);

  const filename = `thoma-blooms-price-catalog-${todayISO()}.csv`;
  downloadTextFile(filename, buildCSV(headers, rows), 'text/csv;charset=utf-8');
  return filename;
}

export function exportProductsCSV(products, computeProductCosting) {
  const headers = [
    'SKU',
    'Product Name',
    'Category',
    'Direct Materials COGS (INR)',
    'Packaging (INR)',
    'Labor (INR)',
    'Overhead (INR)',
    'Total Cost of Goods (INR)',
    'Pricing Mode',
    'Target %',
    'Delivery Fee (INR)',
    'Delivery Included in Price',
    'Platform Fee %',
    'Platform Fee (INR)',
    'Final Selling Price (INR)',
    'Net Profit (INR)',
    'Effective Gross Margin %',
    'Effective Markup %',
    'BOM Lines Count'
  ];

  const rows = products.map((p) => {
    const c = computeProductCosting(p);
    return [
      p.sku,
      p.name,
      p.category,
      c.directMaterials.toFixed(2),
      c.packaging.toFixed(2),
      c.labor.toFixed(2),
      c.overhead.toFixed(2),
      c.totalCost.toFixed(2),
      p.pricing.mode,
      p.pricing.targetPct,
      c.deliveryFee.toFixed(2),
      p.pricing.includeDeliveryInPrice ? 'Yes' : 'No',
      c.platformFeePct,
      c.platformFeeAmount.toFixed(2),
      c.finalSellingPrice.toFixed(2),
      c.netProfit.toFixed(2),
      c.effectiveMarginPct.toFixed(2),
      c.effectiveMarkupPct.toFixed(2),
      p.lines.length
    ];
  });

  const filename = `thoma-blooms-product-costing-${todayISO()}.csv`;
  downloadTextFile(filename, buildCSV(headers, rows), 'text/csv;charset=utf-8');
  return filename;
}

export function exportOrdersCSV(orders = []) {
  const headers = [
    'Order ID',
    'Status',
    'Customer Name',
    'Customer Number',
    'Customer Location',
    'Item / Bouquet',
    'Order Value (INR)',
    'Efforts Cost (INR)',
    'Shipping Cost (INR)',
    'Order Date',
    'Delivery Date',
    'Notes'
  ];

  const rows = [...orders]
    .sort((a, b) => String(b.orderDate || b.createdAt).localeCompare(String(a.orderDate || a.createdAt)))
    .map((o) => [
      o.orderId,
      o.status,
      o.customerName,
      o.customerPhone,
      o.customerLocation,
      o.itemSummary || '',
      (Number(o.amount) || 0).toFixed(2),
      (Number(o.effortsCost) || 0).toFixed(2),
      (Number(o.shippingCost) || 0).toFixed(2),
      o.orderDate || '',
      o.deliveryDate || '',
      o.notes || ''
    ]);

  const filename = `thoma-blooms-orders-${todayISO()}.csv`;
  downloadTextFile(filename, buildCSV(headers, rows), 'text/csv;charset=utf-8');
  return filename;
}

export function exportPnLCSV(pnl, label = 'All Time') {
  const headers = ['Section', 'Line Item', 'Amount (INR)', 'Notes'];
  const rows = [
    ['Filter', 'Sales Basis', pnl.salesBasis, label],
    ['Revenue', `Total Sales (${pnl.orderCount} orders)`, pnl.revenue.toFixed(2), ''],
    ['Cost', 'Raw Materials (OpEx)', pnl.rawMaterials.toFixed(2), ''],
    ['Cost', 'Preparation / Efforts — OpEx Expenses', pnl.prepFromExpenses.toFixed(2), ''],
    ['Cost', 'Preparation / Efforts — Order Efforts Cost', pnl.prepFromOrders.toFixed(2), ''],
    ['Cost', 'Preparation / Efforts — Subtotal', pnl.totalPreparation.toFixed(2), ''],
    ['Cost', 'Shipping — OpEx Delivery & Logistics', pnl.shippingFromExpenses.toFixed(2), ''],
    ['Cost', 'Shipping — Order Shipping Cost', pnl.shippingFromOrders.toFixed(2), ''],
    ['Cost', 'Shipping — Subtotal', pnl.totalShipping.toFixed(2), ''],
    ['Subtotal', 'Total Operating Costs', pnl.totalOperatingCosts.toFixed(2), ''],
    ['Operating P&L', 'Operating Net Profit / (Loss)', pnl.operatingProfit.toFixed(2), `${pnl.operatingMarginPct.toFixed(2)}% margin`],
    ['Below the Line', 'CapEx Outflow (Tools & Equipment)', pnl.capexOutflow.toFixed(2), `${pnl.capexTxCount} entries`],
    ['Cash Flow', 'Net Cash Flow after CapEx', pnl.netCashAfterCapex.toFixed(2), `${pnl.cashMarginPct.toFixed(2)}% of sales`]
  ];

  const filename = `thoma-blooms-pnl-${todayISO()}.csv`;
  downloadTextFile(filename, buildCSV(headers, rows), 'text/csv;charset=utf-8');
  return filename;
}
