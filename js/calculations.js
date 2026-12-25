/**
 * Pure financial calculations for budget pools, unit-aware OpEx costing,
 * and BOM -> COGS -> Selling Price pricing analytics.
 */
import { daysBetween, todayISO } from './format.js';

export function computeExpenseUnits(quantity, unitSize, totalAmount) {
  const qty = Math.max(0.0001, Number(quantity) || 0);
  const size = Math.max(0.0001, Number(unitSize) || 0);
  const total = Math.max(0, Number(totalAmount) || 0);
  const effectiveQty = qty * size;
  const costPerPiece = qty > 0 ? total / qty : 0;
  const costPerEffectiveUnit = effectiveQty > 0 ? total / effectiveQty : 0;
  return {
    qty,
    size,
    total,
    effectiveQty,
    costPerPiece,
    costPerEffectiveUnit
  };
}

export function computePoolMetrics(pool, transactions = [], today = todayISO()) {
  const poolTx = transactions.filter((t) => t.poolId === pool.id);
  const capexSpent = poolTx
    .filter((t) => t.type === 'capex')
    .reduce((sum, t) => sum + (Number(t.totalAmount) || 0), 0);
  const opexSpent = poolTx
    .filter((t) => t.type === 'opex')
    .reduce((sum, t) => sum + (Number(t.totalAmount) || 0), 0);

  const totalSpent = capexSpent + opexSpent;
  const budgetAmount = Math.max(0, Number(pool.amount) || 0);
  const remaining = budgetAmount - totalSpent;
  const utilizationPct = budgetAmount > 0 ? (totalSpent / budgetAmount) * 100 : 0;

  let alertLevel = 'ok';
  if (utilizationPct >= 90) alertLevel = 'critical';
  else if (utilizationPct >= 70) alertLevel = 'warning';

  const totalPoolDays = Math.max(1, daysBetween(pool.startDate, pool.endDate) + 1);
  const rawElapsed = daysBetween(pool.startDate, today) + 1;
  const elapsedDays = Math.min(Math.max(1, rawElapsed), totalPoolDays);
  const daysLeft = Math.max(0, daysBetween(today, pool.endDate));

  // Burn rate based on elapsed days (clamped >= 1 day so today-only pools don't divide by 0)
  const burnRateDaily = totalSpent / elapsedDays;
  const runwayDays =
    burnRateDaily > 0 ? (remaining > 0 ? remaining / burnRateDaily : 0) : remaining > 0 ? Infinity : 0;

  const capexPct = totalSpent > 0 ? (capexSpent / totalSpent) * 100 : 0;
  const opexPct = totalSpent > 0 ? (opexSpent / totalSpent) * 100 : 0;

  // Category breakdown
  const catMap = new Map();
  for (const tx of poolTx) {
    const key = `${tx.type}::${tx.category || 'Uncategorized'}`;
    if (!catMap.has(key)) {
      catMap.set(key, {
        type: tx.type,
        category: tx.category || 'Uncategorized',
        amount: 0,
        count: 0
      });
    }
    const entry = catMap.get(key);
    entry.amount += Number(tx.totalAmount) || 0;
    entry.count += 1;
  }

  const categories = Array.from(catMap.values())
    .sort((a, b) => b.amount - a.amount)
    .map((c) => ({
      ...c,
      sharePct: totalSpent > 0 ? (c.amount / totalSpent) * 100 : 0
    }));

  // Aggregate combined category chart (capex + opex summed per category label)
  const combinedCatMap = new Map();
  for (const tx of poolTx) {
    const label = tx.category || 'Uncategorized';
    if (!combinedCatMap.has(label)) {
      combinedCatMap.set(label, { category: label, amount: 0, capex: 0, opex: 0, count: 0 });
    }
    const entry = combinedCatMap.get(label);
    const amt = Number(tx.totalAmount) || 0;
    entry.amount += amt;
    entry.count += 1;
    if (tx.type === 'capex') entry.capex += amt;
    else entry.opex += amt;
  }
  const combinedCategories = Array.from(combinedCatMap.values())
    .sort((a, b) => b.amount - a.amount)
    .map((c) => ({
      ...c,
      sharePct: totalSpent > 0 ? (c.amount / totalSpent) * 100 : 0
    }));

  return {
    pool,
    transactions: poolTx,
    budgetAmount,
    capexSpent,
    opexSpent,
    totalSpent,
    remaining,
    utilizationPct,
    alertLevel,
    capexPct,
    opexPct,
    totalPoolDays,
    elapsedDays,
    daysLeft,
    burnRateDaily,
    runwayDays,
    projectedTotalSpend: burnRateDaily * totalPoolDays,
    categories,
    combinedCategories
  };
}

