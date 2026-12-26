/**
 * Versioned storage schema, defaults, seed data, and safe migration helpers.
 * GUARDRAIL: Never break or overwrite existing storage schemas without adding a migration step.
 */
import { addDaysISO, createId, normalizeKey, todayISO } from './format.js';

export const APP_ID = 'thoma-blooms-budget-costing';
export const SCHEMA_VERSION = 4;

export const UNIT_OPTIONS = [
  { value: 'pcs', label: 'pcs (pieces / stems)' },
  { value: 'pack', label: 'pack' },
  { value: 'roll', label: 'roll' },
  { value: 'g', label: 'g (grams)' },
  { value: 'm', label: 'm (meters)' },
  { value: 'sheet', label: 'sheet' },
  { value: 'bundle', label: 'bundle' },
  { value: 'box', label: 'box' },
  { value: 'ml', label: 'ml' }
];

export const PAYMENT_MODES = ['UPI', 'Cash', 'Card', 'Bank Transfer'];

export const OPEX_CATEGORIES = [
  'Fresh Flowers',
  'Fillers & Foliage',
  'Wrapping & Paper',
  'Ribbons & Tape',
  'Gift Boxes & Baskets',
  'Cards & Tags',
  'Batch Production',
  'Delivery & Logistics',
  'Utilities & Studio',
  'Marketing & Samples',
  'Other OpEx'
];

export const CAPEX_CATEGORIES = [
  'Tools & Shears',
  'Vases & Buckets',
  'Cooling & Storage',
  'Display & Props',
  'Packaging Equipment',
  'Furniture & Fixtures',
  'Electronics & POS',
  'Other CapEx'
];

export function getDefaultPools() {
  const start = todayISO();
  const end30 = addDaysISO(start, 30);
  const end60 = addDaysISO(start, 60);
  return [
    {
      id: 'pool_10k_starter',
      name: 'Studio Starter Pool (₹10,000)',
      amount: 10000,
      startDate: start,
      endDate: end30,
      notes: 'Default ₹10,000 quick-launch operating budget.',
      isPreset: true,
      createdAt: new Date().toISOString()
    },
    {
      id: 'pool_20k_seasonal',
      name: 'Seasonal Gifting Pool (₹20,000)',
      amount: 20000,
      startDate: start,
      endDate: end60,
      notes: 'Default ₹20,000 seasonal blooms, hampers, and studio setup pool.',
      isPreset: true,
      createdAt: new Date().toISOString()
    }
  ];
}

export function createEmptyState() {
  const pools = getDefaultPools();
  return {
    appId: APP_ID,
    schemaVersion: SCHEMA_VERSION,
    updatedAt: new Date().toISOString(),
    settings: {
      activePoolId: pools[0].id,
      brandName: 'Thoma BLOOMS',
      defaultDeliveryFee: 60,
      defaultPlatformFeePct: 2,
      defaultMarginMode: 'margin', // 'margin' | 'markup'
      defaultTargetPct: 40,
      hasSampleData: false
    },
    pools,
    transactions: [],
    catalogOverrides: {},
    products: [],
    orders: []
  };
}

export function makeCatalogKey(itemName, unit = 'pcs') {
  return `${normalizeKey(itemName)}__${normalizeKey(unit || 'pcs')}`;
}

/**
 * Safely migrate any stored or imported database snapshot to SCHEMA_VERSION.
 * Preserves unknown/future fields on records where harmless and fills missing defaults.
 */
