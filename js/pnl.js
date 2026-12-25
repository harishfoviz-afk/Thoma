/**
 * Pure Profit & Loss (P&L) calculation engine for Thoma BLOOMS.
 * Combines Sales (from Orders), Raw Materials (OpEx), Preparation/Efforts
 * (OpEx + per-order effortsCost), Shipping (OpEx Delivery + per-order shippingCost),
 * and keeps CapEx separate below the operating profit line.
 */

export const RAW_MATERIAL_CATEGORIES = new Set([
  'Fresh Flowers',
  'Fillers & Foliage',
  'Wrapping & Paper',
  'Ribbons & Tape',
  'Gift Boxes & Baskets',
  'Cards & Tags'
]);

export const SHIPPING_CATEGORIES = new Set([
  'Delivery & Logistics'
]);

export function classifyOpExBucket(category) {
  if (RAW_MATERIAL_CATEGORIES.has(category)) return 'raw_materials';
  if (SHIPPING_CATEGORIES.has(category)) return 'shipping';
  return 'preparation';
}

export function isDateInRange(isoDate, startDate, endDate) {
  const d = String(isoDate || '').slice(0, 10);
  if (!d) return true;
  if (startDate && d < startDate) return false;
  if (endDate && d > endDate) return false;
  return true;
}

export function computePnL({
  orders = [],
  transactions = [],
  salesBasis = 'closed', // 'closed' | 'active_and_closed' | 'all'
  startDate = '',
  endDate = '',
  poolId = 'all'
}) {
  // 1. Filter Orders by status basis and date range (use deliveryDate if set, else orderDate)
  const matchedOrders = orders.filter((o) => {
    if (salesBasis === 'closed' && o.status !== 'Closed') return false;
    if (salesBasis === 'active_and_closed' && o.status === 'Open') return false;
    const effectiveDate = o.deliveryDate || o.orderDate || '';
    return isDateInRange(effectiveDate, startDate, endDate);
  });

  const revenue = matchedOrders.reduce((s, o) => s + Math.max(0, Number(o.amount) || 0), 0);
  const prepFromOrders = matchedOrders.reduce((s, o) => s + Math.max(0, Number(o.effortsCost) || 0), 0);
  const shippingFromOrders = matchedOrders.reduce((s, o) => s + Math.max(0, Number(o.shippingCost) || 0), 0);

  // 2. Filter Expenses / CapEx by date range and optional pool filter
  const matchedTx = transactions.filter((t) => {
    if (poolId !== 'all' && t.poolId !== poolId) return false;
    return isDateInRange(t.date, startDate, endDate);
  });

  let rawMaterials = 0;
  let prepFromExpenses = 0;
  let shippingFromExpenses = 0;
  let capexOutflow = 0;

  const bucketDetails = {
    raw_materials: new Map(),
    preparation: new Map(),
    shipping: new Map(),
    capex: new Map()
  };

  for (const tx of matchedTx) {
    const amt = Math.max(0, Number(tx.totalAmount) || 0);
    const cat = tx.category || (tx.type === 'capex' ? 'Other CapEx' : 'Other OpEx');

    if (tx.type === 'capex') {
      capexOutflow += amt;
      bucketDetails.capex.set(cat, (bucketDetails.capex.get(cat) || 0) + amt);
      continue;
    }

    const bucket = classifyOpExBucket(cat);
    if (bucket === 'raw_materials') {
      rawMaterials += amt;
      bucketDetails.raw_materials.set(cat, (bucketDetails.raw_materials.get(cat) || 0) + amt);
    } else if (bucket === 'shipping') {
      shippingFromExpenses += amt;
      bucketDetails.shipping.set(cat, (bucketDetails.shipping.get(cat) || 0) + amt);
    } else {
      prepFromExpenses += amt;
      bucketDetails.preparation.set(cat, (bucketDetails.preparation.get(cat) || 0) + amt);
    }
  }

  // Add per-order cost rows into detail breakdown for full transparency
  if (prepFromOrders > 0) {
    bucketDetails.preparation.set(
      'Order Efforts Cost (from Orders tab)',
      (bucketDetails.preparation.get('Order Efforts Cost (from Orders tab)') || 0) + prepFromOrders
    );
  }
  if (shippingFromOrders > 0) {
    bucketDetails.shipping.set(
      'Order Shipping Cost (from Orders tab)',
      (bucketDetails.shipping.get('Order Shipping Cost (from Orders tab)') || 0) + shippingFromOrders
    );
  }

  const totalPreparation = prepFromExpenses + prepFromOrders;
  const totalShipping = shippingFromExpenses + shippingFromOrders;
  const totalOperatingCosts = rawMaterials + totalPreparation + totalShipping;

  const operatingProfit = revenue - totalOperatingCosts;
  const operatingMarginPct = revenue > 0 ? (operatingProfit / revenue) * 100 : 0;

  const netCashAfterCapex = operatingProfit - capexOutflow;
  const cashMarginPct = revenue > 0 ? (netCashAfterCapex / revenue) * 100 : 0;

  const toSortedList = (map) =>
    Array.from(map.entries())
      .map(([category, amount]) => ({ category, amount }))
      .sort((a, b) => b.amount - a.amount);

  return {
    salesBasis,
    startDate,
    endDate,
    poolId,
    orderCount: matchedOrders.length,
    opexTxCount: matchedTx.filter((t) => t.type === 'opex').length,
    capexTxCount: matchedTx.filter((t) => t.type === 'capex').length,
    revenue,
    rawMaterials,
    prepFromExpenses,
    prepFromOrders,
    totalPreparation,
    shippingFromExpenses,
    shippingFromOrders,
    totalShipping,
    totalOperatingCosts,
    operatingProfit,
    operatingMarginPct,
    capexOutflow,
    netCashAfterCapex,
    cashMarginPct,
    breakdowns: {
      raw_materials: toSortedList(bucketDetails.raw_materials),
      preparation: toSortedList(bucketDetails.preparation),
      shipping: toSortedList(bucketDetails.shipping),
      capex: toSortedList(bucketDetails.capex)
    }
  };
}
