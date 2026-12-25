/**
 * Thoma BLOOMS — Main Application Controller
 * Offline-first CapEx/OpEx Budget & BOM Product Costing PWA (INR ₹)
 */
import {
  createId,
  escapeHtml,
  formatDate,
  formatINR,
  formatINRRate,
  formatNumber,
  formatPercent,
  todayISO,
  addDaysISO,
  toNumber
} from './format.js';
import {
  CAPEX_CATEGORIES,
  OPEX_CATEGORIES,
  PAYMENT_MODES,
  UNIT_OPTIONS,
  createEmptyState,
  getDefaultPools,
  makeCatalogKey
} from './schema.js';
import {
  exportCatalogCSV,
  exportJSONBackup,
  exportLedgerCSV,
  exportOrdersCSV,
  exportPnLCSV,
  exportProductsCSV,
  getStorageDiagnostics,
  loadAppState,
  mergeStates,
  parseAndMigrateBackup,
  saveAppState
} from './storage.js';
import { buildCatalog, getCatalogMap, syncProductRates } from './catalog.js';
import { computeExpenseUnits, computePoolMetrics, computeProductCosting } from './calculations.js';
import {
  ORDER_STATUSES,
  computeOrderStats,
  generateNextOrderId,
  isOrderIdDuplicate,
  normalizePhoneForTel
} from './orders.js';
import { computePnL } from './pnl.js';
import { renderCategoryBarsHTML, renderPnLBarsHTML, renderSplitDonutSVG } from './charts.js';

const app = {
  state: null,
  activeTab: 'dashboard',
  activeExpSub: 'entry',
  activeProductId: null,
  deferredInstallPrompt: null,
  waitingWorker: null,
  saveTimer: null
};

/* ===========================
 * Utilities: Toast & Modal
 * =========================== */
function showToast(message, type = 'info') {
  const container = document.getElementById('toastContainer');
  if (!container) return;
  const el = document.createElement('div');
  el.className = `toast ${type === 'error' ? 'error' : ''}`;
  el.textContent = message;
  container.appendChild(el);
  setTimeout(() => {
    el.style.opacity = '0';
    el.style.transition = 'opacity 0.2s ease';
    setTimeout(() => el.remove(), 220);
  }, 3200);
}

function openModal({ title, bodyHtml, footHtml = '', onMount = null }) {
  const backdrop = document.getElementById('modalBackdrop');
  document.getElementById('modalTitle').textContent = title;
  document.getElementById('modalBody').innerHTML = bodyHtml;
  document.getElementById('modalFoot').innerHTML = footHtml;
  backdrop.classList.add('open');
  if (typeof onMount === 'function') onMount(document.getElementById('modalBody'), document.getElementById('modalFoot'));
}

function closeModal() {
  document.getElementById('modalBackdrop').classList.remove('open');
  document.getElementById('modalBody').innerHTML = '';
  document.getElementById('modalFoot').innerHTML = '';
}

function persistState({ immediate = false } = {}) {
  clearTimeout(app.saveTimer);
  const run = async () => {
    const res = await saveAppState(app.state);
    if (!res.idbOk && !res.lsOk) {
      showToast('Warning: Browser storage quota exceeded. Export a JSON backup now.', 'error');
    }
  };
  if (immediate) return run();
  app.saveTimer = setTimeout(run, 180);
  return Promise.resolve();
}

function getPoolMap() {
  return new Map(app.state.pools.map((p) => [p.id, p]));
}

function getActivePool() {
  return (
    app.state.pools.find((p) => p.id === app.state.settings.activePoolId) ||
    app.state.pools[0]
  );
}

function getCatalog() {
  return buildCatalog(app.state.transactions, app.state.catalogOverrides);
}

function getActiveProduct() {
  if (!app.state.products.length) return null;
  return (
    app.state.products.find((p) => p.id === app.activeProductId) ||
    app.state.products[0]
  );
}

/* ===========================
 * Navigation
 * =========================== */
function switchTab(tabName) {
  app.activeTab = tabName;
  document.querySelectorAll('.tab-panel').forEach((panel) => {
    panel.classList.toggle('active', panel.id === `tab-${tabName}`);
  });
  document.querySelectorAll('[data-tab]').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.tab === tabName);
  });

  if (tabName === 'dashboard') renderDashboard();
  if (tabName === 'expenses') {
    populateExpenseDropdowns();
    updateExpensePreview();
    if (app.activeExpSub === 'catalog') renderCatalog();
  }
  if (tabName === 'costing') renderCostingTab();
  if (tabName === 'orders') renderOrdersTab();
  if (tabName === 'pnl') renderPnLTab();
  if (tabName === 'backup') renderBackupTab();
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

function switchExpenseSub(sub) {
  app.activeExpSub = sub;
  document.querySelectorAll('[data-exp-sub]').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.expSub === sub);
  });
  document.getElementById('expSubEntry').classList.toggle('hidden', sub !== 'entry');
  document.getElementById('expSubCatalog').classList.toggle('hidden', sub !== 'catalog');
  if (sub === 'catalog') renderCatalog();
}

/* ===========================
 * TAB 1: Dashboard & Pools
 * =========================== */
function renderDashboard() {
  const pool = getActivePool();
  if (!pool) return;
  const metrics = computePoolMetrics(pool, app.state.transactions);
  const alertsEl = document.getElementById('dashboardAlerts');

  let alertsHtml = '';
  if (app.state.settings.hasSampleData) {
    alertsHtml += `
      <div class="alert-banner sample">
        <div>
          <strong>Sample floral data loaded.</strong> Explore pools, unit costs, and the 5-Rose Hand Bouquet recipe — or start fresh anytime.
        </div>
        <button id="btnBannerClearSample" class="btn btn-sm btn-outline" type="button">Start Blank</button>
      </div>
    `;
  }

  if (metrics.alertLevel === 'critical') {
    alertsHtml += `
      <div class="alert-banner critical" role="alert">
        <div>
          <strong>90%+ Budget Alert — ${escapeHtml(pool.name)}:</strong>
          You have used <strong>${formatPercent(metrics.utilizationPct)}</strong> (${formatINR(metrics.totalSpent)} of ${formatINR(metrics.budgetAmount)}).
          ${metrics.remaining >= 0 ? `Only ${formatINR(metrics.remaining)} remaining.` : `Over budget by ${formatINR(Math.abs(metrics.remaining))}.`}
        </div>
      </div>
    `;
  } else if (metrics.alertLevel === 'warning') {
    alertsHtml += `
      <div class="alert-banner warning" role="alert">
        <div>
          <strong>70% Threshold Alert — ${escapeHtml(pool.name)}:</strong>
          Pool utilization is at <strong>${formatPercent(metrics.utilizationPct)}</strong> (${formatINR(metrics.totalSpent)} of ${formatINR(metrics.budgetAmount)}).
          Pace carefully to protect your remaining ${formatINR(metrics.remaining)}.
        </div>
      </div>
    `;
  }
  alertsEl.innerHTML = alertsHtml;
  const btnClearSample = document.getElementById('btnBannerClearSample');
  if (btnClearSample) btnClearSample.addEventListener('click', confirmResetWorkspace);

  // Pool selector strip
  const strip = document.getElementById('poolSelectorStrip');
  strip.innerHTML = app.state.pools
    .map((p) => {
      const m = computePoolMetrics(p, app.state.transactions);
      const dotClass = m.alertLevel === 'critical' ? 'critical' : m.alertLevel === 'warning' ? 'warning' : '';
      return `
        <button class="pool-chip ${p.id === pool.id ? 'active' : ''}" data-pool-id="${escapeHtml(p.id)}" type="button" role="tab" aria-selected="${p.id === pool.id}">
          <span class="chip-dot ${dotClass}"></span>
          <span>${escapeHtml(p.name)}</span>
          <small style="color:var(--text-soft);font-variant-numeric:tabular-nums;">${formatPercent(m.utilizationPct, 0)}</small>
        </button>
      `;
    })
    .join('');

  strip.querySelectorAll('[data-pool-id]').forEach((btn) => {
    btn.addEventListener('click', () => {
      app.state.settings.activePoolId = btn.dataset.poolId;
      persistState();
      renderDashboard();
    });
  });

  // Runway formatting
  const runwayText =
    metrics.runwayDays === Infinity
      ? 'No spend yet'
      : metrics.remaining <= 0
      ? '0 days'
      : `${Math.floor(metrics.runwayDays)} days`;

  const runwaySub =
    metrics.runwayDays === Infinity
      ? `${metrics.daysLeft} days left in pool window`
      : metrics.remaining <= 0
      ? 'Pool exhausted — top up or switch pool'
      : metrics.runwayDays >= metrics.daysLeft
      ? `Covers remaining ${metrics.daysLeft}d window`
      : `Short of ${metrics.daysLeft}d window at current pace`;

  const marker70 = 70;
  const marker90 = 90;
  const fillPct = Math.min(100, Math.max(0, metrics.utilizationPct));

  document.getElementById('poolSummaryContent').innerHTML = `
    <div class="grid-kpi">
      <div class="kpi-card hero">
        <span class="kpi-label">Remaining Balance</span>
        <span class="kpi-value ${metrics.remaining < 0 ? 'negative' : ''}">${formatINR(metrics.remaining)}</span>
        <span class="kpi-meta">of ${formatINR(metrics.budgetAmount)} pool</span>
      </div>
      <div class="kpi-card">
        <span class="kpi-label">Remaining Runway</span>
        <span class="kpi-value ${metrics.remaining <= 0 ? 'negative' : ''}">${runwayText}</span>
        <span class="kpi-meta">${escapeHtml(runwaySub)}</span>
      </div>
      <div class="kpi-card">
        <span class="kpi-label">Daily Burn Rate</span>
        <span class="kpi-value">${formatINR(metrics.burnRateDaily)}<small style="font-size:13px;font-weight:500;color:var(--text-soft);">/day</small></span>
        <span class="kpi-meta">Day ${metrics.elapsedDays} of ${metrics.totalPoolDays} (${formatDate(pool.startDate)} – ${formatDate(pool.endDate)})</span>
      </div>
      <div class="kpi-card">
        <span class="kpi-label">CapEx / OpEx Split</span>
        <span class="kpi-value" style="font-size:18px;">${formatPercent(metrics.capexPct, 0)} / ${formatPercent(metrics.opexPct, 0)}</span>
        <span class="kpi-meta">CapEx ${formatINR(metrics.capexSpent)} · OpEx ${formatINR(metrics.opexSpent)}</span>
      </div>
    </div>

    <div class="meter-box">
      <div class="meter-head">
        <strong>${escapeHtml(pool.name)} — Utilization</strong>
        <span class="tabular">
          <strong>${formatINR(metrics.totalSpent)}</strong> / ${formatINR(metrics.budgetAmount)}
          <span class="badge ${metrics.alertLevel === 'critical' ? 'badge-crit' : metrics.alertLevel === 'warning' ? 'badge-warn' : 'badge-ok'}">${formatPercent(metrics.utilizationPct)}</span>
        </span>
      </div>
      <div class="meter-track" role="progressbar" aria-valuenow="${fillPct.toFixed(0)}" aria-valuemin="0" aria-valuemax="100">
        <div class="meter-fill ${metrics.alertLevel === 'critical' ? 'critical' : metrics.alertLevel === 'warning' ? 'warning' : ''}" style="width: ${fillPct.toFixed(1)}%"></div>
        <div class="meter-marker" style="left: ${marker70}%" title="70% warning alert"></div>
        <div class="meter-marker" style="left: ${marker90}%" title="90% critical alert"></div>
      </div>
      <div class="meter-legend">
        <span>0%</span>
        <span>Projected end spend: <strong>${formatINR(metrics.projectedTotalSpend)}</strong></span>
        <span>70% Warn · 90% Alert · 100%</span>
      </div>
    </div>

    <div class="grid-2">
      <div class="card" style="margin:0;">
        <div class="card-header">
          <h2 class="card-title">CapEx vs. OpEx Split</h2>
          <span class="badge badge-neutral">${metrics.transactions.length} entries</span>
        </div>
        ${renderSplitDonutSVG(metrics.capexSpent, metrics.opexSpent)}
      </div>

      <div class="card" style="margin:0;">
        <div class="card-header">
          <h2 class="card-title">Category Breakdown</h2>
          <span class="meta-note">Sorted by spend</span>
        </div>
        ${renderCategoryBarsHTML(metrics.combinedCategories)}
      </div>
    </div>
  `;

  populateLedgerCategoryFilter();
  renderLedger();
}

function populateLedgerCategoryFilter() {
  const sel = document.getElementById('ledgerFilterCategory');
  const current = sel.value || 'all';
  const cats = Array.from(new Set(app.state.transactions.map((t) => t.category).filter(Boolean))).sort();
  sel.innerHTML =
    '<option value="all">All Categories</option>' +
    cats.map((c) => `<option value="${escapeHtml(c)}">${escapeHtml(c)}</option>`).join('');
  if (cats.includes(current)) sel.value = current;
}

