/**
 * Excel (.xlsx / .xls) & CSV Expense Importer for Thoma BLOOMS.
 * - Zero-dependency native CSV/TSV parser (100% offline, instant).
 * - Lazy-loads SheetJS (xlsx) only when user uploads a binary .xlsx/.xls file.
 * - Matches headers flexibly including: S.No | Item | Quantity | Per pack cost | Amount
 */
import { buildCSV, downloadTextFile, todayISO } from './format.js';

const SHEETJS_CDN_URL = 'https://cdn.jsdelivr.net/npm/xlsx@0.18.5/dist/xlsx.full.min.js';
let xlsxLoadPromise = null;

function loadSheetJS() {
  if (typeof window !== 'undefined' && window.XLSX) return Promise.resolve(window.XLSX);
  if (xlsxLoadPromise) return xlsxLoadPromise;

  xlsxLoadPromise = new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = SHEETJS_CDN_URL;
    script.async = true;
    script.crossOrigin = 'anonymous';
    script.onload = () => {
      if (window.XLSX) resolve(window.XLSX);
      else reject(new Error('Excel reader did not initialize.'));
    };
    script.onerror = () => {
      xlsxLoadPromise = null;
      reject(
        new Error(
          'Connect to the internet once to read .xlsx/.xls files — or save your Excel sheet as CSV (.csv) for 100% offline import.'
        )
      );
    };
    document.head.appendChild(script);
  });

  return xlsxLoadPromise;
}

/**
 * Clean CSV/TSV line parser supporting quoted fields and escaped quotes.
 */
export function parseDelimitedText(text = '') {
  const clean = String(text || '').replace(/^\uFEFF/, '');
  const firstLine = clean.split(/\r?\n/, 1)[0] || '';
  const tabCount = (firstLine.match(/\t/g) || []).length;
  const commaCount = (firstLine.match(/,/g) || []).length;
  const delim = tabCount > commaCount ? '\t' : ',';

  const rows = [];
  let row = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i];
    const next = clean[i + 1];

    if (inQuotes) {
      if (ch === '"' && next === '"') {
        field += '"';
        i += 1;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === delim) {
      row.push(field.trim());
      field = '';
    } else if (ch === '\r' && next === '\n') {
      row.push(field.trim());
      rows.push(row);
      row = [];
      field = '';
      i += 1;
    } else if (ch === '\n' || ch === '\r') {
      row.push(field.trim());
      rows.push(row);
      row = [];
      field = '';
    } else {
      field += ch;
    }
  }

  if (field.length > 0 || row.length > 0) {
    row.push(field.trim());
    rows.push(row);
  }

  return rows.filter((r) => r.some((cell) => String(cell).trim() !== ''));
}

function normHeader(h) {
  return String(h || '')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');
}

function parseNum(val) {
  if (typeof val === 'number') return Number.isFinite(val) ? val : NaN;
  const cleaned = String(val ?? '')
    .replace(/[₹,\s]/g, '')
    .replace(/rs\.?/gi, '')
    .replace(/inr/gi, '');
  if (!cleaned) return NaN;
  const n = Number(cleaned);
  return Number.isFinite(n) ? n : NaN;
}

/**
 * Smart floral/craft category suggestion based on item name.
 */
export function guessCategory(itemName = '') {
  const s = String(itemName).toLowerCase();
  if (/(travel|travli|shipping|delivery|courier|uber|ola|rapido|auto|freight|porter|petrol|fuel)/.test(s)) {
    return { type: 'opex', category: 'Delivery & Logistics' };
  }
  if (/(card|tag|envelope|sticker|label)/.test(s)) {
    return { type: 'opex', category: 'Cards & Tags' };
  }
  if (/(ribbon|ribbion|tape|twine|thread)/.test(s)) {
    return { type: 'opex', category: 'Ribbons & Tape' };
  }
  if (/(wrap|warp|sheet|paper|\bnet\b|mesh|tissue|cellophane)/.test(s)) {
    return { type: 'opex', category: 'Wrapping & Paper' };
  }
  if (/(box|basket|bag|hamper|jute|carton)/.test(s)) {
    return { type: 'opex', category: 'Gift Boxes & Baskets' };
  }
  if (/(rose|flower|lily|tulip|orchid|marigold|pipe cleaner|pollen|stem)/.test(s)) {
    return { type: 'opex', category: 'Fresh Flowers' };
  }
  if (/(filler|foliage|leaf|leaves|gypsophila|baby breath|green stick|eucalyptus|fern)/.test(s)) {
    return { type: 'opex', category: 'Fillers & Foliage' };
  }
  if (/(stand|vase|bucket|shear|scissor|glue gun|table|shelf|display)/.test(s)) {
    return { type: 'capex', category: 'Display & Props' };
  }
  return { type: 'opex', category: 'Other OpEx' };
}

/**
 * Converts a 2D array of sheet rows into normalized expense import candidates.
 */