export function migrateDatabase(raw) {
  if (!raw || typeof raw !== 'object') {
    return { state: createEmptyState(), migrated: false, fromVersion: 0, warnings: ['Invalid payload; initialized blank state.'] };
  }

  const fromVersion = Number(raw.schemaVersion || 0);
  const warnings = [];
  let data = JSON.parse(JSON.stringify(raw));

  // Migration v0 -> v1 (handles legacy/flat exports gracefully)
  if (fromVersion < 1) {
    if (!Array.isArray(data.pools) || data.pools.length === 0) {
      data.pools = getDefaultPools();
      warnings.push('No budget pools found; restored default ₹10,000 and ₹20,000 pools.');
    }
    if (!Array.isArray(data.transactions)) {
      data.transactions = Array.isArray(data.expenses) ? data.expenses : [];
    }
    if (!data.catalogOverrides || typeof data.catalogOverrides !== 'object') {
      data.catalogOverrides = {};
    }
    if (!Array.isArray(data.products)) {
      data.products = Array.isArray(data.recipes) ? data.recipes : [];
    }
    data.schemaVersion = 1;
  }

  // Migration v1 -> v2 (adds customer Orders collection safely)
  if (Number(data.schemaVersion) < 2) {
    if (!Array.isArray(data.orders)) {
      data.orders = [];
    }
    data.schemaVersion = 2;
  }

  // Migration v2 -> v3 (adds per-order effortsCost & shippingCost for P&L)
  if (Number(data.schemaVersion) < 3) {
    if (Array.isArray(data.orders)) {
      data.orders = data.orders.map((o) => ({
        ...o,
        effortsCost: Math.max(0, Number(o?.effortsCost) || 0),
        shippingCost: Math.max(0, Number(o?.shippingCost) || 0)
      }));
    }
    data.schemaVersion = 3;
  }

  // Migration v3 -> v4 (adds optional local receipt image metadata on transactions)
  if (Number(data.schemaVersion) < 4) {
    if (Array.isArray(data.transactions)) {
      data.transactions = data.transactions.map((t) => ({
        ...t,
        receiptImage: typeof t?.receiptImage === 'string' ? t.receiptImage : '',
        receiptName: typeof t?.receiptName === 'string' ? t.receiptName : ''
      }));
    }
    data.schemaVersion = 4;
  }

  // Normalize pools
  const pools = (Array.isArray(data.pools) ? data.pools : [])
    .filter((p) => p && typeof p === 'object')
    .map((p) => ({
      ...p,
      id: p.id || createId('pool'),
      name: String(p.name || 'Custom Pool').trim(),
      amount: Math.max(0, Number(p.amount) || 0),
      startDate: p.startDate || todayISO(),
      endDate: p.endDate || addDaysISO(p.startDate || todayISO(), 30),
      notes: String(p.notes || ''),
      createdAt: p.createdAt || new Date().toISOString()
    }));

  if (pools.length === 0) {
    pools.push(...getDefaultPools());
  }

  const fallbackPoolId = pools[0].id;
  const poolIdSet = new Set(pools.map((p) => p.id));

  // Normalize transactions
  const transactions = (Array.isArray(data.transactions) ? data.transactions : [])
    .filter((t) => t && typeof t === 'object')
    .map((t) => {
      const type = t.type === 'capex' ? 'capex' : 'opex';
      const qty = Math.max(0.0001, Number(t.quantity) || 1);
      const size = Math.max(0.0001, Number(t.unitSize) || 1);
      return {
        ...t,
        id: t.id || createId('tx'),
        type,
        poolId: poolIdSet.has(t.poolId) ? t.poolId : fallbackPoolId,
        date: t.date || todayISO(),
        category: String(t.category || (type === 'capex' ? 'Other CapEx' : 'Other OpEx')),
        itemName: String(t.itemName || 'Unnamed Entry').trim(),
        quantity: qty,
        unitSize: size,
        unit: normalizeKey(t.unit || 'pcs') || 'pcs',
        totalAmount: Math.max(0, Number(t.totalAmount) || 0),
        paymentMode: String(t.paymentMode || 'UPI'),
        vendor: String(t.vendor || ''),
        notes: String(t.notes || ''),
        assetTag: type === 'capex' ? String(t.assetTag || '') : '',
        usefulLifeNote: type === 'capex' ? String(t.usefulLifeNote || '') : '',
        receiptImage: typeof t.receiptImage === 'string' ? t.receiptImage : '',
        receiptName: typeof t.receiptName === 'string' ? t.receiptName : '',
        createdAt: t.createdAt || new Date().toISOString(),
        updatedAt: t.updatedAt || t.createdAt || new Date().toISOString()
      };
    });

  // Normalize products
  const products = (Array.isArray(data.products) ? data.products : [])
    .filter((prod) => prod && typeof prod === 'object')
    .map((prod) => ({
      ...prod,
      id: prod.id || createId('prod'),
      name: String(prod.name || 'Untitled Product').trim(),
      sku: String(prod.sku || '').trim(),
      category: String(prod.category || 'Bouquets'),
      notes: String(prod.notes || ''),
      lines: (Array.isArray(prod.lines) ? prod.lines : []).map((ln) => ({
        ...ln,
        id: ln.id || createId('line'),
        catalogKey: ln.catalogKey || (ln.isAdHoc ? '' : makeCatalogKey(ln.itemName, ln.unit || 'pcs')),
        itemName: String(ln.itemName || 'Material').trim(),
        unit: normalizeKey(ln.unit || 'pcs') || 'pcs',
        qty: Math.max(0, Number(ln.qty) || 0),
        unitRate: Math.max(0, Number(ln.unitRate) || 0),
        rateSource: ln.rateSource || (ln.isAdHoc ? 'adhoc' : 'latest'),
        isAdHoc: Boolean(ln.isAdHoc)
      })),
      addons: {
        packaging: Math.max(0, Number(prod.addons?.packaging) || 0),
        labor: Math.max(0, Number(prod.addons?.labor) || 0),
        overhead: Math.max(0, Number(prod.addons?.overhead) || 0)
      },
      pricing: {
        mode: prod.pricing?.mode === 'markup' ? 'markup' : 'margin',
        targetPct: Math.max(0, Number(prod.pricing?.targetPct ?? 40)),
        deliveryFee: Math.max(0, Number(prod.pricing?.deliveryFee) || 0),
        includeDeliveryInPrice: Boolean(prod.pricing?.includeDeliveryInPrice),
        platformFeePct: Math.max(0, Number(prod.pricing?.platformFeePct) || 0)
      },
      createdAt: prod.createdAt || new Date().toISOString(),
      updatedAt: prod.updatedAt || prod.createdAt || new Date().toISOString()
    }));

  // Normalize orders (v2+)
  const validStatuses = new Set(['Open', 'In Progress', 'Closed']);
  const orders = (Array.isArray(data.orders) ? data.orders : [])
    .filter((o) => o && typeof o === 'object')
    .map((o, idx) => ({
      ...o,
      id: o.id || createId('ord'),
      orderId: String(o.orderId || `TB-ORD-${String(idx + 1).padStart(4, '0')}`).trim(),
      customerName: String(o.customerName || '').trim(),
      customerPhone: String(o.customerPhone || '').trim(),
      customerLocation: String(o.customerLocation || '').trim(),
      status: validStatuses.has(o.status) ? o.status : 'Open',
      itemSummary: String(o.itemSummary || '').trim(),
      amount: Math.max(0, Number(o.amount) || 0),
      effortsCost: Math.max(0, Number(o.effortsCost) || 0),
      shippingCost: Math.max(0, Number(o.shippingCost) || 0),
      orderDate: o.orderDate || todayISO(),
      deliveryDate: o.deliveryDate || '',
      notes: String(o.notes || '').trim(),
      createdAt: o.createdAt || new Date().toISOString(),
      updatedAt: o.updatedAt || o.createdAt || new Date().toISOString()
    }));

  const rawSettings = data.settings && typeof data.settings === 'object' ? data.settings : {};
  const activePoolId = poolIdSet.has(rawSettings.activePoolId) ? rawSettings.activePoolId : fallbackPoolId;

  const normalized = {
    appId: APP_ID,
    schemaVersion: SCHEMA_VERSION,
    updatedAt: data.updatedAt || new Date().toISOString(),
    settings: {
      ...rawSettings,
      activePoolId,
      brandName: rawSettings.brandName || 'Thoma BLOOMS',
      defaultDeliveryFee: Math.max(0, Number(rawSettings.defaultDeliveryFee ?? 60)),
      defaultPlatformFeePct: Math.max(0, Number(rawSettings.defaultPlatformFeePct ?? 2)),
      defaultMarginMode: rawSettings.defaultMarginMode === 'markup' ? 'markup' : 'margin',
      defaultTargetPct: Math.max(0, Number(rawSettings.defaultTargetPct ?? 40)),
      hasSampleData: Boolean(rawSettings.hasSampleData)
    },
    pools,
    transactions,
    catalogOverrides:
      data.catalogOverrides && typeof data.catalogOverrides === 'object' ? data.catalogOverrides : {},
    products,
    orders
  };

  return {
    state: normalized,
    migrated: fromVersion !== SCHEMA_VERSION,
    fromVersion,
    warnings
  };
}