function renderLedger() {
  const poolMap = getPoolMap();
  const activePool = getActivePool();
  const search = (document.getElementById('ledgerSearch').value || '').trim().toLowerCase();
  const poolFilter = document.getElementById('ledgerFilterPool').value;
  const typeFilter = document.getElementById('ledgerFilterType').value;
  const catFilter = document.getElementById('ledgerFilterCategory').value;

  const filtered = [...app.state.transactions]
    .filter((tx) => {
      if (poolFilter === 'active' && activePool && tx.poolId !== activePool.id) return false;
      if (typeFilter !== 'all' && tx.type !== typeFilter) return false;
      if (catFilter !== 'all' && tx.category !== catFilter) return false;
      if (search) {
        const hay = `${tx.itemName} ${tx.vendor} ${tx.category} ${tx.notes} ${tx.assetTag} ${tx.paymentMode}`.toLowerCase();
        if (!hay.includes(search)) return false;
      }
      return true;
    })
    .sort((a, b) => {
      const d = String(b.date).localeCompare(String(a.date));
      if (d !== 0) return d;
      return String(b.createdAt || '').localeCompare(String(a.createdAt || ''));
    });

  const filteredSum = filtered.reduce((s, t) => s + (Number(t.totalAmount) || 0), 0);
  document.getElementById('ledgerSummaryLine').innerHTML =
    `Showing <strong>${filtered.length}</strong> transaction${filtered.length === 1 ? '' : 's'} totaling <strong>${formatINR(filteredSum)}</strong>.`;

  const wrap = document.getElementById('ledgerTableWrap');
  if (!filtered.length) {
    wrap.innerHTML = `<div class="empty-state">No transactions match the current filters.</div>`;
    return;
  }

  wrap.innerHTML = `
    <table>
      <thead>
        <tr>
          <th>Date</th>
          <th>Type</th>
          <th>Item &amp; Notes</th>
          <th>Qty / Unit Rate</th>
          <th>Vendor / Mode</th>
          <th class="num">Amount (₹)</th>
          <th class="num">Actions</th>
        </tr>
      </thead>
      <tbody>
        ${filtered
          .map((tx) => {
            const u = computeExpenseUnits(tx.quantity, tx.unitSize, tx.totalAmount);
            const poolName = poolMap.get(tx.poolId)?.name || '—';
            const badge =
              tx.type === 'capex'
                ? `<span class="badge badge-capex">CapEx</span>`
                : tx.isBatchProduction
                ? `<span class="badge badge-warn">Batch</span>`
                : `<span class="badge badge-opex">OpEx</span>`;
            const assetMeta = tx.assetTag ? `<div class="meta-note">Asset: <strong>${escapeHtml(tx.assetTag)}</strong>${tx.usefulLifeNote ? ` · ${escapeHtml(tx.usefulLifeNote)}` : ''}</div>` : '';
            const notesMeta = tx.notes ? `<div class="meta-note">${escapeHtml(tx.notes)}</div>` : '';
            return `
              <tr>
                <td style="white-space:nowrap;">${formatDate(tx.date)}<div class="meta-note">${escapeHtml(poolName)}</div></td>
                <td>${badge}<div class="meta-note">${escapeHtml(tx.category)}</div></td>
                <td><strong>${escapeHtml(tx.itemName)}</strong>${assetMeta}${notesMeta}</td>
                <td class="tabular" style="white-space:nowrap;">
                  ${formatNumber(u.qty)} × ${formatNumber(u.size)} ${escapeHtml(tx.unit)}
                  <div class="meta-note">${formatINRRate(u.costPerEffectiveUnit)}/${escapeHtml(tx.unit)}</div>
                </td>
                <td>${escapeHtml(tx.vendor || '—')}<div class="meta-note">${escapeHtml(tx.paymentMode || 'UPI')}</div></td>
                <td class="num"><strong>${formatINR(tx.totalAmount)}</strong></td>
                <td class="num">
                  <div class="row-actions">
                    <button class="btn btn-sm btn-outline" data-edit-tx="${escapeHtml(tx.id)}" type="button">Edit</button>
                    <button class="btn btn-sm btn-danger" data-del-tx="${escapeHtml(tx.id)}" type="button">Delete</button>
                  </div>
                </td>
              </tr>
            `;
          })
          .join('')}
      </tbody>
    </table>
  `;

  wrap.querySelectorAll('[data-edit-tx]').forEach((btn) => {
    btn.addEventListener('click', () => startEditTransaction(btn.dataset.editTx));
  });
  wrap.querySelectorAll('[data-del-tx]').forEach((btn) => {
    btn.addEventListener('click', () => confirmDeleteTransaction(btn.dataset.delTx));
  });
}

/* ===========================
 * TAB 2: Expenses & Catalog
 * =========================== */
function setExpenseType(type) {
  const isCapex = type === 'capex';
  document.getElementById('expType').value = type;
  document.getElementById('btnTypeOpex').className = `seg-btn ${!isCapex ? 'active opex-active' : ''}`;
  document.getElementById('btnTypeCapex').className = `seg-btn ${isCapex ? 'active capex-active' : ''}`;
  document.querySelectorAll('.capex-only').forEach((el) => el.classList.toggle('hidden', !isCapex));
  populateCategoryOptions(type);
  updateExpensePreview();
}

function populateCategoryOptions(type, selected = null) {
  const list = type === 'capex' ? CAPEX_CATEGORIES : OPEX_CATEGORIES;
  const sel = document.getElementById('expCategory');
  const keep = selected || sel.value;
  sel.innerHTML = list.map((c) => `<option value="${escapeHtml(c)}">${escapeHtml(c)}</option>`).join('');
  if (list.includes(keep)) sel.value = keep;
}

function populateExpenseDropdowns() {
  const poolSel = document.getElementById('expPool');
  const currentPool = poolSel.value || app.state.settings.activePoolId;
  poolSel.innerHTML = app.state.pools
    .map((p) => `<option value="${escapeHtml(p.id)}">${escapeHtml(p.name)}</option>`)
    .join('');
  if (app.state.pools.some((p) => p.id === currentPool)) poolSel.value = currentPool;

  const unitSel = document.getElementById('expUnit');
  const currentUnit = unitSel.value || 'pcs';
  unitSel.innerHTML = UNIT_OPTIONS.map((u) => `<option value="${u.value}">${escapeHtml(u.label)}</option>`).join('');
  unitSel.value = currentUnit;

  const modeSel = document.getElementById('expPaymentMode');
  const currentMode = modeSel.value || 'UPI';
  modeSel.innerHTML = PAYMENT_MODES.map((m) => `<option value="${escapeHtml(m)}">${escapeHtml(m)}</option>`).join('');
  modeSel.value = currentMode;

  populateCategoryOptions(document.getElementById('expType').value || 'opex');

  if (!document.getElementById('expDate').value) {
    document.getElementById('expDate').value = todayISO();
  }

  // Suggestions for quick repeat OpEx logging
  const dl = document.getElementById('catalogItemSuggestions');
  const catalog = getCatalog();
  dl.innerHTML = catalog.map((c) => `<option value="${escapeHtml(c.itemName)}"></option>`).join('');
}

function updateExpensePreview() {
  const qty = document.getElementById('expQuantity').value;
  const size = document.getElementById('expUnitSize').value;
  const total = document.getElementById('expTotalAmount').value;
  const unit = document.getElementById('expUnit').value || 'pcs';
  const type = document.getElementById('expType').value;

  const u = computeExpenseUnits(qty, size, total);
  document.getElementById('expenseUnitPreview').innerHTML = `
    <div class="preview-item">
      <small>Effective Total Units</small>
      <strong>${formatNumber(u.effectiveQty)} ${escapeHtml(unit)}</strong>
    </div>
    <div class="preview-item">
      <small>Cost per Pack / Qty</small>
      <strong>${formatINRRate(u.costPerPiece)}</strong>
    </div>
    <div class="preview-item">
      <small>Cost per Effective Unit</small>
      <strong>${formatINRRate(u.costPerEffectiveUnit)} / ${escapeHtml(unit)}</strong>
    </div>
    <div class="preview-item">
      <small>Catalog Sync</small>
      <strong>${type === 'opex' ? 'Auto-updates rates' : 'Asset (CapEx)'}</strong>
    </div>
  `;
}

function resetExpenseForm() {
  document.getElementById('expEditId').value = '';
  document.getElementById('expenseFormTitle').textContent = 'Log New Expense';
  document.getElementById('btnSubmitExpense').textContent = 'Save Expense';
  document.getElementById('btnCancelEditExpense').classList.add('hidden');
  document.getElementById('expItemName').value = '';
  document.getElementById('expQuantity').value = '1';
  document.getElementById('expUnitSize').value = '1';
  document.getElementById('expTotalAmount').value = '';
  document.getElementById('expVendor').value = '';
  document.getElementById('expAssetTag').value = '';
  document.getElementById('expUsefulLife').value = '';
  document.getElementById('expNotes').value = '';
  document.getElementById('expDate').value = todayISO();
  setExpenseType('opex');
  populateExpenseDropdowns();
  document.getElementById('expPool').value = app.state.settings.activePoolId;
  updateExpensePreview();
}

function startEditTransaction(txId) {
  const tx = app.state.transactions.find((t) => t.id === txId);
  if (!tx) return;
  switchTab('expenses');
  switchExpenseSub('entry');
  populateExpenseDropdowns();

  document.getElementById('expEditId').value = tx.id;
  document.getElementById('expenseFormTitle').textContent = 'Edit Expense Entry';
  document.getElementById('btnSubmitExpense').textContent = 'Update Expense';
  document.getElementById('btnCancelEditExpense').classList.remove('hidden');

  setExpenseType(tx.type);
  populateCategoryOptions(tx.type, tx.category);

  document.getElementById('expItemName').value = tx.itemName;
  document.getElementById('expPool').value = tx.poolId;
  document.getElementById('expQuantity').value = tx.quantity;
  document.getElementById('expUnitSize').value = tx.unitSize;
  document.getElementById('expUnit').value = tx.unit || 'pcs';
  document.getElementById('expTotalAmount').value = tx.totalAmount;
  document.getElementById('expPaymentMode').value = tx.paymentMode || 'UPI';
  document.getElementById('expDate').value = tx.date || todayISO();
  document.getElementById('expVendor').value = tx.vendor || '';
  document.getElementById('expAssetTag').value = tx.assetTag || '';
  document.getElementById('expUsefulLife').value = tx.usefulLifeNote || '';
  document.getElementById('expNotes').value = tx.notes || '';
  updateExpensePreview();
}

function handleExpenseSubmit(e) {
  e.preventDefault();
  const editId = document.getElementById('expEditId').value;
  const type = document.getElementById('expType').value === 'capex' ? 'capex' : 'opex';
  const itemName = document.getElementById('expItemName').value.trim();
  const poolId = document.getElementById('expPool').value;
  const category = document.getElementById('expCategory').value;
  const quantity = Math.max(0.0001, toNumber(document.getElementById('expQuantity').value, 1));
  const unitSize = Math.max(0.0001, toNumber(document.getElementById('expUnitSize').value, 1));
  const unit = document.getElementById('expUnit').value || 'pcs';
  const totalAmount = Math.max(0, toNumber(document.getElementById('expTotalAmount').value, 0));
  const paymentMode = document.getElementById('expPaymentMode').value || 'UPI';
  const date = document.getElementById('expDate').value || todayISO();
  const vendor = document.getElementById('expVendor').value.trim();
  const notes = document.getElementById('expNotes').value.trim();
  const assetTag = type === 'capex' ? document.getElementById('expAssetTag').value.trim() : '';
  const usefulLifeNote = type === 'capex' ? document.getElementById('expUsefulLife').value.trim() : '';

  if (!itemName) {
    showToast('Please enter an item name.', 'error');
    return;
  }

  const nowIso = new Date().toISOString();
  if (editId) {
    const idx = app.state.transactions.findIndex((t) => t.id === editId);
    if (idx >= 0) {
      app.state.transactions[idx] = {
        ...app.state.transactions[idx],
        type,
        poolId,
        category,
        itemName,
        quantity,
        unitSize,
        unit,
        totalAmount,
        paymentMode,
        date,
        vendor,
        notes,
        assetTag,
        usefulLifeNote,
        updatedAt: nowIso
      };
      showToast(`Updated "${itemName}" (${formatINR(totalAmount)}).`);
    }
  } else {
    app.state.transactions.push({
      id: createId('tx'),
      type,
      poolId,
      category,
      itemName,
      quantity,
      unitSize,
      unit,
      totalAmount,
      paymentMode,
      date,
      vendor,
      notes,
      assetTag,
      usefulLifeNote,
      createdAt: nowIso,
      updatedAt: nowIso
    });
    app.state.settings.activePoolId = poolId;
    showToast(`Saved ${type.toUpperCase()} "${itemName}" (${formatINR(totalAmount)}).`);
  }

  persistState();
  resetExpenseForm();
  renderDashboard();
}

function confirmDeleteTransaction(txId) {
  const tx = app.state.transactions.find((t) => t.id === txId);
  if (!tx) return;
  openModal({
    title: 'Delete Transaction?',
    bodyHtml: `<p>Remove <strong>${escapeHtml(tx.itemName)}</strong> (${formatINR(tx.totalAmount)}) logged on ${formatDate(tx.date)}? This updates pool totals and the OpEx Item Price Catalog.</p>`,
    footHtml: `
      <button class="btn btn-outline" id="mCancel" type="button">Cancel</button>
      <button class="btn btn-danger" id="mConfirm" type="button">Delete Entry</button>
    `,
    onMount: () => {
      document.getElementById('mCancel').addEventListener('click', closeModal);
      document.getElementById('mConfirm').addEventListener('click', () => {
        app.state.transactions = app.state.transactions.filter((t) => t.id !== txId);
        persistState();
        closeModal();
        renderDashboard();
        if (app.activeExpSub === 'catalog') renderCatalog();
        showToast(`Deleted "${tx.itemName}".`);
      });
    }
  });
}