/**
 * Product Costing roll-up: BOM -> COGS -> Add-ons -> Pricing -> Net Profit
 * Clearly exposes BOTH Markup on Cost % and Gross Margin % (on selling price).
 */
export function computeProductCosting(product) {
  const lines = (product?.lines || []).map((ln) => {
    const qty = Math.max(0, Number(ln.qty) || 0);
    const unitRate = Math.max(0, Number(ln.unitRate) || 0);
    return {
      ...ln,
      qty,
      unitRate,
      lineCost: qty * unitRate
    };
  });

  const directMaterials = lines.reduce((sum, ln) => sum + ln.lineCost, 0);
  const packaging = Math.max(0, Number(product?.addons?.packaging) || 0);
  const labor = Math.max(0, Number(product?.addons?.labor) || 0);
  const overhead = Math.max(0, Number(product?.addons?.overhead) || 0);
  const totalCost = directMaterials + packaging + labor + overhead;

  const mode = product?.pricing?.mode === 'markup' ? 'markup' : 'margin';
  const targetPct = Math.max(0, Number(product?.pricing?.targetPct) || 0);
  const deliveryFee = Math.max(0, Number(product?.pricing?.deliveryFee) || 0);
  const includeDeliveryInPrice = Boolean(product?.pricing?.includeDeliveryInPrice);
  const platformFeePct = Math.max(0, Number(product?.pricing?.platformFeePct) || 0);

  const f = platformFeePct / 100;
  const absorbedDelivery = includeDeliveryInPrice ? deliveryFee : 0;
  const baseCostWithDelivery = totalCost + absorbedDelivery;

  let invalidMargin = false;
  let validationMessage = '';
  let productSellingPrice = 0;

  if (mode === 'margin') {
    const g = targetPct / 100;
    const denom = 1 - f - g;
    if (denom <= 0.0001) {
      invalidMargin = true;
      validationMessage = `Target Gross Margin (${targetPct}%) + Platform Fee (${platformFeePct}%) must be under 100%.`;
      productSellingPrice = baseCostWithDelivery;
    } else {
      productSellingPrice = baseCostWithDelivery / denom;
    }
  } else {
    // Markup on Total Cost of Goods (before delivery pass-through)
    const m = targetPct / 100;
    const denom = 1 - f;
    if (denom <= 0.0001) {
      invalidMargin = true;
      validationMessage = `Platform Fee (${platformFeePct}%) must be under 100%.`;
      productSellingPrice = baseCostWithDelivery;
    } else {
      productSellingPrice = (totalCost * (1 + m) + absorbedDelivery) / denom;
    }
  }

  // Platform fee applies to the selling price processed through gateway/marketplace
  const platformFeeAmount = productSellingPrice * f;
  const finalSellingPrice = includeDeliveryInPrice ? productSellingPrice : productSellingPrice + deliveryFee;
  const revenueAfterFees = productSellingPrice - platformFeeAmount;
  const netProfit = revenueAfterFees - baseCostWithDelivery;

  // Equivalent percentages shown side by side so there is zero confusion
  const effectiveMarginPct = productSellingPrice > 0 ? (netProfit / productSellingPrice) * 100 : 0;
  const effectiveMarkupPct = totalCost > 0 ? (netProfit / totalCost) * 100 : 0;
  const allInMarginPct = finalSellingPrice > 0 ? (netProfit / finalSellingPrice) * 100 : 0;

  return {
    lines,
    directMaterials,
    packaging,
    labor,
    overhead,
    totalCost,
    mode,
    targetPct,
    deliveryFee,
    includeDeliveryInPrice,
    platformFeePct,
    platformFeeAmount,
    productSellingPrice,
    finalSellingPrice,
    revenueAfterFees,
    netProfit,
    effectiveMarginPct,
    effectiveMarkupPct,
    allInMarginPct,
    invalidMargin,
    validationMessage
  };
}