export function mapSheetRowsToExpenses(rawRows = []) {
  if (!Array.isArray(rawRows) || rawRows.length < 2) {
    throw new Error('The file needs a header row and at least one expense row.');
  }

  // Locate header row in first 5 rows (handles title rows above table)
  let headerIdx = -1;
  let colMap = {};
  for (let r = 0; r < Math.min(5, rawRows.length); r++) {
    const normalized = rawRows[r].map(normHeader);
    const hasItem = normalized.some((h) =>
      ['item', 'itemname', 'material', 'description', 'particulars', 'product', 'name'].includes(h)
    );
    const hasMoneyOrQty = normalized.some((h) =>
      ['amount', 'total', 'totalamount', 'cost', 'perpackcost', 'rate', 'unitcost', 'price', 'quantity', 'qty'].includes(h)
    );
    if (hasItem && hasMoneyOrQty) {
      headerIdx = r;
      normalized.forEach((h, idx) => {
        if (colMap.item == null && ['item', 'itemname', 'material', 'description', 'particulars', 'product', 'name'].includes(h)) {
          colMap.item = idx;
        } else if (colMap.qty == null && ['quantity', 'qty', 'count', 'nos', 'packs'].includes(h)) {
          colMap.qty = idx;
        } else if (colMap.rate == null && ['perpackcost', 'perunitcost', 'unitcost', 'unitrate', 'rate', 'price', 'costperpack', 'costperunit'].includes(h)) {
          colMap.rate = idx;
        } else if (colMap.amount == null && ['amount', 'total', 'totalamount', 'linetotal', 'totalinr', 'value', 'cost'].includes(h)) {
          colMap.amount = idx;
        } else if (colMap.unitSize == null && ['unitsize', 'perpiece', 'packsize', 'perpiecesize'].includes(h)) {
          colMap.unitSize = idx;
        } else if (colMap.unit == null && ['unit', 'uom'].includes(h)) {
          colMap.unit = idx;
        } else if (colMap.category == null && ['category', 'group'].includes(h)) {
          colMap.category = idx;
        } else if (colMap.type == null && ['type', 'expensetype'].includes(h)) {
          colMap.type = idx;
        } else if (colMap.vendor == null && ['vendor', 'supplier', 'shop', 'store'].includes(h)) {
          colMap.vendor = idx;
        } else if (colMap.date == null && ['date', 'billdate', 'purchasedate'].includes(h)) {
          colMap.date = idx;
        } else if (colMap.paymentMode == null && ['paymentmode', 'payment', 'mode', 'paidvia'].includes(h)) {
          colMap.paymentMode = idx;
        } else if (colMap.notes == null && ['notes', 'note', 'remarks', 'remark'].includes(h)) {
          colMap.notes = idx;
        }
      });
      break;
    }
  }

  if (headerIdx === -1 || colMap.item == null) {
    throw new Error(
      'Could not detect columns. Make sure row 1 includes headers like: Item, Quantity, Per pack cost, Amount.'
    );
  }

  const parsed = [];
  for (let r = headerIdx + 1; r < rawRows.length; r++) {
    const row = rawRows[r] || [];
    const itemName = String(row[colMap.item] ?? '').trim();
    if (!itemName) continue;
    // Skip grand total / summary footer rows
    if (/^(grand\s*total|sub\s*total|subtotal|total)$/i.test(itemName)) continue;

    const rawQty = colMap.qty != null ? parseNum(row[colMap.qty]) : NaN;
    const rawRate = colMap.rate != null ? parseNum(row[colMap.rate]) : NaN;
    const rawAmount = colMap.amount != null ? parseNum(row[colMap.amount]) : NaN;

    const quantity = Number.isFinite(rawQty) && rawQty > 0 ? rawQty : 1;
    let totalAmount = 0;
    if (Number.isFinite(rawAmount) && rawAmount >= 0) {
      totalAmount = rawAmount;
    } else if (Number.isFinite(rawRate) && rawRate >= 0) {
      totalAmount = Number((quantity * rawRate).toFixed(2));
    } else {
      continue;
    }

    const guessed = guessCategory(itemName);
    const rawType = colMap.type != null ? String(row[colMap.type] || '').trim().toLowerCase() : '';
    const type = rawType === 'capex' ? 'capex' : rawType === 'opex' ? 'opex' : guessed.type;
    const category =
      colMap.category != null && String(row[colMap.category] || '').trim()
        ? String(row[colMap.category]).trim()
        : guessed.category;

    const unitSizeRaw = colMap.unitSize != null ? parseNum(row[colMap.unitSize]) : NaN;
    const unitSize = Number.isFinite(unitSizeRaw) && unitSizeRaw > 0 ? unitSizeRaw : 1;
    const unit =
      colMap.unit != null && String(row[colMap.unit] || '').trim()
        ? String(row[colMap.unit]).trim().toLowerCase()
        : 'pcs';

    const vendor = colMap.vendor != null ? String(row[colMap.vendor] || '').trim() : '';
    const paymentMode = colMap.paymentMode != null ? String(row[colMap.paymentMode] || '').trim() : '';
    const dateRaw = colMap.date != null ? row[colMap.date] : '';
    const notes = colMap.notes != null ? String(row[colMap.notes] || '').trim() : '';
    const perPackCost = Number.isFinite(rawRate) && rawRate >= 0 ? rawRate : quantity > 0 ? totalAmount / quantity : 0;

    parsed.push({
      rowNumber: r + 1,
      selected: true,
      itemName,
      quantity,
      unitSize,
      unit,
      perPackCost,
      totalAmount,
      type,
      category,
      vendor,
      paymentMode,
      date: normalizeSheetDate(dateRaw),
      notes
    });
  }

  if (!parsed.length) {
    throw new Error('No valid expense rows found after the header row.');
  }

  return parsed;
}