/* Item Price Catalog */
function renderCatalog() {
  const catalog = getCatalog();
  const catFilterSel = document.getElementById('catalogCategoryFilter');
  const prevCat = catFilterSel.value || 'all';
  const cats = Array.from(new Set(catalog.map((c) => c.category))).sort();
  catFilterSel.innerHTML =
    '<option value="all">All Categories</option>' +
    cats.map((c) => `<option value="${escapeHtml(c)}">${escapeHtml(c)}</option>`).join('');
  if (cats.includes(prevCat)) catFilterSel.value = prevCat;

  const q = (document.getElementById('catalogSearch').value || '').trim().toLowerCase();
  const cf = catFilterSel.value;

  const filtered = catalog.filter((item) => {
    if (cf !== 'all' && item.category !== cf) return false;
    if (q) {
      const hay = `${item.itemName} ${item.category} ${item.lastVendor} ${item.unit}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  const wrap = document.getElementById('catalogTableWrap');
  if (!filtered.length) {
    wrap.innerHTML = `<div class="empty-state">No OpEx items in the catalog yet. Log an OpEx expense or click <strong>+ Add Rate Item</strong>.</div>`;
    return;
  }

  wrap.innerHTML = `
    <table>
      <thead>
        <tr>
          <th>Material / Item</th>
          <th class="num">Latest Rate</th>
          <th class="num">Weighted Avg</th>
          <th class="num">Manual Override</th>
          <th class="num">Carried-Forward Rate</th>
          <th class="num">Purchases</th>
          <th class="num">Actions</th>
        </tr>
      </thead>
      <tbody>
        ${filtered
          .map((item) => {
            const ovDisplay = item.hasOverride ? formatINRRate(item.overrideRate) : '—';
            const srcBadge =
              item.activeSource === 'override'
                ? 'Override'
                : item.activeSource === 'weighted'
                ? 'Weighted'
                : 'Latest';
            const trendHtml =
              item.purchaseCount >= 2 && Math.abs(item.trendDelta) >= 0.5
                ? `<div class="meta-note" style="color:${item.trendDelta > 0 ? 'var(--crimson)' : 'var(--sage)'};">${item.trendDelta > 0 ? '▲' : '▼'} ${Math.abs(item.trendDelta).toFixed(1)}% vs prev</div>`
                : '';
            return `
              <tr>
                <td>
                  <strong>${escapeHtml(item.itemName)}</strong>
                  <div class="meta-note">${escapeHtml(item.category)} · Unit: <strong>${escapeHtml(item.unit)}</strong>${item.lastVendor ? ` · ${escapeHtml(item.lastVendor)}` : ''}</div>
                </td>
                <td class="num">
                  <button class="rate-pill ${item.activeSource === 'latest' ? 'active' : ''}" data-set-src="latest" data-key="${escapeHtml(item.key)}" ${item.purchaseCount === 0 ? 'disabled' : ''} type="button">
                    ${item.purchaseCount ? formatINRRate(item.latestRate) : '—'}
                  </button>
                  ${trendHtml}
                </td>
                <td class="num">
                  <button class="rate-pill ${item.activeSource === 'weighted' ? 'active' : ''}" data-set-src="weighted" data-key="${escapeHtml(item.key)}" ${item.purchaseCount === 0 ? 'disabled' : ''} type="button">
                    ${item.purchaseCount ? formatINRRate(item.weightedAvgRate) : '—'}
                  </button>
                  ${item.purchaseCount ? `<div class="meta-note">${formatNumber(item.totalEffectiveQty)} ${escapeHtml(item.unit)} bought</div>` : ''}
                </td>
                <td class="num">
                  <button class="rate-pill ${item.activeSource === 'override' ? 'active' : ''}" data-set-src="override" data-key="${escapeHtml(item.key)}" ${!item.hasOverride ? 'disabled' : ''} type="button">
                    ${ovDisplay}
                  </button>
                  ${item.overrideNote ? `<div class="meta-note">${escapeHtml(item.overrideNote)}</div>` : ''}
                </td>
                <td class="num">
                  <strong style="color:var(--sage-dark);">${formatINRRate(item.activeRate)}/${escapeHtml(item.unit)}</strong>
                  <div class="meta-note">${srcBadge}</div>
                </td>
                <td class="num">${item.purchaseCount}<div class="meta-note">${item.lastDate ? formatDate(item.lastDate) : 'Manual'}</div></td>
                <td class="num">
                  <button class="btn btn-sm btn-outline" data-edit-ov="${escapeHtml(item.key)}" type="button">${item.hasOverride ? 'Edit Override' : 'Set Override'}</button>
                </td>
              </tr>
            `;
          })
          .join('')}
      </tbody>
    </table>
  `;

  wrap.querySelectorAll('[data-set-src]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const key = btn.dataset.key;
      const src = btn.dataset.setSrc;
      const item = catalog.find((c) => c.key === key);
      if (!item) return;
      app.state.catalogOverrides[key] = {
        ...(app.state.catalogOverrides[key] || {}),
        itemName: item.itemName,
        unit: item.unit,
        category: item.category,
        preferredSource: src
      };
      persistState();
      renderCatalog();
      showToast(`${item.itemName}: active rate set to ${src}.`);
    });
  });

  wrap.querySelectorAll('[data-edit-ov]').forEach((btn) => {
    btn.addEventListener('click', () => openCatalogOverrideModal(btn.dataset.editOv));
  });
}

function openCatalogOverrideModal(catalogKey = null) {
  const catalog = getCatalog();
  const existing = catalogKey ? catalog.find((c) => c.key === catalogKey) : null;
  const ov = catalogKey ? app.state.catalogOverrides[catalogKey] : null;

  openModal({
    title: existing ? `Rate Override — ${existing.itemName}` : 'Add Manual Rate Item',
    bodyHtml: `
      <form id="ovForm" class="form-grid">
        <div class="field full">
          <label for="ovName">Item Name *</label>
          <input id="ovName" type="text" value="${escapeHtml(existing?.itemName || '')}" ${existing ? 'readonly' : ''} placeholder="e.g., Dried Lavender Bunch" required />
        </div>
        <div class="field">
          <label for="ovUnit">Unit *</label>
          <select id="ovUnit" ${existing ? 'disabled' : ''}>
            ${UNIT_OPTIONS.map((u) => `<option value="${u.value}" ${u.value === (existing?.unit || 'pcs') ? 'selected' : ''}>${escapeHtml(u.label)}</option>`).join('')}
          </select>
        </div>
        <div class="field">
          <label for="ovCategory">Category</label>
          <select id="ovCategory">
            ${OPEX_CATEGORIES.map((c) => `<option value="${escapeHtml(c)}" ${c === (existing?.category || 'Fresh Flowers') ? 'selected' : ''}>${escapeHtml(c)}</option>`).join('')}
          </select>
        </div>
        <div class="field">
          <label for="ovRate">Manual Override Rate (₹ per unit) *</label>
          <input id="ovRate" type="number" step="0.0001" min="0" value="${ov?.overrideRate ?? (existing ? existing.activeRate.toFixed(2) : '')}" required />
        </div>
        <div class="field">
          <label for="ovNote">Note</label>
          <input id="ovNote" type="text" value="${escapeHtml(ov?.note || '')}" placeholder="e.g., Peak season estimate" />
        </div>
      </form>
      ${existing && existing.purchaseCount > 0 ? `<p class="field-hint" style="margin-top:10px;">Logged history: Latest ${formatINRRate(existing.latestRate)} · Weighted Avg ${formatINRRate(existing.weightedAvgRate)}</p>` : ''}
    `,
    footHtml: `
      ${existing && existing.hasOverride ? `<button class="btn btn-danger" id="ovClear" type="button">Clear Override</button>` : ''}
      <button class="btn btn-outline" id="ovCancel" type="button">Cancel</button>
      <button class="btn btn-primary" id="ovSave" type="button">Save Override</button>
    `,
    onMount: () => {
      document.getElementById('ovCancel').addEventListener('click', closeModal);
      const clearBtn = document.getElementById('ovClear');
      if (clearBtn) {
        clearBtn.addEventListener('click', () => {
          delete app.state.catalogOverrides[catalogKey];
          persistState();
          closeModal();
          renderCatalog();
          showToast('Override cleared; reverted to derived OpEx rate.');
        });
      }
      document.getElementById('ovSave').addEventListener('click', () => {
        const name = document.getElementById('ovName').value.trim();
        const unit = existing ? existing.unit : document.getElementById('ovUnit').value;
        const category = document.getElementById('ovCategory').value;
        const rateVal = toNumber(document.getElementById('ovRate').value, NaN);
        const note = document.getElementById('ovNote').value.trim();
        if (!name || !Number.isFinite(rateVal) || rateVal < 0) {
          showToast('Enter a valid item name and rate.', 'error');
          return;
        }
        const key = existing ? existing.key : makeCatalogKey(name, unit);
        app.state.catalogOverrides[key] = {
          itemName: name,
          unit,
          category,
          overrideRate: rateVal,
          note,
          preferredSource: 'override'
        };
        persistState();
        closeModal();
        renderCatalog();
        showToast(`Saved manual override rate for "${name}" (${formatINRRate(rateVal)}/${unit}).`);
      });
    }
  });
}

/* ===========================
 * TAB 3: Product Costing
 * =========================== */
function renderCostingTab() {
  const recipeList = document.getElementById('recipeList');
  const editorContainer = document.getElementById('productEditorContainer');
  document.getElementById('recipeCountLabel').textContent = `${app.state.products.length} saved recipe${app.state.products.length === 1 ? '' : 's'}`;

  if (!app.state.products.length) {
    recipeList.innerHTML = `<div class="empty-inline">No recipes saved yet. Click <strong>+ New Recipe</strong> to build your first bouquet or gift box BOM.</div>`;
    editorContainer.innerHTML = `
      <div class="card empty-state">
        <p>Start by creating a composite product recipe (e.g., <strong>5-Rose Hand Bouquet</strong> or <strong>Festive Gift Hamper</strong>).</p>
        <button id="btnEmptyNewProduct" class="btn btn-primary" type="button">+ Create First Recipe</button>
      </div>
    `;
    document.getElementById('btnEmptyNewProduct').addEventListener('click', createNewProduct);
    return;
  }

  const active = getActiveProduct();
  app.activeProductId = active.id;

  recipeList.innerHTML = app.state.products
    .map((prod) => {
      const c = computeProductCosting(prod);
      return `
        <div class="recipe-card ${prod.id === active.id ? 'active' : ''}" data-select-prod="${escapeHtml(prod.id)}" tabindex="0" role="button">
          <div class="recipe-card-top">
            <span class="recipe-name">${escapeHtml(prod.name)}</span>
            <span class="badge badge-neutral">${escapeHtml(prod.sku || 'SKU')}</span>
          </div>
          <div class="recipe-meta">
            <span>Cost: <strong>${formatINR(c.totalCost)}</strong></span>
            <span>Sell: <strong>${formatINR(c.finalSellingPrice)}</strong></span>
          </div>
          <div class="recipe-meta" style="margin-top:3px;">
            <span>Profit: <strong style="color:${c.netProfit >= 0 ? 'var(--sage)' : 'var(--crimson)'};">${formatINR(c.netProfit)}</strong></span>
            <span>Margin ${formatPercent(c.effectiveMarginPct)}</span>
          </div>
        </div>
      `;
    })
    .join('');

  recipeList.querySelectorAll('[data-select-prod]').forEach((card) => {
    card.addEventListener('click', () => {
      app.activeProductId = card.dataset.selectProd;
      renderCostingTab();
    });
  });

  renderActiveProductEditor(active);
}

function renderActiveProductEditor(product) {
  const catalog = getCatalog();
  const container = document.getElementById('productEditorContainer');
  const pricing = product.pricing || {};
  const addons = product.addons || {};

  container.innerHTML = `
    <div class="costing-split">
      <!-- Left: Recipe Details, BOM Table, Add-ons & Pricing Controls -->
      <div>
        <div class="card">
          <div class="card-header">
            <div>
              <h2 class="card-title" id="activeProdHeading">${escapeHtml(product.name)}</h2>
              <p class="card-subtitle">Edit BOM quantities, sync OpEx rates, or log batch production.</p>
            </div>
            <div class="btn-row">
              <button class="btn btn-sm btn-soft" id="btnSyncThisProduct" type="button">Sync Latest OpEx</button>
              <button class="btn btn-sm btn-outline" id="btnDuplicateProduct" type="button">Duplicate</button>
              <button class="btn btn-sm btn-accent" id="btnRecordBatch" type="button">Record Batch</button>
              <button class="btn btn-sm btn-danger" id="btnDeleteProduct" type="button">Delete</button>
            </div>
          </div>

          <div class="form-grid cols-3" style="margin-bottom: 14px;">
            <div class="field">
              <label for="prodName">Product Name</label>
              <input id="prodName" type="text" value="${escapeHtml(product.name)}" />
            </div>
            <div class="field">
              <label for="prodSku">SKU / Code</label>
              <input id="prodSku" type="text" value="${escapeHtml(product.sku || '')}" placeholder="e.g., TB-BQ-05R" />
            </div>
            <div class="field">
              <label for="prodCategory">Category</label>
              <input id="prodCategory" type="text" value="${escapeHtml(product.category || 'Bouquets')}" placeholder="e.g., Bouquets, Hampers" />
            </div>
            <div class="field full">
              <label for="prodNotes">Crafting / Recipe Notes</label>
              <input id="prodNotes" type="text" value="${escapeHtml(product.notes || '')}" placeholder="Ribbon length, wrapping style, care tag details..." />
            </div>
          </div>

          <div class="divider"></div>

          <!-- BOM Builder -->
          <div class="card-header" style="margin-bottom: 10px;">
            <div>
              <h3 style="margin:0;font-size:15.5px;color:var(--sage-dark);">Bill of Materials (BOM)</h3>
              <p class="card-subtitle">Add items carried forward from your OpEx Item Price Catalog or ad-hoc lines.</p>
            </div>
          </div>

          <div class="filter-bar" style="grid-template-columns: 1.6fr auto auto; margin-bottom: 12px;">
            <select id="bomCatalogPicker" aria-label="Select item from OpEx catalog">
              ${
                catalog.length
                  ? catalog
                      .map(
                        (c) =>
                          `<option value="${escapeHtml(c.key)}">${escapeHtml(c.itemName)} — ${formatINRRate(c.activeRate)}/${escapeHtml(c.unit)} (${c.activeSource})</option>`
                      )
                      .join('')
                  : '<option value="">No OpEx catalog items yet</option>'
              }
            </select>
            <button id="btnAddBomFromCatalog" class="btn btn-sm btn-primary" type="button" ${catalog.length ? '' : 'disabled'}>+ Add from Catalog</button>
            <button id="btnAddBomAdHoc" class="btn btn-sm btn-outline" type="button">+ Ad-hoc Line</button>
          </div>

          <div class="table-wrap">
            <table class="bom-table" style="min-width: 580px;">
              <thead>
                <tr>
                  <th>Material / Line Item</th>
                  <th>Source</th>
                  <th class="num">Qty / Unit</th>
                  <th>Unit</th>
                  <th class="num">Unit Rate (₹)</th>
                  <th class="num">Line Cost (₹)</th>
                  <th class="num"></th>
                </tr>
              </thead>
              <tbody id="bomTableBody">
                ${
                  product.lines.length
                    ? product.lines
                        .map((ln) => {
                          const lineCost = (Number(ln.qty) || 0) * (Number(ln.unitRate) || 0);
                          return `
                            <tr data-line-id="${escapeHtml(ln.id)}">
                              <td>
                                <input type="text" class="bom-name-input" data-field="itemName" value="${escapeHtml(ln.itemName)}" style="width:100%;min-width:140px;" />
                              </td>
                              <td>
                                <span class="badge ${ln.isAdHoc ? 'badge-neutral' : 'badge-opex'}">${ln.isAdHoc ? 'Ad-hoc' : escapeHtml(ln.rateSource || 'catalog')}</span>
                              </td>
                              <td class="num">
                                <input type="number" step="any" min="0" class="bom-qty-input" data-field="qty" value="${ln.qty}" />
                              </td>
                              <td>
                                <select data-field="unit" style="min-width:70px;">
                                  ${UNIT_OPTIONS.map((u) => `<option value="${u.value}" ${u.value === ln.unit ? 'selected' : ''}>${u.value}</option>`).join('')}
                                </select>
                              </td>
                              <td class="num">
                                <input type="number" step="0.0001" min="0" class="bom-rate-input" data-field="unitRate" value="${ln.unitRate}" />
                              </td>
                              <td class="num"><strong class="bom-line-cost">${formatINR(lineCost)}</strong></td>
                              <td class="num">
                                <button class="btn btn-icon btn-danger" data-del-line="${escapeHtml(ln.id)}" type="button" aria-label="Remove line">✕</button>
                              </td>
                            </tr>
                          `;
                        })
                        .join('')
                    : `<tr><td colspan="7" class="empty-state">No materials added yet. Pick an item from the catalog above.</td></tr>`
                }
              </tbody>
            </table>
          </div>
        </div>

        <!-- Add-ons & Pricing Calculator -->
        <div class="card">
          <h3 style="margin:0 0 12px;font-size:15.5px;color:var(--sage-dark);">Add-ons &amp; Pricing Calculator</h3>
          <div class="form-grid cols-3" style="margin-bottom: 14px;">
            <div class="field">
              <label for="addonPackaging">Extra Packaging (₹)</label>
              <input id="addonPackaging" type="number" step="0.01" min="0" value="${addons.packaging || 0}" />
            </div>
            <div class="field">
              <label for="addonLabor">Labor / Crafting (₹)</label>
              <input id="addonLabor" type="number" step="0.01" min="0" value="${addons.labor || 0}" />
            </div>
            <div class="field">
              <label for="addonOverhead">Overhead / Misc (₹)</label>
              <input id="addonOverhead" type="number" step="0.01" min="0" value="${addons.overhead || 0}" />
            </div>
          </div>

          <div class="divider"></div>

          <div class="form-grid cols-3">
            <div class="field">
              <label>Pricing Target Basis</label>
              <div class="seg-toggle" style="width:100%;">
                <button class="seg-btn ${pricing.mode !== 'markup' ? 'active' : ''}" id="btnModeMargin" type="button" style="flex:1;padding:8px 6px;font-size:12.5px;">Gross Margin %</button>
                <button class="seg-btn ${pricing.mode === 'markup' ? 'active' : ''}" id="btnModeMarkup" type="button" style="flex:1;padding:8px 6px;font-size:12.5px;">Markup %</button>
              </div>
              <span class="field-hint">Margin is % of Selling Price; Markup is % added on Cost.</span>
            </div>

            <div class="field">
              <label for="priceTargetPct" id="priceTargetLabel">${pricing.mode === 'markup' ? 'Target Markup on Cost (%)' : 'Target Gross Margin (%)'}</label>
              <input id="priceTargetPct" type="number" step="0.5" min="0" value="${pricing.targetPct ?? 40}" />
            </div>

            <div class="field">
              <label for="pricePlatformPct">Platform / Payment Fee (%)</label>
              <input id="pricePlatformPct" type="number" step="0.1" min="0" max="95" value="${pricing.platformFeePct ?? 0}" />
            </div>

            <div class="field">
              <label for="priceDeliveryFee">Delivery Fee (₹)</label>
              <input id="priceDeliveryFee" type="number" step="1" min="0" value="${pricing.deliveryFee ?? 0}" />
            </div>

            <div class="field full" style="justify-content:center;">
              <label class="checkbox-row">
                <input id="priceIncludeDelivery" type="checkbox" ${pricing.includeDeliveryInPrice ? 'checked' : ''} />
                <span>Include Delivery Fee inside Selling Price (Free-delivery offer). Uncheck if customer pays delivery separately.</span>
              </label>
            </div>
          </div>
        </div>
      </div>

      <!-- Right: Live Sticky Cost Roll-up & Selling Price Summary -->
      <div class="pricing-sticky">
        <div class="pricing-summary" id="pricingSummaryPanel"></div>
      </div>
    </div>
  `;

  updateLivePricingPanel(product);
  bindProductEditorEvents(product);
}

function updateLivePricingPanel(product) {
  const c = computeProductCosting(product);
  const panel = document.getElementById('pricingSummaryPanel');
  if (!panel) return;

  const warningHtml = c.invalidMargin
    ? `<div class="alert-banner critical" style="margin-bottom:10px;padding:9px 11px;font-size:12px;">${escapeHtml(c.validationMessage)}</div>`
    : '';

  panel.innerHTML = `
    <h3>${escapeHtml(product.name)} — Roll-up</h3>
    ${warningHtml}
    <div class="summary-row">
      <span>Direct Materials (COGS)</span>
      <strong>${formatINR(c.directMaterials)}</strong>
    </div>
    <div class="summary-row">
      <span>Packaging + Labor + Overhead</span>
      <strong>${formatINR(c.packaging + c.labor + c.overhead)}</strong>
    </div>
    <div class="summary-row" style="font-weight:700;border-bottom-color:rgba(250,246,241,0.3);">
      <span>Total Cost of Goods</span>
      <strong>${formatINR(c.totalCost)}</strong>
    </div>
    <div class="summary-row">
      <span>Product Price (${c.includeDeliveryInPrice ? 'incl. delivery' : 'ex-delivery'})</span>
      <strong>${formatINR(c.productSellingPrice)}</strong>
    </div>
    <div class="summary-row">
      <span>Platform / Payment Fee (${formatNumber(c.platformFeePct)}%)</span>
      <strong>${formatINR(c.platformFeeAmount)}</strong>
    </div>
    <div class="summary-row">
      <span>Delivery Fee (${c.includeDeliveryInPrice ? 'absorbed' : 'customer-paid'})</span>
      <strong>${formatINR(c.deliveryFee)}</strong>
    </div>
    <div class="summary-row total">
      <span>Final Selling Price</span>
      <span>${formatINR(c.finalSellingPrice)}</span>
    </div>
    <div class="summary-row profit">
      <span>Net Profit per Unit</span>
      <strong style="font-size:18px;color:${c.netProfit >= 0 ? '#D8F2DF' : '#FFD1D3'};">${formatINR(c.netProfit)}</strong>
    </div>
    <div class="summary-metrics">
      <div class="metric-tile">
        <small>Effective Gross Margin</small>
        <strong>${formatPercent(c.effectiveMarginPct)}</strong>
      </div>
      <div class="metric-tile">
        <small>Effective Markup on Cost</small>
        <strong>${formatPercent(c.effectiveMarkupPct)}</strong>
      </div>
    </div>
    <p style="font-size:11.5px;color:rgba(250,246,241,0.72);margin:12px 0 0;line-height:1.4;">
      ${c.includeDeliveryInPrice
        ? 'All-in pricing: free delivery for customer; net profit already deducts delivery &amp; platform fees.'
        : `Checkout total = Product Price ${formatINR(c.productSellingPrice)} + Delivery ${formatINR(c.deliveryFee)}. Effective margin on all-in total: ${formatPercent(c.allInMarginPct)}.`}
    </p>
  `;

  // Also refresh matching sidebar card subtly
  const card = document.querySelector(`.recipe-card[data-select-prod="${product.id}"]`);
  if (card) {
    card.querySelector('.recipe-name').textContent = product.name;
    const metas = card.querySelectorAll('.recipe-meta');
    if (metas[0]) {
      metas[0].innerHTML = `<span>Cost: <strong>${formatINR(c.totalCost)}</strong></span><span>Sell: <strong>${formatINR(c.finalSellingPrice)}</strong></span>`;
    }
    if (metas[1]) {
      metas[1].innerHTML = `<span>Profit: <strong style="color:${c.netProfit >= 0 ? 'var(--sage)' : 'var(--crimson)'};">${formatINR(c.netProfit)}</strong></span><span>Margin ${formatPercent(c.effectiveMarginPct)}</span>`;
    }
  }
}

function bindProductEditorEvents(product) {
  const touchProduct = () => {
    product.updatedAt = new Date().toISOString();
    persistState();
    updateLivePricingPanel(product);
  };

  document.getElementById('prodName').addEventListener('input', (e) => {
    product.name = e.target.value;
    document.getElementById('activeProdHeading').textContent = product.name || 'Untitled Product';
    touchProduct();
  });
  document.getElementById('prodSku').addEventListener('input', (e) => {
    product.sku = e.target.value;
    touchProduct();
  });
  document.getElementById('prodCategory').addEventListener('input', (e) => {
    product.category = e.target.value;
    touchProduct();
  });
  document.getElementById('prodNotes').addEventListener('input', (e) => {
    product.notes = e.target.value;
    touchProduct();
  });

  // Add-ons
  document.getElementById('addonPackaging').addEventListener('input', (e) => {
    product.addons.packaging = Math.max(0, toNumber(e.target.value, 0));
    touchProduct();
  });
  document.getElementById('addonLabor').addEventListener('input', (e) => {
    product.addons.labor = Math.max(0, toNumber(e.target.value, 0));
    touchProduct();
  });
  document.getElementById('addonOverhead').addEventListener('input', (e) => {
    product.addons.overhead = Math.max(0, toNumber(e.target.value, 0));
    touchProduct();
  });

  // Pricing mode toggle
  document.getElementById('btnModeMargin').addEventListener('click', () => {
    product.pricing.mode = 'margin';
    document.getElementById('btnModeMargin').classList.add('active');
    document.getElementById('btnModeMarkup').classList.remove('active');
    document.getElementById('priceTargetLabel').textContent = 'Target Gross Margin (%)';
    touchProduct();
  });
  document.getElementById('btnModeMarkup').addEventListener('click', () => {
    product.pricing.mode = 'markup';
    document.getElementById('btnModeMarkup').classList.add('active');
    document.getElementById('btnModeMargin').classList.remove('active');
    document.getElementById('priceTargetLabel').textContent = 'Target Markup on Cost (%)';
    touchProduct();
  });

  document.getElementById('priceTargetPct').addEventListener('input', (e) => {
    product.pricing.targetPct = Math.max(0, toNumber(e.target.value, 0));
    touchProduct();
  });
  document.getElementById('pricePlatformPct').addEventListener('input', (e) => {
    product.pricing.platformFeePct = Math.max(0, Math.min(95, toNumber(e.target.value, 0)));
    touchProduct();
  });
  document.getElementById('priceDeliveryFee').addEventListener('input', (e) => {
    product.pricing.deliveryFee = Math.max(0, toNumber(e.target.value, 0));
    touchProduct();
  });
  document.getElementById('priceIncludeDelivery').addEventListener('change', (e) => {
    product.pricing.includeDeliveryInPrice = e.target.checked;
    touchProduct();
  });

  // Add BOM lines
  document.getElementById('btnAddBomFromCatalog').addEventListener('click', () => {
    const key = document.getElementById('bomCatalogPicker').value;
    const cat = getCatalogMap(getCatalog()).get(key);
    if (!cat) return;
    product.lines.push({
      id: createId('line'),
      catalogKey: cat.key,
      itemName: cat.itemName,
      unit: cat.unit,
      qty: 1,
      unitRate: Number(cat.activeRate.toFixed(4)),
      rateSource: cat.activeSource,
      isAdHoc: false
    });
    persistState();
    renderCostingTab();
  });

  document.getElementById('btnAddBomAdHoc').addEventListener('click', () => {
    product.lines.push({
      id: createId('line'),
      catalogKey: '',
      itemName: 'Custom Material',
      unit: 'pcs',
      qty: 1,
      unitRate: 0,
      rateSource: 'adhoc',
      isAdHoc: true
    });
    persistState();
    renderCostingTab();
  });

  // Live BOM edits
  document.querySelectorAll('#bomTableBody tr[data-line-id]').forEach((row) => {
    const lineId = row.dataset.lineId;
    const line = product.lines.find((l) => l.id === lineId);
    if (!line) return;

    row.querySelectorAll('[data-field]').forEach((input) => {
      const evName = input.tagName === 'SELECT' ? 'change' : 'input';
      input.addEventListener(evName, (e) => {
        const field = input.dataset.field;
        if (field === 'qty') line.qty = Math.max(0, toNumber(e.target.value, 0));
        else if (field === 'unitRate') {
          line.unitRate = Math.max(0, toNumber(e.target.value, 0));
          if (!line.isAdHoc) line.rateSource = 'manual';
        } else if (field === 'unit') line.unit = e.target.value;
        else if (field === 'itemName') line.itemName = e.target.value;

        const costCell = row.querySelector('.bom-line-cost');
        if (costCell) costCell.textContent = formatINR((line.qty || 0) * (line.unitRate || 0));
        touchProduct();
      });
    });

    const delBtn = row.querySelector('[data-del-line]');
    if (delBtn) {
      delBtn.addEventListener('click', () => {
        product.lines = product.lines.filter((l) => l.id !== lineId);
        persistState();
        renderCostingTab();
      });
    }
  });

  // Product actions
  document.getElementById('btnSyncThisProduct').addEventListener('click', () => {
    const catMap = getCatalogMap(getCatalog());
    const { product: updated, updatedCount } = syncProductRates(product, catMap, 'active');
    const idx = app.state.products.findIndex((p) => p.id === product.id);
    if (idx >= 0) app.state.products[idx] = updated;
    persistState();
    renderCostingTab();
    showToast(updatedCount > 0 ? `Synced ${updatedCount} BOM line rate${updatedCount === 1 ? '' : 's'} from OpEx catalog.` : 'All BOM rates are already up to date.');
  });

  document.getElementById('btnDuplicateProduct').addEventListener('click', () => {
    const clone = JSON.parse(JSON.stringify(product));
    clone.id = createId('prod');
    clone.name = `${product.name} (Copy)`;
    clone.sku = product.sku ? `${product.sku}-COPY` : '';
    clone.lines = clone.lines.map((l) => ({ ...l, id: createId('line') }));
    clone.createdAt = new Date().toISOString();
    clone.updatedAt = clone.createdAt;
    app.state.products.push(clone);
    app.activeProductId = clone.id;
    persistState();
    renderCostingTab();
    showToast(`Duplicated "${product.name}".`);
  });

  document.getElementById('btnDeleteProduct').addEventListener('click', () => {
    openModal({
      title: 'Delete Product Recipe?',
      bodyHtml: `<p>Delete <strong>${escapeHtml(product.name)}</strong>? Your OpEx ledger transactions will not be affected.</p>`,
      footHtml: `
        <button class="btn btn-outline" id="dpCancel" type="button">Cancel</button>
        <button class="btn btn-danger" id="dpConfirm" type="button">Delete Recipe</button>
      `,
      onMount: () => {
        document.getElementById('dpCancel').addEventListener('click', closeModal);
        document.getElementById('dpConfirm').addEventListener('click', () => {
          app.state.products = app.state.products.filter((p) => p.id !== product.id);
          app.activeProductId = app.state.products[0]?.id || null;
          persistState();
          closeModal();
          renderCostingTab();
          showToast(`Deleted recipe "${product.name}".`);
        });
      }
    });
  });

  document.getElementById('btnRecordBatch').addEventListener('click', () => openBatchProductionModal(product));
}

function createNewProduct() {
  const catalog = getCatalog();
  const lines = catalog.slice(0, 1).map((c) => ({
    id: createId('line'),
    catalogKey: c.key,
    itemName: c.itemName,
    unit: c.unit,
    qty: 1,
    unitRate: Number(c.activeRate.toFixed(4)),
    rateSource: c.activeSource,
    isAdHoc: false
  }));
  const nowIso = new Date().toISOString();
  const newProd = {
    id: createId('prod'),
    name: 'New Floral Creation',
    sku: `TB-${String(app.state.products.length + 1).padStart(3, '0')}`,
    category: 'Bouquets',
    notes: '',
    lines,
    addons: { packaging: 20, labor: 50, overhead: 10 },
    pricing: {
      mode: app.state.settings.defaultMarginMode || 'margin',
      targetPct: app.state.settings.defaultTargetPct ?? 40,
      deliveryFee: app.state.settings.defaultDeliveryFee ?? 60,
      includeDeliveryInPrice: false,
      platformFeePct: app.state.settings.defaultPlatformFeePct ?? 2
    },
    createdAt: nowIso,
    updatedAt: nowIso
  };
  app.state.products.push(newProd);
  app.activeProductId = newProd.id;
  persistState();
  renderCostingTab();
  showToast('Created new product recipe.');
}

function syncAllProductsGlobal() {
  const catMap = getCatalogMap(getCatalog());
  let totalUpdatedLines = 0;
  let updatedRecipes = 0;
  app.state.products = app.state.products.map((prod) => {
    const res = syncProductRates(prod, catMap, 'active');
    if (res.updatedCount > 0) {
      totalUpdatedLines += res.updatedCount;
      updatedRecipes += 1;
    }
    return res.product;
  });
  persistState();
  if (app.activeTab === 'costing') renderCostingTab();
  showToast(
    totalUpdatedLines > 0
      ? `Synced ${totalUpdatedLines} BOM line${totalUpdatedLines === 1 ? '' : 's'} across ${updatedRecipes} recipe${updatedRecipes === 1 ? '' : 's'}.`
      : 'All product recipes already match your latest OpEx catalog rates.'
  );
}

function openBatchProductionModal(product) {
  const c = computeProductCosting(product);
  openModal({
    title: `Record Batch Production`,
    bodyHtml: `
      <p class="card-subtitle" style="margin-bottom:12px;">Deduct production cost for <strong>${escapeHtml(product.name)}</strong> directly from a budget pool. Batch entries stay separated from raw material catalog unit rates.</p>
      <form id="batchForm" class="form-grid">
        <div class="field">
          <label for="batchQty">Units Produced *</label>
          <input id="batchQty" type="number" min="1" step="1" value="5" required />
        </div>
        <div class="field">
          <label for="batchPool">Deduct From Pool *</label>
          <select id="batchPool">
            ${app.state.pools.map((p) => `<option value="${escapeHtml(p.id)}" ${p.id === app.state.settings.activePoolId ? 'selected' : ''}>${escapeHtml(p.name)}</option>`).join('')}
          </select>
        </div>
        <div class="field">
          <label for="batchBasis">Cost Basis per Unit</label>
          <select id="batchBasis">
            <option value="total">Total Cost of Goods (${formatINR(c.totalCost)}/unit)</option>
            <option value="direct">Direct Materials COGS only (${formatINR(c.directMaterials)}/unit)</option>
          </select>
        </div>
        <div class="field">
          <label for="batchDate">Production Date</label>
          <input id="batchDate" type="date" value="${todayISO()}" />
        </div>
        <div class="field full">
          <label for="batchNotes">Order / Event Note</label>
          <input id="batchNotes" type="text" placeholder="e.g., Weekend pop-up stall batch" />
        </div>
      </form>
      <div id="batchPreview" class="preview-box" style="margin-top:12px;"></div>
    `,
    footHtml: `
      <button class="btn btn-outline" id="bpCancel" type="button">Cancel</button>
      <button class="btn btn-accent" id="bpConfirm" type="button">Log Batch Deduction</button>
    `,
    onMount: () => {
      const updatePreview = () => {
        const qty = Math.max(1, toNumber(document.getElementById('batchQty').value, 1));
        const basis = document.getElementById('batchBasis').value;
        const unitCost = basis === 'direct' ? c.directMaterials : c.totalCost;
        const total = qty * unitCost;
        const estRevenue = qty * c.productSellingPrice;
        const estProfit = qty * c.netProfit;
        document.getElementById('batchPreview').innerHTML = `
          <div class="preview-item"><small>Pool Deduction</small><strong>${formatINR(total)}</strong></div>
          <div class="preview-item"><small>Est. Product Revenue</small><strong>${formatINR(estRevenue)}</strong></div>
          <div class="preview-item"><small>Est. Net Profit</small><strong>${formatINR(estProfit)}</strong></div>
        `;
      };
      updatePreview();
      document.getElementById('batchQty').addEventListener('input', updatePreview);
      document.getElementById('batchBasis').addEventListener('change', updatePreview);
      document.getElementById('bpCancel').addEventListener('click', closeModal);
      document.getElementById('bpConfirm').addEventListener('click', () => {
        const qty = Math.max(1, toNumber(document.getElementById('batchQty').value, 1));
        const poolId = document.getElementById('batchPool').value;
        const basis = document.getElementById('batchBasis').value;
        const date = document.getElementById('batchDate').value || todayISO();
        const extraNote = document.getElementById('batchNotes').value.trim();
        const unitCost = basis === 'direct' ? c.directMaterials : c.totalCost;
        const total = Number((qty * unitCost).toFixed(2));
        const nowIso = new Date().toISOString();

        app.state.transactions.push({
          id: createId('tx'),
          type: 'opex',
          isBatchProduction: true,
          productId: product.id,
          poolId,
          date,
          category: 'Batch Production',
          itemName: `Batch: ${product.name}`,
          quantity: qty,
          unitSize: 1,
          unit: 'pcs',
          totalAmount: total,
          paymentMode: 'Internal Allocation',
          vendor: 'Thoma BLOOMS Studio',
          notes: `${basis === 'direct' ? 'Direct COGS' : 'Total COGS incl. add-ons'} (${formatINR(unitCost)}/unit)${extraNote ? ` — ${extraNote}` : ''}`,
          createdAt: nowIso,
          updatedAt: nowIso
        });
        app.state.settings.activePoolId = poolId;
        persistState();
        closeModal();
        renderDashboard();
        showToast(`Logged batch of ${qty} × "${product.name}" (${formatINR(total)} deducted).`);
      });
    }
  });
}

/* ===========================
 * TAB 4: Orders
 * =========================== */
function populateOrderSuggestions() {
  const dl = document.getElementById('orderProductSuggestions');
  if (!dl) return;
  dl.innerHTML = app.state.products
    .map((p) => `<option value="${escapeHtml(p.name)}"></option>`)
    .join('');
}

function resetOrderForm() {
  if (!Array.isArray(app.state.orders)) app.state.orders = [];
  document.getElementById('ordEditId').value = '';
  document.getElementById('orderFormTitle').textContent = 'New Customer Order';
  document.getElementById('btnSubmitOrder').textContent = 'Save Order';
  document.getElementById('btnCancelEditOrder').classList.add('hidden');
  document.getElementById('ordUniqueId').value = generateNextOrderId(app.state.orders);
  document.getElementById('ordCustomerName').value = '';
  document.getElementById('ordCustomerPhone').value = '';
  document.getElementById('ordStatus').value = 'Open';
  document.getElementById('ordItemSummary').value = '';
  document.getElementById('ordAmount').value = '';
  document.getElementById('ordEffortsCost').value = '';
  document.getElementById('ordShippingCost').value = '';
  document.getElementById('ordOrderDate').value = todayISO();
  document.getElementById('ordDeliveryDate').value = '';
  document.getElementById('ordCustomerLocation').value = '';
  document.getElementById('ordNotes').value = '';
  populateOrderSuggestions();
}

function renderOrdersTab() {
  if (!Array.isArray(app.state.orders)) app.state.orders = [];
  populateOrderSuggestions();
  if (!document.getElementById('ordEditId').value && !document.getElementById('ordUniqueId').value) {
    document.getElementById('ordUniqueId').value = generateNextOrderId(app.state.orders);
  }
  if (!document.getElementById('ordOrderDate').value) {
    document.getElementById('ordOrderDate').value = todayISO();
  }

  const stats = computeOrderStats(app.state.orders);
  const kpiStrip = document.getElementById('orderKpiStrip');
  kpiStrip.innerHTML = `
    <button class="kpi-card hero order-kpi-btn" data-ord-kpi="all" type="button">
      <span class="kpi-label">Total Orders</span>
      <span class="kpi-value">${stats.total}</span>
      <span class="kpi-meta">${stats.totalValue > 0 ? `${formatINR(stats.totalValue)} logged value` : 'All tracked orders'}</span>
    </button>
    <button class="kpi-card order-kpi-btn" data-ord-kpi="Open" type="button">
      <span class="kpi-label">Open</span>
      <span class="kpi-value" style="color:var(--peony-dark);">${stats.open}</span>
      <span class="kpi-meta">New / pending start</span>
    </button>
    <button class="kpi-card order-kpi-btn" data-ord-kpi="In Progress" type="button">
      <span class="kpi-label">In Progress</span>
      <span class="kpi-value" style="color:#8A5F14;">${stats.inProgress}</span>
      <span class="kpi-meta">Preparing / out for delivery</span>
    </button>
    <button class="kpi-card order-kpi-btn" data-ord-kpi="Closed" type="button">
      <span class="kpi-label">Closed</span>
      <span class="kpi-value" style="color:var(--sage);">${stats.closed}</span>
      <span class="kpi-meta">${stats.openValue > 0 ? `${formatINR(stats.openValue)} still active` : 'Completed orders'}</span>
    </button>
  `;

  kpiStrip.querySelectorAll('[data-ord-kpi]').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.getElementById('orderFilterStatus').value = btn.dataset.ordKpi;
      renderOrdersTable();
    });
  });

  renderOrdersTable();
}

function renderOrdersTable() {
  const orders = Array.isArray(app.state.orders) ? app.state.orders : [];
  const q = (document.getElementById('orderSearch').value || '').trim().toLowerCase();
  const statusFilter = document.getElementById('orderFilterStatus').value || 'all';

  const filtered = [...orders]
    .filter((o) => {
      if (statusFilter !== 'all' && o.status !== statusFilter) return false;
      if (q) {
        const hay = `${o.orderId} ${o.customerName} ${o.customerPhone} ${o.customerLocation} ${o.itemSummary || ''} ${o.notes || ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    })
    .sort((a, b) => {
      const d = String(b.orderDate || b.createdAt).localeCompare(String(a.orderDate || a.createdAt));
      if (d !== 0) return d;
      return String(b.createdAt || '').localeCompare(String(a.createdAt || ''));
    });

  const filteredValue = filtered.reduce((s, o) => s + (Number(o.amount) || 0), 0);
  document.getElementById('ordersSummaryLine').innerHTML =
    `Showing <strong>${filtered.length}</strong> order${filtered.length === 1 ? '' : 's'}${filteredValue > 0 ? ` totaling <strong>${formatINR(filteredValue)}</strong>` : ''}.`;

  const wrap = document.getElementById('ordersTableWrap');
  if (!filtered.length) {
    wrap.innerHTML = `<div class="empty-state">No orders match the current filters. Add your first customer order above.</div>`;
    return;
  }

  wrap.innerHTML = `
    <table>
      <thead>
        <tr>
          <th>Order ID</th>
          <th>Customer</th>
          <th>Location / Address</th>
          <th>Item / Value</th>
          <th>Status</th>
          <th class="num">Actions</th>
        </tr>
      </thead>
      <tbody>
        ${filtered
          .map((o) => {
            const telHref = normalizePhoneForTel(o.customerPhone);
            const statusClass =
              o.status === 'Closed' ? 'status-closed' : o.status === 'In Progress' ? 'status-progress' : 'status-open';
            return `
              <tr>
                <td style="white-space:nowrap;">
                  <strong>${escapeHtml(o.orderId)}</strong>
                  <div class="meta-note">${o.orderDate ? formatDate(o.orderDate) : '—'}${o.deliveryDate ? ` · Due ${formatDate(o.deliveryDate)}` : ''}</div>
                </td>
                <td style="white-space:nowrap;">
                  <strong>${escapeHtml(o.customerName)}</strong>
                  <div class="meta-note">
                    ${telHref ? `<a href="tel:${escapeHtml(telHref)}" class="phone-link">${escapeHtml(o.customerPhone)}</a>` : escapeHtml(o.customerPhone || '—')}
                  </div>
                </td>
                <td style="min-width:170px;">
                  <div>${escapeHtml(o.customerLocation)}</div>
                  ${o.notes ? `<div class="meta-note">${escapeHtml(o.notes)}</div>` : ''}
                </td>
                <td style="white-space:nowrap;">
                  <div>${escapeHtml(o.itemSummary || '—')}</div>
                  <div class="meta-note">${Number(o.amount) > 0 ? `<strong>${formatINR(o.amount)}</strong>` : 'Amount not set'}</div>
                  ${
                    Number(o.effortsCost) > 0 || Number(o.shippingCost) > 0
                      ? `<div class="meta-note">Efforts ${formatINR(o.effortsCost || 0)} · Ship ${formatINR(o.shippingCost || 0)}</div>`
                      : ''
                  }
                </td>
                <td>
                  <select class="status-select ${statusClass}" data-ord-status-id="${escapeHtml(o.id)}" aria-label="Status for ${escapeHtml(o.orderId)}">
                    ${ORDER_STATUSES.map((st) => `<option value="${st}" ${o.status === st ? 'selected' : ''}>${st}</option>`).join('')}
                  </select>
                </td>
                <td class="num">
                  <div class="row-actions">
                    <button class="btn btn-sm btn-outline" data-edit-ord="${escapeHtml(o.id)}" type="button">Edit</button>
                    <button class="btn btn-sm btn-danger" data-del-ord="${escapeHtml(o.id)}" type="button">Delete</button>
                  </div>
                </td>
              </tr>
            `;
          })
          .join('')}
      </tbody>
    </table>
  `;

  wrap.querySelectorAll('[data-ord-status-id]').forEach((sel) => {
    sel.addEventListener('change', (e) => {
      const target = app.state.orders.find((o) => o.id === sel.dataset.ordStatusId);
      if (!target) return;
      target.status = e.target.value;
      target.updatedAt = new Date().toISOString();
      persistState();
      renderOrdersTab();
      showToast(`Order ${target.orderId} marked "${target.status}".`);
    });
  });

  wrap.querySelectorAll('[data-edit-ord]').forEach((btn) => {
    btn.addEventListener('click', () => startEditOrder(btn.dataset.editOrd));
  });

  wrap.querySelectorAll('[data-del-ord]').forEach((btn) => {
    btn.addEventListener('click', () => confirmDeleteOrder(btn.dataset.delOrd));
  });
}

function startEditOrder(recordId) {
  const order = (app.state.orders || []).find((o) => o.id === recordId);
  if (!order) return;
  document.getElementById('ordEditId').value = order.id;
  document.getElementById('orderFormTitle').textContent = `Edit Order — ${order.orderId}`;
  document.getElementById('btnSubmitOrder').textContent = 'Update Order';
  document.getElementById('btnCancelEditOrder').classList.remove('hidden');
  document.getElementById('ordUniqueId').value = order.orderId;
  document.getElementById('ordCustomerName').value = order.customerName;
  document.getElementById('ordCustomerPhone').value = order.customerPhone;
  document.getElementById('ordStatus').value = order.status;
  document.getElementById('ordItemSummary').value = order.itemSummary || '';
  document.getElementById('ordAmount').value = Number(order.amount) > 0 ? order.amount : '';
  document.getElementById('ordEffortsCost').value = Number(order.effortsCost) > 0 ? order.effortsCost : '';
  document.getElementById('ordShippingCost').value = Number(order.shippingCost) > 0 ? order.shippingCost : '';
  document.getElementById('ordOrderDate').value = order.orderDate || todayISO();
  document.getElementById('ordDeliveryDate').value = order.deliveryDate || '';
  document.getElementById('ordCustomerLocation').value = order.customerLocation;
  document.getElementById('ordNotes').value = order.notes || '';
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

function handleOrderSubmit(e) {
  e.preventDefault();
  if (!Array.isArray(app.state.orders)) app.state.orders = [];

  const editId = document.getElementById('ordEditId').value;
  const orderId = document.getElementById('ordUniqueId').value.trim();
  const customerName = document.getElementById('ordCustomerName').value.trim();
  const customerPhone = document.getElementById('ordCustomerPhone').value.trim();
  const customerLocation = document.getElementById('ordCustomerLocation').value.trim();
  const status = document.getElementById('ordStatus').value || 'Open';
  const itemSummary = document.getElementById('ordItemSummary').value.trim();
  const amount = Math.max(0, toNumber(document.getElementById('ordAmount').value, 0));
  const effortsCost = Math.max(0, toNumber(document.getElementById('ordEffortsCost').value, 0));
  const shippingCost = Math.max(0, toNumber(document.getElementById('ordShippingCost').value, 0));
  const orderDate = document.getElementById('ordOrderDate').value || todayISO();
  const deliveryDate = document.getElementById('ordDeliveryDate').value || '';
  const notes = document.getElementById('ordNotes').value.trim();

  if (!orderId || !customerName || !customerPhone || !customerLocation) {
    showToast('Please fill Order ID, Customer Name, Number, and Location.', 'error');
    return;
  }

  if (isOrderIdDuplicate(app.state.orders, orderId, editId)) {
    showToast(`Order ID "${orderId}" already exists. Use a unique ID.`, 'error');
    return;
  }

  const nowIso = new Date().toISOString();
  if (editId) {
    const idx = app.state.orders.findIndex((o) => o.id === editId);
    if (idx >= 0) {
      app.state.orders[idx] = {
        ...app.state.orders[idx],
        orderId,
        customerName,
        customerPhone,
        customerLocation,
        status,
        itemSummary,
        amount,
        effortsCost,
        shippingCost,
        orderDate,
        deliveryDate,
        notes,
        updatedAt: nowIso
      };
      showToast(`Updated order ${orderId}.`);
    }
  } else {
    app.state.orders.push({
      id: createId('ord'),
      orderId,
      customerName,
      customerPhone,
      customerLocation,
      status,
      itemSummary,
      amount,
      effortsCost,
      shippingCost,
      orderDate,
      deliveryDate,
      notes,
      createdAt: nowIso,
      updatedAt: nowIso
    });
    showToast(`Saved order ${orderId} (${customerName}).`);
  }

  persistState();
  resetOrderForm();
  renderOrdersTab();
}

function confirmDeleteOrder(recordId) {
  const order = (app.state.orders || []).find((o) => o.id === recordId);
  if (!order) return;
  openModal({
    title: 'Delete Order?',
    bodyHtml: `<p>Remove order <strong>${escapeHtml(order.orderId)}</strong> for <strong>${escapeHtml(order.customerName)}</strong>?</p>`,
    footHtml: `
      <button class="btn btn-outline" id="doCancel" type="button">Cancel</button>
      <button class="btn btn-danger" id="doConfirm" type="button">Delete Order</button>
    `,
    onMount: () => {
      document.getElementById('doCancel').addEventListener('click', closeModal);
      document.getElementById('doConfirm').addEventListener('click', () => {
        app.state.orders = app.state.orders.filter((o) => o.id !== recordId);
        if (document.getElementById('ordEditId').value === recordId) resetOrderForm();
        persistState();
        closeModal();
        renderOrdersTab();
        showToast(`Deleted order ${order.orderId}.`);
      });
    }
  });
}

/* ===========================
 * TAB 5: Profit & Loss (P&L)
 * =========================== */
function getPnLFilterState() {
  const salesBasis = document.getElementById('pnlSalesBasis').value || 'closed';
  const period = document.getElementById('pnlPeriod').value || 'all';
  const poolId = document.getElementById('pnlPoolFilter').value || 'all';
  const today = todayISO();

  let startDate = '';
  let endDate = '';
  let periodLabel = 'All Time';

  if (period === 'this_month') {
    startDate = `${today.slice(0, 7)}-01`;
    endDate = today;
    periodLabel = `This Month (${formatDate(startDate)} – ${formatDate(endDate)})`;
  } else if (period === 'last_30') {
    startDate = addDaysISO(today, -29);
    endDate = today;
    periodLabel = `Last 30 Days (${formatDate(startDate)} – ${formatDate(endDate)})`;
  } else if (period === 'custom') {
    startDate = document.getElementById('pnlStartDate').value || '';
    endDate = document.getElementById('pnlEndDate').value || '';
    periodLabel = `Custom (${startDate ? formatDate(startDate) : 'Start'} – ${endDate ? formatDate(endDate) : 'Today'})`;
  }

  return { salesBasis, period, poolId, startDate, endDate, periodLabel };
}

function populatePnLPoolFilter() {
  const sel = document.getElementById('pnlPoolFilter');
  if (!sel) return;
  const current = sel.value || 'all';
  sel.innerHTML =
    '<option value="all">Expenses: All Pools</option>' +
    app.state.pools.map((p) => `<option value="${escapeHtml(p.id)}">${escapeHtml(p.name)}</option>`).join('');
  if (app.state.pools.some((p) => p.id === current)) sel.value = current;
}

function renderPnLTab() {
  populatePnLPoolFilter();
  const { salesBasis, period, poolId, startDate, endDate, periodLabel } = getPnLFilterState();
  document.getElementById('pnlCustomDates').classList.toggle('hidden', period !== 'custom');

  const pnl = computePnL({
    orders: app.state.orders || [],
    transactions: app.state.transactions || [],
    salesBasis,
    startDate,
    endDate,
    poolId
  });

  const basisLabel =
    salesBasis === 'closed'
      ? 'Closed Orders'
      : salesBasis === 'active_and_closed'
      ? 'Closed + In Progress Orders'
      : 'All Orders (Projected)';

  const opLoss = pnl.operatingProfit < 0;
  const cashLoss = pnl.netCashAfterCapex < 0;

  document.getElementById('pnlKpiStrip').innerHTML = `
    <div class="kpi-card hero">
      <span class="kpi-label">Total Sales (${basisLabel})</span>
      <span class="kpi-value">${formatINR(pnl.revenue)}</span>
      <span class="kpi-meta">${pnl.orderCount} order${pnl.orderCount === 1 ? '' : 's'} included</span>
    </div>
    <div class="kpi-card">
      <span class="kpi-label">Total Operating Costs</span>
      <span class="kpi-value">${formatINR(pnl.totalOperatingCosts)}</span>
      <span class="kpi-meta">Raw + Efforts + Shipping</span>
    </div>
    <div class="kpi-card">
      <span class="kpi-label">Operating Profit / (Loss)</span>
      <span class="kpi-value ${opLoss ? 'negative' : ''}">${formatINR(pnl.operatingProfit)}</span>
      <span class="kpi-meta">${pnl.revenue > 0 ? `${formatPercent(pnl.operatingMarginPct)} net margin` : 'Before CapEx'}</span>
    </div>
    <div class="kpi-card">
      <span class="kpi-label">Cash Flow after CapEx</span>
      <span class="kpi-value ${cashLoss ? 'negative' : ''}">${formatINR(pnl.netCashAfterCapex)}</span>
      <span class="kpi-meta">CapEx outflow: ${formatINR(pnl.capexOutflow)}</span>
    </div>
  `;

  document.getElementById('pnlStatementSubtitle').textContent = `${basisLabel} · ${periodLabel}`;

  document.getElementById('pnlStatementTable').innerHTML = `
    <table class="pnl-table">
      <thead>
        <tr>
          <th>Line Item</th>
          <th class="num">Amount (₹)</th>
        </tr>
      </thead>
      <tbody>
        <tr>
          <td><strong>Sales (Revenue)</strong><div class="meta-note">${pnl.orderCount} order${pnl.orderCount === 1 ? '' : 's'} · ${basisLabel}</div></td>
          <td class="num"><strong>${formatINR(pnl.revenue)}</strong></td>
        </tr>
        <tr>
          <td>− Raw Materials<div class="meta-note">Flowers, fillers, wraps, ribbons, boxes, cards</div></td>
          <td class="num">${formatINR(pnl.rawMaterials)}</td>
        </tr>
        <tr>
          <td>− Preparation / Efforts</td>
          <td class="num"><strong>${formatINR(pnl.totalPreparation)}</strong></td>
        </tr>
        <tr class="pnl-row-sub">
          <td>OpEx Studio / Prep Expenses</td>
          <td class="num">${formatINR(pnl.prepFromExpenses)}</td>
        </tr>
        <tr class="pnl-row-sub">
          <td>Order Efforts Cost (Orders tab)</td>
          <td class="num">${formatINR(pnl.prepFromOrders)}</td>
        </tr>
        <tr>
          <td>− Shipping / Delivery</td>
          <td class="num"><strong>${formatINR(pnl.totalShipping)}</strong></td>
        </tr>
        <tr class="pnl-row-sub">
          <td>OpEx Delivery &amp; Logistics Expenses</td>
          <td class="num">${formatINR(pnl.shippingFromExpenses)}</td>
        </tr>
        <tr class="pnl-row-sub">
          <td>Order Shipping Cost (Orders tab)</td>
          <td class="num">${formatINR(pnl.shippingFromOrders)}</td>
        </tr>
        <tr class="pnl-row-total">
          <td>Total Operating Costs</td>
          <td class="num">${formatINR(pnl.totalOperatingCosts)}</td>
        </tr>
        <tr class="pnl-row-highlight ${opLoss ? 'loss' : ''}">
          <td>Operating Net ${opLoss ? 'Loss' : 'Profit'} <small style="font-weight:500;opacity:0.86;">(${formatPercent(pnl.operatingMarginPct)})</small></td>
          <td class="num">${formatINR(pnl.operatingProfit)}</td>
        </tr>
        <tr class="pnl-row-capex">
          <td>− CapEx Outflow (below the line)<div class="meta-note" style="color:inherit;opacity:0.8;">Tools, buckets, equipment (${pnl.capexTxCount} entr${pnl.capexTxCount === 1 ? 'y' : 'ies'})</div></td>
          <td class="num">${formatINR(pnl.capexOutflow)}</td>
        </tr>
        <tr class="pnl-row-total">
          <td>Net Cash Flow after CapEx</td>
          <td class="num" style="color:${cashLoss ? 'var(--crimson)' : 'var(--sage-dark)'};">${formatINR(pnl.netCashAfterCapex)}</td>
        </tr>
      </tbody>
    </table>
  `;

  document.getElementById('pnlBarsContainer').innerHTML = renderPnLBarsHTML(pnl);
  document.getElementById('pnlNotesBox').innerHTML =
    `<strong>Note:</strong> Orders are matched by <em>Delivery Date</em> (or Order Date if blank). If you filter Expenses by a specific Pool, Sales still reflect matching Orders across all pools.` +
    ` Avoid logging the same shipping or effort charge in both <strong>Orders</strong> and <strong>Expenses</strong> so it isn't counted twice.`;

  const renderBucketCard = (title, list, total) => `
    <div class="info-tile">
      <small>${escapeHtml(title)}</small>
      <strong>${formatINR(total)}</strong>
      ${
        list.length
          ? `<ul class="pnl-list">${list
              .map((it) => `<li><span>${escapeHtml(it.category)}</span><span>${formatINR(it.amount)}</span></li>`)
              .join('')}</ul>`
          : `<div class="meta-note" style="margin-top:6px;">No entries in this period.</div>`
      }
    </div>
  `;

  document.getElementById('pnlBucketDetails').innerHTML =
    renderBucketCard('Raw Materials', pnl.breakdowns.raw_materials, pnl.rawMaterials) +
    renderBucketCard('Preparation / Efforts', pnl.breakdowns.preparation, pnl.totalPreparation) +
    renderBucketCard('Shipping / Delivery', pnl.breakdowns.shipping, pnl.totalShipping) +
    renderBucketCard('CapEx (Below Line)', pnl.breakdowns.capex, pnl.capexOutflow);
}

/* ===========================
 * TAB 6: Pools & Backup
 * =========================== */
async function renderBackupTab() {
  const wrap = document.getElementById('poolsManagerTableWrap');
  wrap.innerHTML = `
    <table>
      <thead>
        <tr>
          <th>Pool Name</th>
          <th>Window</th>
          <th class="num">Budget (₹)</th>
          <th class="num">Spent (₹)</th>
          <th class="num">Remaining (₹)</th>
          <th>Status</th>
          <th class="num">Actions</th>
        </tr>
      </thead>
      <tbody>
        ${app.state.pools
          .map((p) => {
            const m = computePoolMetrics(p, app.state.transactions);
            const stBadge =
              m.alertLevel === 'critical'
                ? `<span class="badge badge-crit">${formatPercent(m.utilizationPct)} Alert</span>`
                : m.alertLevel === 'warning'
                ? `<span class="badge badge-warn">${formatPercent(m.utilizationPct)} Warn</span>`
                : `<span class="badge badge-ok">${formatPercent(m.utilizationPct)} OK</span>`;
            return `
              <tr>
                <td><strong>${escapeHtml(p.name)}</strong>${p.notes ? `<div class="meta-note">${escapeHtml(p.notes)}</div>` : ''}</td>
                <td style="white-space:nowrap;">${formatDate(p.startDate)} – ${formatDate(p.endDate)}</td>
                <td class="num">${formatINR(m.budgetAmount)}</td>
                <td class="num">${formatINR(m.totalSpent)}</td>
                <td class="num" style="color:${m.remaining < 0 ? 'var(--crimson)' : 'inherit'};"><strong>${formatINR(m.remaining)}</strong></td>
                <td>${stBadge}</td>
                <td class="num">
                  <div class="row-actions">
                    <button class="btn btn-sm btn-outline" data-edit-pool="${escapeHtml(p.id)}" type="button">Edit</button>
                    <button class="btn btn-sm btn-danger" data-del-pool="${escapeHtml(p.id)}" type="button" ${app.state.pools.length <= 1 ? 'disabled' : ''}>Delete</button>
                  </div>
                </td>
              </tr>
            `;
          })
          .join('')}
      </tbody>
    </table>
  `;

  wrap.querySelectorAll('[data-edit-pool]').forEach((btn) => {
    btn.addEventListener('click', () => openPoolModal(btn.dataset.editPool));
  });
  wrap.querySelectorAll('[data-del-pool]').forEach((btn) => {
    btn.addEventListener('click', () => confirmDeletePool(btn.dataset.delPool));
  });

  const diag = await getStorageDiagnostics();
  const usedKB = diag.quotaEstimate?.usage ? (diag.quotaEstimate.usage / 1024).toFixed(1) : 'N/A';
  const lsKB = (diag.lsMirrorBytes / 1024).toFixed(1);
  document.getElementById('storageDiagnostics').innerHTML = `
    <div class="info-tile">
      <small>Primary Storage</small>
      <strong>${diag.idbActive ? 'IndexedDB Active' : 'localStorage Fallback'}</strong>
    </div>
    <div class="info-tile">
      <small>Fallback Mirror Size</small>
      <strong>${lsKB} KB</strong>
    </div>
    <div class="info-tile">
      <small>Records Saved</small>
      <strong>${app.state.pools.length} pools · ${app.state.transactions.length} tx · ${app.state.products.length} SKUs · ${(app.state.orders || []).length} orders</strong>
    </div>
    <div class="info-tile">
      <small>Schema Version</small>
      <strong>v${diag.schemaVersion} (Origin usage: ${usedKB} KB)</strong>
    </div>
  `;
}

function openPoolModal(poolId = null) {
  const existing = poolId ? app.state.pools.find((p) => p.id === poolId) : null;
  const startDefault = existing?.startDate || todayISO();
  const endDefault = existing?.endDate || addDaysISO(startDefault, 30);

  openModal({
    title: existing ? 'Edit Budget Pool' : 'Create Budget Pool',
    bodyHtml: `
      <form id="poolForm" class="form-grid">
        ${
          !existing
            ? `
          <div class="field full">
            <label>Quick Preset</label>
            <div class="btn-row">
              <button class="btn btn-sm btn-soft" type="button" id="preset10k">₹10,000 Starter (30d)</button>
              <button class="btn btn-sm btn-soft" type="button" id="preset20k">₹20,000 Seasonal (60d)</button>
            </div>
          </div>
        `
            : ''
        }
        <div class="field full">
          <label for="poolName">Pool Name *</label>
          <input id="poolName" type="text" value="${escapeHtml(existing?.name || '')}" placeholder="e.g., Valentine's Day Hamper Pool" required />
        </div>
        <div class="field full">
          <label for="poolAmount">Budget Amount (₹) *</label>
          <input id="poolAmount" type="number" step="1" min="1" value="${existing ? existing.amount : 10000}" required />
        </div>
        <div class="field">
          <label for="poolStart">Start Date *</label>
          <input id="poolStart" type="date" value="${startDefault}" required />
        </div>
        <div class="field">
          <label for="poolEnd">End Date *</label>
          <input id="poolEnd" type="date" value="${endDefault}" required />
        </div>
        <div class="field full">
          <label for="poolNotes">Notes</label>
          <textarea id="poolNotes" placeholder="Purpose, seasonal target, or spending guardrails...">${escapeHtml(existing?.notes || '')}</textarea>
        </div>
      </form>
    `,
    footHtml: `
      <button class="btn btn-outline" id="pmCancel" type="button">Cancel</button>
      <button class="btn btn-primary" id="pmSave" type="button">${existing ? 'Update Pool' : 'Create Pool'}</button>
    `,
    onMount: () => {
      const p10 = document.getElementById('preset10k');
      if (p10) {
        p10.addEventListener('click', () => {
          document.getElementById('poolName').value = 'Starter Pool (₹10,000)';
          document.getElementById('poolAmount').value = 10000;
          const s = document.getElementById('poolStart').value || todayISO();
          document.getElementById('poolEnd').value = addDaysISO(s, 30);
        });
      }
      const p20 = document.getElementById('preset20k');
      if (p20) {
        p20.addEventListener('click', () => {
          document.getElementById('poolName').value = 'Seasonal Pool (₹20,000)';
          document.getElementById('poolAmount').value = 20000;
          const s = document.getElementById('poolStart').value || todayISO();
          document.getElementById('poolEnd').value = addDaysISO(s, 60);
        });
      }

      document.getElementById('pmCancel').addEventListener('click', closeModal);
      document.getElementById('pmSave').addEventListener('click', () => {
        const name = document.getElementById('poolName').value.trim();
        const amount = Math.max(0, toNumber(document.getElementById('poolAmount').value, 0));
        const startDate = document.getElementById('poolStart').value || todayISO();
        const endDate = document.getElementById('poolEnd').value || addDaysISO(startDate, 30);
        const notes = document.getElementById('poolNotes').value.trim();

        if (!name || amount <= 0) {
          showToast('Please enter a pool name and amount greater than ₹0.', 'error');
          return;
        }
        if (endDate < startDate) {
          showToast('End date must be on or after the start date.', 'error');
          return;
        }

        if (existing) {
          existing.name = name;
          existing.amount = amount;
          existing.startDate = startDate;
          existing.endDate = endDate;
          existing.notes = notes;
          showToast(`Updated pool "${name}".`);
        } else {
          const newPool = {
            id: createId('pool'),
            name,
            amount,
            startDate,
            endDate,
            notes,
            createdAt: new Date().toISOString()
          };
          app.state.pools.push(newPool);
          app.state.settings.activePoolId = newPool.id;
          showToast(`Created pool "${name}" (${formatINR(amount)}).`);
        }

        persistState();
        closeModal();
        renderDashboard();
        if (app.activeTab === 'backup') renderBackupTab();
      });
    }
  });
}

function confirmDeletePool(poolId) {
  if (app.state.pools.length <= 1) {
    showToast('At least one budget pool must remain.', 'error');
    return;
  }
  const pool = app.state.pools.find((p) => p.id === poolId);
  if (!pool) return;
  const linkedCount = app.state.transactions.filter((t) => t.poolId === poolId).length;
  const fallbackPool = app.state.pools.find((p) => p.id !== poolId);

  openModal({
    title: 'Delete Budget Pool?',
    bodyHtml: `<p>Delete <strong>${escapeHtml(pool.name)}</strong>?</p>${
      linkedCount > 0
        ? `<p class="meta-note">Its <strong>${linkedCount}</strong> transaction${linkedCount === 1 ? '' : 's'} will be safely moved to <strong>${escapeHtml(fallbackPool.name)}</strong>.</p>`
        : ''
    }`,
    footHtml: `
      <button class="btn btn-outline" id="dplCancel" type="button">Cancel</button>
      <button class="btn btn-danger" id="dplConfirm" type="button">Delete Pool</button>
    `,
    onMount: () => {
      document.getElementById('dplCancel').addEventListener('click', closeModal);
      document.getElementById('dplConfirm').addEventListener('click', () => {
        app.state.transactions.forEach((t) => {
          if (t.poolId === poolId) t.poolId = fallbackPool.id;
        });
        app.state.pools = app.state.pools.filter((p) => p.id !== poolId);
        if (app.state.settings.activePoolId === poolId) {
          app.state.settings.activePoolId = fallbackPool.id;
        }
        persistState();
        closeModal();
        renderDashboard();
        renderBackupTab();
        showToast(`Deleted pool "${pool.name}".`);
      });
    }
  });
}

function handleRestoreFile(file) {
  if (!file) return;
  const reader = new FileReader();
  reader.onload = () => {
    try {
      const { state: imported, migrated, fromVersion, warnings } = parseAndMigrateBackup(String(reader.result || ''));
      const warnHtml = warnings.length
        ? `<div class="alert-banner warning" style="margin-top:10px;font-size:12.5px;">${warnings.map((w) => escapeHtml(w)).join('<br/>')}</div>`
        : '';
      openModal({
        title: 'Restore JSON Backup',
        bodyHtml: `
          <p>Ready to import backup (Schema v${fromVersion}${migrated ? ' → migrated to v3' : ''}):</p>
          <div class="info-grid" style="margin-top:10px;">
            <div class="info-tile"><small>Pools</small><strong>${imported.pools.length}</strong></div>
            <div class="info-tile"><small>Transactions</small><strong>${imported.transactions.length}</strong></div>
            <div class="info-tile"><small>Product Recipes</small><strong>${imported.products.length}</strong></div>
            <div class="info-tile"><small>Orders</small><strong>${(imported.orders || []).length}</strong></div>
          </div>
          ${warnHtml}
          <p class="field-hint" style="margin-top:12px;"><strong>Merge</strong> keeps existing entries and adds/updates by ID. <strong>Replace</strong> swaps the entire local workspace with this backup.</p>
        `,
        footHtml: `
          <button class="btn btn-outline" id="impCancel" type="button">Cancel</button>
          <button class="btn btn-soft" id="impMerge" type="button">Merge</button>
          <button class="btn btn-danger" id="impReplace" type="button">Replace All</button>
        `,
        onMount: () => {
          document.getElementById('impCancel').addEventListener('click', closeModal);
          document.getElementById('impMerge').addEventListener('click', async () => {
            app.state = mergeStates(app.state, imported);
            app.activeProductId = app.state.products[0]?.id || null;
            await persistState({ immediate: true });
            closeModal();
            refreshAllViews();
            showToast('Backup merged cleanly.');
          });
          document.getElementById('impReplace').addEventListener('click', async () => {
            app.state = imported;
            app.activeProductId = app.state.products[0]?.id || null;
            await persistState({ immediate: true });
            closeModal();
            refreshAllViews();
            showToast('Workspace restored from backup.');
          });
        }
      });
    } catch (err) {
      showToast(`Could not parse JSON backup: ${err.message}`, 'error');
    }
  };
  reader.readAsText(file);
}

function confirmResetWorkspace() {
  openModal({
    title: 'Reset to Blank Workspace?',
    bodyHtml: `<p>This clears all transactions, overrides, and recipes on this device, keeping only fresh default <strong>₹10,000</strong> and <strong>₹20,000</strong> pools. Consider downloading a JSON backup first.</p>`,
    footHtml: `
      <button class="btn btn-outline" id="rsCancel" type="button">Cancel</button>
      <button class="btn btn-soft" id="rsBackupFirst" type="button">Download Backup</button>
      <button class="btn btn-danger" id="rsConfirm" type="button">Reset Workspace</button>
    `,
    onMount: () => {
      document.getElementById('rsCancel').addEventListener('click', closeModal);
      document.getElementById('rsBackupFirst').addEventListener('click', () => {
        exportJSONBackup(app.state);
        showToast('Backup downloaded.');
      });
      document.getElementById('rsConfirm').addEventListener('click', async () => {
        app.state = createEmptyState();
        app.activeProductId = null;
        await persistState({ immediate: true });
        closeModal();
        refreshAllViews();
        showToast('Workspace reset to blank with ₹10,000 and ₹20,000 pools.');
      });
    }
  });
}

function refreshAllViews() {
  populateExpenseDropdowns();
  renderDashboard();
  if (app.activeExpSub === 'catalog') renderCatalog();
  if (app.activeTab === 'costing') renderCostingTab();
  if (app.activeTab === 'orders') renderOrdersTab();
  if (app.activeTab === 'pnl') renderPnLTab();
  if (app.activeTab === 'backup') renderBackupTab();
}

/* ===========================
 * PWA & Network Status
 * =========================== */
function setupNetworkIndicator() {
  const pill = document.getElementById('networkStatus');
  const update = () => {
    const online = navigator.onLine;
    pill.textContent = online ? 'Offline Ready' : 'Offline Mode';
    pill.classList.toggle('offline', !online);
  };
  window.addEventListener('online', update);
  window.addEventListener('offline', update);
  update();
}

function setupInstallPrompt() {
  const btn = document.getElementById('btnInstallPwa');
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    app.deferredInstallPrompt = e;
    btn.classList.remove('hidden');
  });
  btn.addEventListener('click', async () => {
    if (!app.deferredInstallPrompt) return;
    app.deferredInstallPrompt.prompt();
    const { outcome } = await app.deferredInstallPrompt.userChoice;
    app.deferredInstallPrompt = null;
    btn.classList.add('hidden');
    if (outcome === 'accepted') showToast('Thoma BLOOMS installed on your device!');
  });
}

function registerServiceWorker() {
  if (!('serviceWorker' in navigator)) return;
  window.addEventListener('load', () => {
    navigator.serviceWorker
      .register('./sw.js', { scope: './' })
      .then((reg) => {
        if (reg.waiting) showUpdatePrompt(reg.waiting);
        reg.addEventListener('updatefound', () => {
          const newWorker = reg.installing;
          if (!newWorker) return;
          newWorker.addEventListener('statechange', () => {
            if (newWorker.state === 'installed' && navigator.serviceWorker.controller) {
              showUpdatePrompt(newWorker);
            }
          });
        });
      })
      .catch(() => {
        // Silently ignore SW registration errors in restricted previews (e.g. file://)
      });

    let refreshing = false;
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (refreshing) return;
      refreshing = true;
      window.location.reload();
    });
  });
}

