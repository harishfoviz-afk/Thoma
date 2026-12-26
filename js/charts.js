/**
 * Zero-dependency inline SVG charts for Thoma BLOOMS.
 * Styled exclusively with brand tokens so they work 100% offline.
 */
import { escapeHtml, formatINR, formatPercent } from './format.js';

export function renderSplitDonutSVG(capexSpent, opexSpent) {
  const total = Math.max(0, Number(capexSpent) || 0) + Math.max(0, Number(opexSpent) || 0);
  const size = 164;
  const stroke = 20;
  const radius = (size - stroke) / 2;
  const circumference = 2 * Math.PI * radius;

  if (total <= 0) {
    return `
      <div class="donut-wrap">
        <svg viewBox="0 0 ${size} ${size}" class="donut-svg" role="img" aria-label="No spending recorded yet">
          <circle cx="${size / 2}" cy="${size / 2}" r="${radius}" fill="none" stroke="var(--linen)" stroke-width="${stroke}" />
          <text x="50%" y="48%" text-anchor="middle" class="donut-total">₹0</text>
          <text x="50%" y="62%" text-anchor="middle" class="donut-sub">No spend yet</text>
        </svg>
      </div>
    `;
  }

  const capexFrac = capexSpent / total;
  const opexFrac = opexSpent / total;
  const capexLen = capexFrac * circumference;
  const opexLen = opexFrac * circumference;

  return `
    <div class="donut-wrap">
      <svg viewBox="0 0 ${size} ${size}" class="donut-svg" role="img" aria-label="CapEx vs OpEx split">
        <circle cx="${size / 2}" cy="${size / 2}" r="${radius}" fill="none" stroke="var(--linen)" stroke-width="${stroke}" />
        <circle
          cx="${size / 2}"
          cy="${size / 2}"
          r="${radius}"
          fill="none"
          stroke="var(--sage)"
          stroke-width="${stroke}"
          stroke-dasharray="${opexLen.toFixed(2)} ${circumference.toFixed(2)}"
          stroke-dashoffset="0"
          transform="rotate(-90 ${size / 2} ${size / 2})"
        />
        <circle
          cx="${size / 2}"
          cy="${size / 2}"
          r="${radius}"
          fill="none"
          stroke="var(--peony)"
          stroke-width="${stroke}"
          stroke-dasharray="${capexLen.toFixed(2)} ${circumference.toFixed(2)}"
          stroke-dashoffset="${(-opexLen).toFixed(2)}"
          transform="rotate(-90 ${size / 2} ${size / 2})"
        />
        <text x="50%" y="46%" text-anchor="middle" class="donut-total">${escapeHtml(formatINR(total))}</text>
        <text x="50%" y="60%" text-anchor="middle" class="donut-sub">Total Spent</text>
      </svg>
      <div class="donut-legend">
        <div class="legend-item">
          <span class="dot dot-opex"></span>
          <div>
            <strong>OpEx</strong>
            <span>${formatINR(opexSpent)} (${formatPercent(opexFrac * 100)})</span>
          </div>
        </div>
        <div class="legend-item">
          <span class="dot dot-capex"></span>
          <div>
            <strong>CapEx</strong>
            <span>${formatINR(capexSpent)} (${formatPercent(capexFrac * 100)})</span>
          </div>
        </div>
      </div>
    </div>
  `;
}

export function renderCategoryBarsHTML(categories = []) {
  if (!categories.length) {
    return `<p class="empty-inline">No expenses logged in this pool yet. Head to <strong>Expenses</strong> to log your first CapEx or OpEx entry.</p>`;
  }

  return `
    <div class="cat-bars">
      ${categories
        .slice(0, 8)
        .map((c) => {
          const isCapexOnly = c.capex > 0 && c.opex === 0;
          const isMixed = c.capex > 0 && c.opex > 0;
          const barClass = isCapexOnly ? 'fill-capex' : isMixed ? 'fill-mixed' : 'fill-opex';
          return `
            <div class="cat-row">
              <div class="cat-head">
                <span class="cat-name">${escapeHtml(c.category)}</span>
                <span class="cat-val">${formatINR(c.amount)} <small>(${formatPercent(c.sharePct)})</small></span>
              </div>
              <div class="bar-track" aria-hidden="true">
                <div class="bar-fill ${barClass}" style="width: ${Math.min(100, Math.max(2, c.sharePct)).toFixed(1)}%"></div>
              </div>
            </div>
          `;
        })
        .join('')}
    </div>
  `;
}

export function renderPnLBarsHTML(pnl) {
  const maxVal = Math.max(
    1,
    pnl.revenue,
    pnl.rawMaterials,
    pnl.totalPreparation,
    pnl.totalShipping,
    pnl.totalOperatingCosts,
    pnl.capexOutflow
  );

  const items = [
    { label: 'Sales (Revenue)', val: pnl.revenue, color: 'var(--sage)' },
    { label: 'Raw Materials', val: pnl.rawMaterials, color: '#4E4D44' },
    { label: 'Preparation / Efforts', val: pnl.totalPreparation, color: 'var(--brass)' },
    { label: 'Shipping / Delivery', val: pnl.totalShipping, color: 'var(--peony)' },
    { label: 'CapEx (below line)', val: pnl.capexOutflow, color: '#ABA092' }
  ];

  return `
    <div class="cat-bars">
      ${items
        .map((it) => {
          const pct = Math.min(100, it.val > 0 ? Math.max(2, (it.val / maxVal) * 100) : 0);
          return `
            <div class="cat-row">
              <div class="cat-head">
                <span class="cat-name">${escapeHtml(it.label)}</span>
                <span class="cat-val">${formatINR(it.val)}</span>
              </div>
              <div class="bar-track" aria-hidden="true">
                <div class="bar-fill" style="width:${pct.toFixed(1)}%;background:${it.color};"></div>
              </div>
            </div>
          `;
        })
        .join('')}
    </div>
  `;
}
