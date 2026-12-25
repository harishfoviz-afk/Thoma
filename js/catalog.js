/**
 * Item Price Catalog / Master Rate Table derived from logged OpEx entries.
 * Computes latest price, weighted average price, simple average, min/max,
 * and respects per-item manual override preferences.
 */
import { makeCatalogKey } from './schema.js';

export function buildCatalog(transactions = [], catalogOverrides = {}) {
  const groups = new Map();

  for (const tx of transactions) {
    if (tx.type !== 'opex') continue;
    // Skip synthetic batch production deductions from polluting raw material unit rates
    if (tx.isBatchProduction || tx.category === 'Batch Production') continue;

    const itemName = String(tx.itemName || '').trim();
    if (!itemName) continue;
    const unit = String(tx.unit || 'pcs').trim().toLowerCase() || 'pcs';
    const key = makeCatalogKey(itemName, unit);

    const qty = Math.max(0.0001, Number(tx.quantity) || 1);
    const unitSize = Math.max(0.0001, Number(tx.unitSize) || 1);
    const effectiveQty = qty * unitSize;
    const totalAmount = Math.max(0, Number(tx.totalAmount) || 0);
    const unitRate = effectiveQty > 0 ? totalAmount / effectiveQty : 0;

    if (!groups.has(key)) {
      groups.set(key, {
        key,
        itemName,
        unit,
        category: tx.category || 'Other OpEx',
        entries: []
      });
    }

    const group = groups.get(key);
    group.entries.push({
      txId: tx.id,
      date: String(tx.date || ''),
      createdAt: String(tx.createdAt || ''),
      vendor: String(tx.vendor || ''),
      totalAmount,
      effectiveQty,
      unitRate,
      category: tx.category || group.category
    });
  }

  // Also include manual-only catalog overrides (if item has no logged OpEx yet)
  for (const [key, ov] of Object.entries(catalogOverrides || {})) {
    if (!ov || groups.has(key)) continue;
    if (!ov.itemName) continue;
    groups.set(key, {
      key,
      itemName: ov.itemName,
      unit: String(ov.unit || 'pcs').toLowerCase(),
      category: ov.category || 'Other OpEx',
      entries: []
    });
  }

  const items = [];

  for (const group of groups.values()) {
    const entries = [...group.entries].sort((a, b) => {
      const dateCmp = b.date.localeCompare(a.date);
      if (dateCmp !== 0) return dateCmp;
      return b.createdAt.localeCompare(a.createdAt);
    });

    const totalSpent = entries.reduce((sum, e) => sum + e.totalAmount, 0);
    const totalEffectiveQty = entries.reduce((sum, e) => sum + e.effectiveQty, 0);
    const purchaseCount = entries.length;

    const latest = entries[0] || null;
    const latestRate = latest ? latest.unitRate : 0;
    const weightedAvgRate = totalEffectiveQty > 0 ? totalSpent / totalEffectiveQty : 0;
    const simpleAvgRate =
      purchaseCount > 0 ? entries.reduce((sum, e) => sum + e.unitRate, 0) / purchaseCount : 0;
    const minRate = purchaseCount > 0 ? Math.min(...entries.map((e) => e.unitRate)) : 0;
    const maxRate = purchaseCount > 0 ? Math.max(...entries.map((e) => e.unitRate)) : 0;

    const ov = catalogOverrides[group.key] || null;
    const hasOverride = ov && ov.overrideRate != null && Number.isFinite(Number(ov.overrideRate));
    const overrideRate = hasOverride ? Math.max(0, Number(ov.overrideRate)) : null;

    let preferredSource = ov?.preferredSource || (purchaseCount > 0 ? 'latest' : 'override');
    if (preferredSource === 'override' && !hasOverride) preferredSource = 'latest';
    if (preferredSource === 'latest' && purchaseCount === 0 && hasOverride) preferredSource = 'override';

    let activeRate = latestRate;
    if (preferredSource === 'weighted') activeRate = weightedAvgRate;
    else if (preferredSource === 'override' && hasOverride) activeRate = overrideRate;

    const trendDelta =
      purchaseCount >= 2 ? ((entries[0].unitRate - entries[1].unitRate) / (entries[1].unitRate || 1)) * 100 : 0;

    items.push({
      key: group.key,
      itemName: latest ? group.itemName : group.itemName,
      unit: group.unit,
      category: latest ? latest.category : group.category,
      purchaseCount,
      totalSpent,
      totalEffectiveQty,
      latestRate,
      weightedAvgRate,
      simpleAvgRate,
      minRate,
      maxRate,
      overrideRate,
      hasOverride,
      overrideNote: ov?.note || '',
      activeSource: preferredSource,
      activeRate,
      trendDelta,
      lastDate: latest ? latest.date : '',
      lastVendor: latest ? latest.vendor : ''
    });
  }

  return items.sort((a, b) => a.itemName.localeCompare(b.itemName, 'en-IN'));
}

export function getCatalogMap(catalogItems) {
  return new Map(catalogItems.map((item) => [item.key, item]));
}

/**
 * Syncs a product recipe's linked BOM lines to the latest carried-forward catalog rates.
 * Returns { product, updatedCount }.
 */
export function syncProductRates(product, catalogMap, sourceMode = 'active') {
  let updatedCount = 0;
  const lines = (product.lines || []).map((line) => {
    if (line.isAdHoc || !line.catalogKey) return line;
    const cat = catalogMap.get(line.catalogKey);
    if (!cat) return line;

    let nextRate = cat.activeRate;
    let nextSource = cat.activeSource;
    if (sourceMode === 'latest') {
      nextRate = cat.latestRate;
      nextSource = 'latest';
    } else if (sourceMode === 'weighted') {
      nextRate = cat.weightedAvgRate;
      nextSource = 'weighted';
    }

    if (Math.abs((Number(line.unitRate) || 0) - nextRate) > 0.0001 || line.rateSource !== nextSource) {
      updatedCount += 1;
      return {
        ...line,
        itemName: cat.itemName,
        unit: cat.unit,
        unitRate: Number(nextRate.toFixed(4)),
        rateSource: nextSource
      };
    }
    return line;
  });

  return {
    product: {
      ...product,
      lines,
      updatedAt: updatedCount > 0 ? new Date().toISOString() : product.updatedAt
    },
    updatedCount
  };
}