function showUpdatePrompt(worker) {
  app.waitingWorker = worker;
  document.getElementById('updateBanner').classList.remove('hidden');
}

/* ===========================
 * Event Wiring & Boot
 * =========================== */
function wireEvents() {
  // Primary tabs (desktop + mobile)
  document.querySelectorAll('[data-tab]').forEach((btn) => {
    btn.addEventListener('click', () => switchTab(btn.dataset.tab));
  });

  // Expense subtabs
  document.querySelectorAll('[data-exp-sub]').forEach((btn) => {
    btn.addEventListener('click', () => switchExpenseSub(btn.dataset.expSub));
  });

  // Modal close
  document.getElementById('btnCloseModal').addEventListener('click', closeModal);
  document.getElementById('modalBackdrop').addEventListener('click', (e) => {
    if (e.target.id === 'modalBackdrop') closeModal();
  });

  // Update banner buttons
  document.getElementById('btnApplyUpdate').addEventListener('click', () => {
    if (app.waitingWorker) app.waitingWorker.postMessage({ type: 'SKIP_WAITING' });
    else window.location.reload();
  });
  document.getElementById('btnDismissUpdate').addEventListener('click', () => {
    document.getElementById('updateBanner').classList.add('hidden');
  });

  // Dashboard shortcuts
  document.getElementById('btnQuickAddExpense').addEventListener('click', () => {
    switchTab('expenses');
    switchExpenseSub('entry');
    document.getElementById('expItemName').focus();
  });
  document.getElementById('btnOpenNewPool').addEventListener('click', () => openPoolModal(null));
  document.getElementById('btnExportLedgerCsvQuick').addEventListener('click', () => {
    exportLedgerCSV(app.state, getPoolMap());
    showToast('Ledger CSV exported.');
  });

  // Ledger filters
  ['ledgerSearch', 'ledgerFilterPool', 'ledgerFilterType', 'ledgerFilterCategory'].forEach((id) => {
    const el = document.getElementById(id);
    el.addEventListener(id === 'ledgerSearch' ? 'input' : 'change', renderLedger);
  });

  // Expense form
  document.getElementById('btnTypeOpex').addEventListener('click', () => setExpenseType('opex'));
  document.getElementById('btnTypeCapex').addEventListener('click', () => setExpenseType('capex'));
  document.getElementById('expenseForm').addEventListener('submit', handleExpenseSubmit);
  document.getElementById('btnCancelEditExpense').addEventListener('click', resetExpenseForm);
  document.getElementById('btnResetExpenseForm').addEventListener('click', resetExpenseForm);

  ['expQuantity', 'expUnitSize', 'expTotalAmount', 'expUnit'].forEach((id) => {
    const el = document.getElementById(id);
    el.addEventListener(id === 'expUnit' ? 'change' : 'input', updateExpensePreview);
  });

  // Autofill unit/category when selecting a known OpEx item name
  document.getElementById('expItemName').addEventListener('change', (e) => {
    if (document.getElementById('expEditId').value) return;
    if (document.getElementById('expType').value !== 'opex') return;
    const nameLower = e.target.value.trim().toLowerCase();
    const match = getCatalog().find((c) => c.itemName.toLowerCase() === nameLower);
    if (match) {
      document.getElementById('expUnit').value = match.unit;
      document.getElementById('expCategory').value = match.category;
      updateExpensePreview();
    }
  });

  // Catalog actions
  document.getElementById('catalogSearch').addEventListener('input', renderCatalog);
  document.getElementById('catalogCategoryFilter').addEventListener('change', renderCatalog);
  document.getElementById('btnAddManualCatalogItem').addEventListener('click', () => openCatalogOverrideModal(null));
  document.getElementById('btnSyncAllFromCatalog').addEventListener('click', syncAllProductsGlobal);
  document.getElementById('btnExportCatalogCsv').addEventListener('click', () => {
    exportCatalogCSV(getCatalog());
    showToast('Price Catalog CSV exported.');
  });

  // Costing tab header actions
  document.getElementById('btnNewProduct').addEventListener('click', createNewProduct);
  document.getElementById('btnSyncGlobalRates').addEventListener('click', syncAllProductsGlobal);
  document.getElementById('btnExportProductsCsv').addEventListener('click', () => {
    exportProductsCSV(app.state.products, computeProductCosting);
    showToast('Product Costing CSV exported.');
  });

  // Orders tab actions
  document.getElementById('orderForm').addEventListener('submit', handleOrderSubmit);
  document.getElementById('btnCancelEditOrder').addEventListener('click', resetOrderForm);
  document.getElementById('btnResetOrderForm').addEventListener('click', resetOrderForm);
  document.getElementById('btnRegenerateOrderId').addEventListener('click', () => {
    document.getElementById('ordUniqueId').value = generateNextOrderId(app.state.orders || []);
  });
  document.getElementById('orderSearch').addEventListener('input', renderOrdersTable);
  document.getElementById('orderFilterStatus').addEventListener('change', renderOrdersTable);
  document.getElementById('btnExportOrdersCsv').addEventListener('click', () => {
    exportOrdersCSV(app.state.orders || []);
    showToast('Orders CSV exported.');
  });
  document.getElementById('btnExportOrdersCsv2').addEventListener('click', () => {
    exportOrdersCSV(app.state.orders || []);
    showToast('Orders CSV exported.');
  });
  document.getElementById('ordItemSummary').addEventListener('change', (e) => {
    if (document.getElementById('ordAmount').value) return;
    const match = app.state.products.find((p) => p.name.toLowerCase() === e.target.value.trim().toLowerCase());
    if (match) {
      const c = computeProductCosting(match);
      if (c.finalSellingPrice > 0) {
        document.getElementById('ordAmount').value = c.finalSellingPrice.toFixed(2);
      }
    }
  });

  // P&L tab actions
  ['pnlSalesBasis', 'pnlPeriod', 'pnlPoolFilter', 'pnlStartDate', 'pnlEndDate'].forEach((id) => {
    document.getElementById(id).addEventListener('change', renderPnLTab);
  });
  const handleExportPnL = () => {
    const { salesBasis, poolId, startDate, endDate, periodLabel } = getPnLFilterState();
    const pnl = computePnL({
      orders: app.state.orders || [],
      transactions: app.state.transactions || [],
      salesBasis,
      startDate,
      endDate,
      poolId
    });
    exportPnLCSV(pnl, periodLabel);
    showToast('P&L CSV exported.');
  };
  document.getElementById('btnExportPnLCsv').addEventListener('click', handleExportPnL);
  document.getElementById('btnExportPnLCsv2').addEventListener('click', handleExportPnL);

  // Backup & Pools tab
  document.getElementById('btnAddPoolInSettings').addEventListener('click', () => openPoolModal(null));
  document.getElementById('btnRestorePresetPools').addEventListener('click', () => {
    const presets = getDefaultPools();
    let added = 0;
    presets.forEach((p) => {
      if (!app.state.pools.some((ep) => ep.id === p.id)) {
        app.state.pools.push(p);
        added += 1;
      }
    });
    if (added > 0) {
      persistState();
      renderBackupTab();
      renderDashboard();
      showToast(`Restored ${added} default preset pool${added === 1 ? '' : 's'}.`);
    } else {
      showToast('Both ₹10,000 and ₹20,000 preset pools are already present.');
    }
  });

  document.getElementById('btnExportJson').addEventListener('click', () => {
    const fn = exportJSONBackup(app.state);
    showToast(`Downloaded ${fn}`);
  });
  document.getElementById('importJsonInput').addEventListener('change', (e) => {
    const file = e.target.files?.[0];
    if (file) handleRestoreFile(file);
    e.target.value = '';
  });

  document.getElementById('btnExportLedgerCsv').addEventListener('click', () => {
    exportLedgerCSV(app.state, getPoolMap());
    showToast('Ledger CSV exported.');
  });
  document.getElementById('btnExportCatalogCsv2').addEventListener('click', () => {
    exportCatalogCSV(getCatalog());
    showToast('Price Catalog CSV exported.');
  });
  document.getElementById('btnExportProductsCsv2').addEventListener('click', () => {
    exportProductsCSV(app.state.products, computeProductCosting);
    showToast('Product Costing CSV exported.');
  });

  document.getElementById('btnClearWorkspace').addEventListener('click', confirmResetWorkspace);
}

async function init() {
  const { state, meta } = await loadAppState();
  app.state = state;
  app.activeProductId = state.products[0]?.id || null;

  wireEvents();
  setupNetworkIndicator();
  setupInstallPrompt();
  registerServiceWorker();

  populateExpenseDropdowns();
  resetExpenseForm();
  renderDashboard();

  if (meta.migrated) {
    showToast(`Data migrated safely from schema v${meta.fromVersion} to v${state.schemaVersion}.`);
  }
}

init();