const MONTH_MAP = {
  jan: '01', feb: '02', mar: '03', apr: '04', may: '05', jun: '06',
  jul: '07', aug: '08', sep: '09', oct: '10', nov: '11', dec: '12'
};

function normalizeSheetDate(val) {
  if (val instanceof Date && !Number.isNaN(val.getTime())) {
    const y = val.getFullYear();
    const m = String(val.getMonth() + 1).padStart(2, '0');
    const d = String(val.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }
  // Handle Excel serial date numbers (e.g., 46381 -> 2026-12-25)
  if (typeof val === 'number' && val > 25000 && val < 80000) {
    const utcMs = Math.round((val - 25569) * 86400 * 1000);
    const dt = new Date(utcMs);
    if (!Number.isNaN(dt.getTime())) {
      return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}-${String(dt.getUTCDate()).padStart(2, '0')}`;
    }
  }
  const s = String(val ?? '').trim();
  if (!s) return '';
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  // DD/MM/YYYY or DD-MM-YYYY (Indian format)
  const dmy = s.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})$/);
  if (dmy) {
    const year = dmy[3].length === 2 ? `20${dmy[3]}` : dmy[3];
    return `${year}-${String(dmy[2]).padStart(2, '0')}-${String(dmy[1]).padStart(2, '0')}`;
  }
  // DD Mon YYYY (e.g., 25 Dec 2026)
  const monMatch = s.match(/^(\d{1,2})[\s,-]+(jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*[\s,-]+(\d{2,4})$/i);
  if (monMatch) {
    const m = MONTH_MAP[monMatch[2].toLowerCase().slice(0, 3)];
    const year = monMatch[3].length === 2 ? `20${monMatch[3]}` : monMatch[3];
    if (m) return `${year}-${m}-${String(monMatch[1]).padStart(2, '0')}`;
  }
  return '';
}

/**
 * Reads an uploaded .csv, .tsv, .xlsx, or .xls File and returns parsed expense candidates.
 */
export async function readExpenseSpreadsheet(file) {
  if (!file) throw new Error('Please choose an Excel (.xlsx / .xls) or CSV (.csv) file.');
  const ext = String(file.name || '').toLowerCase().split('.').pop();

  if (ext === 'csv' || ext === 'tsv' || ext === 'txt') {
    const text = await file.text();
    const rows = parseDelimitedText(text);
    return mapSheetRowsToExpenses(rows);
  }

  if (ext === 'xlsx' || ext === 'xls') {
    const XLSX = await loadSheetJS();
    const buffer = await file.arrayBuffer();
    const workbook = XLSX.read(buffer, { type: 'array', cellDates: true });
    const firstSheetName = workbook.SheetNames[0];
    if (!firstSheetName) throw new Error('The workbook has no sheets.');
    const sheet = workbook.Sheets[firstSheetName];
    const rows = XLSX.utils.sheet_to_json(sheet, { header: 1, defval: '', raw: true });
    // Convert Excel Date objects cleanly to ISO strings
    const cleanRows = rows.map((r) =>
      r.map((cell) => {
        if (cell instanceof Date && !Number.isNaN(cell.getTime())) {
          const y = cell.getFullYear();
          const m = String(cell.getMonth() + 1).padStart(2, '0');
          const d = String(cell.getDate()).padStart(2, '0');
          return `${y}-${m}-${d}`;
        }
        return cell;
      })
    );
    return mapSheetRowsToExpenses(cleanRows);
  }

  throw new Error('Unsupported file type. Please upload an Excel (.xlsx / .xls) or CSV (.csv) file.');
}

/**
 * Downloads a starter template matching the user's exact spreadsheet layout.
 */
export function downloadExpenseTemplateCSV() {
  const headers = ['S.No', 'Date', 'Item', 'Quantity', 'Per pack cost', 'Amount'];
  const today = todayISO();
  const [y, m, d] = today.split('-');
  const dmyToday = `${d}/${m}/${y}`;
  const sampleRows = [
    ['1', dmyToday, 'Pipe cleaners', '40', '70', '2800'],
    ['2', dmyToday, 'Net', '2', '120', '240']
  ];
  const filename = `thoma-blooms-expense-template-${today}.csv`;
  downloadTextFile(filename, buildCSV(headers, sampleRows), 'text/csv;charset=utf-8');
  return filename;
}
