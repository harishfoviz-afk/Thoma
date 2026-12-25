/**
 * Pure helpers for Thoma BLOOMS Orders management.
 */
export const ORDER_STATUSES = ['Open', 'In Progress', 'Closed'];

/**
 * Generates the next unique human-friendly Order ID (e.g., TB-ORD-0001).
 * Scans existing orders so deleting an older order never causes duplicate IDs.
 */
export function generateNextOrderId(orders = []) {
  let maxNum = 0;
  const existingIds = new Set();

  for (const order of orders) {
    const id = String(order.orderId || '').trim().toUpperCase();
    if (!id) continue;
    existingIds.add(id);
    const match = id.match(/^TB-ORD-(\d+)$/);
    if (match) {
      const n = Number(match[1]);
      if (Number.isFinite(n) && n > maxNum) maxNum = n;
    }
  }

  let candidateNum = maxNum + 1;
  let candidate = `TB-ORD-${String(candidateNum).padStart(4, '0')}`;
  while (existingIds.has(candidate)) {
    candidateNum += 1;
    candidate = `TB-ORD-${String(candidateNum).padStart(4, '0')}`;
  }
  return candidate;
}

export function isOrderIdDuplicate(orders = [], orderId, excludeRecordId = '') {
  const norm = String(orderId || '').trim().toUpperCase();
  if (!norm) return false;
  return orders.some(
    (o) => o.id !== excludeRecordId && String(o.orderId || '').trim().toUpperCase() === norm
  );
}

export function computeOrderStats(orders = []) {
  let open = 0;
  let inProgress = 0;
  let closed = 0;
  let openValue = 0;
  let totalValue = 0;

  for (const o of orders) {
    const amt = Math.max(0, Number(o.amount) || 0);
    totalValue += amt;
    if (o.status === 'In Progress') {
      inProgress += 1;
      openValue += amt;
    } else if (o.status === 'Closed') {
      closed += 1;
    } else {
      open += 1;
      openValue += amt;
    }
  }

  return {
    total: orders.length,
    open,
    inProgress,
    closed,
    openValue,
    totalValue
  };
}

export function normalizePhoneForTel(phone) {
  return String(phone || '').replace(/[^\d+]/g, '');
}
