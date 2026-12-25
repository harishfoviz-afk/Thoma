/**
 * Formatting, sanitization, ID, date, and CSV helpers for Thoma BLOOMS.
 * All currency strictly uses Indian numbering (en-IN, ₹).
 */

const INR_WHOLE = new Intl.NumberFormat('en-IN', {
  style: 'currency',
  currency: 'INR',
  maximumFractionDigits: 0
});

const INR_STANDARD = new Intl.NumberFormat('en-IN', {
  style: 'currency',
  currency: 'INR',
  minimumFractionDigits: 2,
  maximumFractionDigits: 2
});

const INR_PRECISE = new Intl.NumberFormat('en-IN', {
  style: 'currency',
  currency: 'INR',
  minimumFractionDigits: 2,
  maximumFractionDigits: 4
});

const NUMBER_IN = new Intl.NumberFormat('en-IN', {
  maximumFractionDigits: 2
});

export function formatINR(value, options = {}) {
  const num = Number(value);
  if (!Number.isFinite(num)) return '₹0';
  const { decimals = 'auto' } = options;
  if (decimals === 0) return INR_WHOLE.format(num);
  if (decimals === 2) return INR_STANDARD.format(num);
  if (decimals === 4) return INR_PRECISE.format(num);
  // Auto: omit .00 for clean whole INR amounts like ₹10,000 / ₹20,000
  const isWhole = Math.abs(num - Math.round(num)) < 0.005;
  return isWhole ? INR_WHOLE.format(num) : INR_STANDARD.format(num);
}

export function formatINRRate(value) {
  const num = Number(value);
  if (!Number.isFinite(num)) return '₹0.00';
  const abs = Math.abs(num);
  if (abs > 0 && abs < 1) return INR_PRECISE.format(num);
  if (Math.abs(num * 100 - Math.round(num * 100)) > 0.01 && abs < 10) {
    return INR_PRECISE.format(num);
  }
  return INR_STANDARD.format(num);
}

export function formatNumber(value, maxDecimals = 2) {
  const num = Number(value);
  if (!Number.isFinite(num)) return '0';
  if (maxDecimals === 2) return NUMBER_IN.format(num);
  return new Intl.NumberFormat('en-IN', { maximumFractionDigits: maxDecimals }).format(num);
}

export function formatPercent(value, decimals = 1) {
  const num = Number(value);
  if (!Number.isFinite(num)) return '0%';
  return `${num.toFixed(decimals)}%`;
}

export function formatDate(isoDate) {
  if (!isoDate) return '—';
  const parts = String(isoDate).slice(0, 10).split('-');
  if (parts.length !== 3) return String(isoDate);
  const dt = new Date(Number(parts[0]), Number(parts[1]) - 1, Number(parts[2]));
  if (Number.isNaN(dt.getTime())) return String(isoDate);
  return dt.toLocaleDateString('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric'
  });
}

export function todayISO() {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function addDaysISO(isoDate, days) {
  const base = isoDate ? new Date(`${isoDate.slice(0, 10)}T00:00:00`) : new Date();
  base.setDate(base.getDate() + Number(days || 0));
  const y = base.getFullYear();
  const m = String(base.getMonth() + 1).padStart(2, '0');
  const d = String(base.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function daysBetween(startISO, endISO) {
  const s = new Date(`${String(startISO).slice(0, 10)}T00:00:00`);
  const e = new Date(`${String(endISO).slice(0, 10)}T00:00:00`);
  if (Number.isNaN(s.getTime()) || Number.isNaN(e.getTime())) return 0;
  return Math.round((e.getTime() - s.getTime()) / (1000 * 60 * 60 * 24));
}

export function createId(prefix = 'id') {
  const rand = Math.random().toString(36).slice(2, 8);
  const time = Date.now().toString(36);
  return `${prefix}_${time}_${rand}`;
}

export function normalizeKey(str) {
  return String(str || '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ');
}

export function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function toNumber(value, fallback = 0) {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

export function csvCell(value) {
  const text = String(value ?? '');
  if (/[",\n\r]/.test(text)) {
    return `"${text.replace(/"/g, '""')}"`;
  }
  return text;
}

export function buildCSV(headers, rows) {
  const headLine = headers.map(csvCell).join(',');
  const bodyLines = rows.map((row) => row.map(csvCell).join(','));
  // BOM prefix ensures Excel on Windows displays ₹ properly in UTF-8
  return `\uFEFF${[headLine, ...bodyLines].join('\r\n')}`;
}

export function downloadTextFile(filename, content, mimeType = 'text/plain;charset=utf-8') {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => {
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  }, 150);
}
