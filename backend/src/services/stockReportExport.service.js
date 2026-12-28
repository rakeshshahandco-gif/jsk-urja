import ExcelJS from 'exceljs';
import puppeteer from 'puppeteer';
import { getBomPdfLaunchOptions } from '../utils/bomPdfLaunch.util.js';
import {
    excelSafeCellValue,
    validateGeneratedXlsxBuffer,
    safeExcelSheetName,
    clampExcelColumnWidth,
} from './dataExtractor/searchCampaign/simpleLeadSearch/excelSafeValue.util.js';
import { buildStockReportHtml, buildStockReportFooter } from '../templates/stockReportPrintHtml.js';

/**
 * Raw Material / Finished Goods / Stock Movement Ledger exports.
 * Rows and figures always come from the existing stock report handlers; nothing here
 * recalculates stock, values or running balances.
 */

export const EXPORT_TIME_ZONE = 'Asia/Kolkata';

const qty = (key, label) => ({ key, label, type: 'qty', value: (r) => r[key] });

const RAW_COLUMNS = [
    { key: 'sr', label: '#', type: 'int', value: (r, i) => i + 1 },
    { key: 'itemCode', label: 'Item Code', type: 'text', locked: true, value: (r) => r.itemCode },
    { key: 'itemName', label: 'Item Name', type: 'text', locked: true, value: (r) => r.itemName },
    { key: 'itemType', label: 'Type', type: 'text', nowrap: true, value: (r) => r.itemType || '—' },
    { key: 'uom', label: 'UOM', type: 'text', nowrap: true, value: (r) => r.uom },
    qty('openingQty', 'Opening'),
    qty('purchaseQty', 'Purchase (GRN)'),
    qty('consumedQty', 'Consumed'),
    qty('returnedQty', 'Returned'),
    qty('replacementQty', 'Replacement'),
    qty('rejectionQty', 'Rejection'),
    qty('closingQty', 'Closing'),
    qty('currentStock', 'Current Stock (Today)'),
    { key: 'stockValue', label: 'Current Value ₹ (Today)', type: 'money', value: (r) => r.stockValue },
    { key: 'status', label: 'Status (Today)', type: 'text', nowrap: true, value: (r) => (r.belowReorder ? 'Low Stock' : 'OK') },
];

const FG_COLUMNS = [
    { key: 'sr', label: '#', type: 'int', value: (r, i) => i + 1 },
    { key: 'itemCode', label: 'Item Code', type: 'text', locked: true, value: (r) => r.itemCode },
    { key: 'itemName', label: 'Item Name', type: 'text', locked: true, value: (r) => r.itemName },
    { key: 'itemType', label: 'Type', type: 'text', nowrap: true, value: (r) => r.itemType || '—' },
    { key: 'uom', label: 'UOM', type: 'text', nowrap: true, value: (r) => r.uom },
    qty('openingQty', 'Opening'),
    qty('productionQty', 'Production'),
    qty('conversionIn', 'Conv. In'),
    qty('salesQty', 'Sales'),
    qty('replacementDispatch', 'Repl. Out'),
    qty('conversionOut', 'Conv. Out'),
    qty('closingQty', 'Closing'),
    qty('currentStock', 'Current Stock (Today)'),
    { key: 'stockValue', label: 'Current Value ₹ (Today)', type: 'money', value: (r) => r.stockValue },
    { key: 'status', label: 'Status (Today)', type: 'text', nowrap: true, value: (r) => (r.belowReorder ? 'Low Stock' : 'OK') },
];

const isIn = (r) => Number(r.inQty) > 0;
const isOut = (r) => Number(r.outQty) > 0;

const LEDGER_COLUMNS = [
    { key: 'sr', label: '#', type: 'int', value: (r, i) => i + 1 },
    { key: 'date', label: 'Date', type: 'date', locked: true, value: (r) => r.date },
    { key: 'voucherType', label: 'Voucher Type', type: 'text', locked: true, value: (r) => r.voucherType },
    { key: 'referenceNo', label: 'Reference No.', type: 'text', locked: true, value: (r) => r.referenceNo },
    { key: 'itemGroup', label: 'Item Nature', type: 'text', value: (r) => String(r.itemGroup || '').replace('_', ' ') },
    { key: 'stockSource', label: 'Stock Source', type: 'text', value: (r) => r.stockSource },
    {
        key: 'partyName', label: 'Party Details', type: 'text',
        value: (r) => (r.partyName ? (r.partyCode ? `${r.partyName} (${r.partyCode})` : r.partyName) : '—'),
    },
    { key: 'inQty', label: 'Inward Qty', type: 'qty', value: (r) => (isIn(r) ? r.inQty : null) },
    { key: 'inRate', label: 'Inward Rate ₹', type: 'money', value: (r) => (isIn(r) ? r.rate : null) },
    { key: 'inValue', label: 'Inward Value ₹', type: 'money', value: (r) => (isIn(r) ? r.amount : null) },
    { key: 'outQty', label: 'Outward Qty', type: 'qty', value: (r) => (isOut(r) ? r.outQty : null) },
    { key: 'outRate', label: 'Outward Rate ₹', type: 'money', value: (r) => (isOut(r) ? r.rate : null) },
    { key: 'outValue', label: 'Outward Value ₹', type: 'money', value: (r) => (isOut(r) ? r.amount : null) },
    { key: 'runningStock', label: 'Balance', type: 'qty', value: (r) => r.runningStock },
    { key: 'remarks', label: 'Remarks', type: 'text', value: (r) => r.remarks || '—' },
];

export const STOCK_EXPORT_COLUMNS = { raw: RAW_COLUMNS, fg: FG_COLUMNS, ledger: LEDGER_COLUMNS };

const NUMERIC_TYPES = new Set(['qty', 'money', 'int']);

/** Catalog order; unknown keys dropped; locked columns always kept; empty request → all columns. */
export function resolveExportColumns(report, requested) {
    const catalog = STOCK_EXPORT_COLUMNS[report];
    if (!catalog) throw new Error(`Unknown stock report: ${report}`);
    const wanted = new Set(
        String(requested || '')
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean),
    );
    const anyKnown = catalog.some((c) => wanted.has(c.key));
    return catalog.filter((c) => c.locked || !anyKnown || wanted.has(c.key));
}

const pad2 = (n) => String(n).padStart(2, '0');

export const ymdToDmy = (ymd) => (ymd && /^\d{4}-\d{2}-\d{2}$/.test(ymd) ? ymd.split('-').reverse().join('-') : '');

/** Calendar parts of an instant in the export time zone. */
function zonedParts(value, timeZone = EXPORT_TIME_ZONE) {
    const d = value instanceof Date ? value : new Date(value);
    if (Number.isNaN(d.getTime())) return null;
    const parts = Object.fromEntries(
        new Intl.DateTimeFormat('en-GB', {
            timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false,
        }).formatToParts(d).map((p) => [p.type, p.value]),
    );
    return { y: Number(parts.year), m: Number(parts.month), d: Number(parts.day), hh: parts.hour === '24' ? '00' : parts.hour, mm: parts.minute };
}

export function formatDateDmy(value, timeZone = EXPORT_TIME_ZONE) {
    const p = zonedParts(value, timeZone);
    return p ? `${pad2(p.d)}-${pad2(p.m)}-${p.y}` : '';
}

export function formatDateTimeIst(value = new Date()) {
    const p = zonedParts(value, EXPORT_TIME_ZONE);
    return p ? `${pad2(p.d)}-${pad2(p.m)}-${p.y} ${p.hh}:${p.mm} IST` : '';
}

/** Excel date cell for the transaction's IST calendar day (ExcelJS writes dates as UTC). */
export function excelCalendarDate(value, timeZone = EXPORT_TIME_ZONE) {
    const p = zonedParts(value, timeZone);
    return p ? new Date(Date.UTC(p.y, p.m - 1, p.d)) : null;
}

const fmtNumber = (n, digits = 2) =>
    Number(n || 0).toLocaleString('en-IN', { minimumFractionDigits: digits, maximumFractionDigits: digits });

function pdfCellText(col, raw) {
    if (raw === null || raw === undefined || raw === '') return col.type === 'text' ? '' : '—';
    if (col.type === 'int') return String(raw);
    if (col.type === 'qty') return fmtNumber(raw);
    if (col.type === 'money') return `₹${fmtNumber(raw)}`;
    if (col.type === 'date') return formatDateDmy(raw);
    return String(raw);
}

function toNumberOrNull(raw) {
    if (raw === null || raw === undefined || raw === '') return null;
    const n = Number(raw);
    return Number.isFinite(n) ? n : null;
}

/** Text cells: formula-injection safe; leading tab/CR also neutralised. */
function excelText(raw) {
    const v = excelSafeCellValue(raw == null ? '' : String(raw));
    if (typeof v === 'string' && /^[\t\r]/.test(v)) return `'${v}`;
    return v;
}

const sumOf = (rows, key) => rows.reduce((s, r) => s + (Number(r?.[key]) || 0), 0);
const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;

/**
 * Builds the export document (columns, rows, summary, lead/trail rows) from the
 * handler payload. Summary figures that belong to hidden columns are omitted.
 */
export function buildStockExportDocument({ report, payload, columns, meta, title, subtitle, companyName }) {
    const visible = new Set(columns.map((c) => c.key));
    const doc = {
        report,
        title,
        subtitle,
        companyName,
        columns,
        meta,
        summary: [],
        notes: [],
        dataRows: [],
        leadRows: [],
        trailRows: [],
    };

    if (report === 'raw' || report === 'fg') {
        const rows = Array.isArray(payload) ? payload : [];
        doc.dataRows = rows;
        doc.summary.push({ label: report === 'fg' ? 'Total FG Items' : 'Total Items', value: String(rows.length), raw: rows.length });
        if (visible.has('stockValue')) {
            const total = round2(sumOf(rows, 'stockValue'));
            doc.summary.push({ label: 'Total Current Value (Today)', value: `₹${fmtNumber(total)}`, raw: total, money: true });
        }
        if (visible.has('status')) {
            const below = rows.filter((r) => r.belowReorder).length;
            doc.summary.push({ label: 'Below Reorder (Today)', value: String(below), raw: below });
        }
        const todayCols = [['currentStock', 'Current Stock'], ['stockValue', 'Current Value'], ['status', 'Status']]
            .filter(([k]) => visible.has(k))
            .map(([, label]) => label);
        const todayText = todayCols.length
            ? ` ${todayCols.length > 1 ? `${todayCols.slice(0, -1).join(', ')} and ${todayCols[todayCols.length - 1]} are` : `${todayCols[0]} is`} as of today (not period-end).`
            : '';
        doc.notes.push(`Opening, movement and Closing quantities are for the selected period.${todayText}`);
        return doc;
    }

    const rows = Array.isArray(payload?.rows) ? payload.rows : [];
    const s = payload?.summary || {};
    const showValues = visible.has('inValue') || visible.has('outValue');
    doc.dataRows = rows;
    doc.summary.push({ label: 'Opening Qty', value: fmtNumber(s.openingQty), raw: s.openingQty });
    doc.summary.push({ label: 'Total Inward Qty', value: fmtNumber(s.totalInQty), raw: s.totalInQty });
    doc.summary.push({ label: 'Total Outward Qty', value: fmtNumber(s.totalOutQty), raw: s.totalOutQty });
    doc.summary.push({ label: 'Closing Qty', value: fmtNumber(s.closingQty), raw: s.closingQty });
    if (showValues) {
        doc.summary.push({ label: 'Opening Value', value: `₹${fmtNumber(s.openingValue)}`, raw: s.openingValue, money: true });
        doc.summary.push({ label: 'Total Inward Value', value: `₹${fmtNumber(s.totalInValue)}`, raw: s.totalInValue, money: true });
        doc.summary.push({ label: 'Total Outward Value', value: `₹${fmtNumber(s.totalOutValue)}`, raw: s.totalOutValue, money: true });
        doc.summary.push({ label: 'Closing Value', value: `₹${fmtNumber(s.closingValue)}`, raw: s.closingValue, money: true });
    }
    doc.notes.push('Balance is the running stock quantity after each transaction, as recorded in the stock ledger for the selected period.');

    const opening = {};
    const totals = {};
    for (const c of columns) {
        opening[c.key] = '';
        totals[c.key] = '';
    }
    opening.date = meta.periodFromDmy || '';
    opening.voucherType = 'Opening Balance';
    opening.runningStock = fmtNumber(s.openingQty);
    if (visible.has('remarks') && showValues) opening.remarks = `Opening Stock Value: ₹${fmtNumber(s.openingValue)}`;

    totals.voucherType = 'PERIOD TOTALS';
    if (visible.has('inQty')) totals.inQty = fmtNumber(s.totalInQty);
    if (visible.has('inValue')) totals.inValue = `₹${fmtNumber(s.totalInValue)}`;
    if (visible.has('outQty')) totals.outQty = fmtNumber(s.totalOutQty);
    if (visible.has('outValue')) totals.outValue = `₹${fmtNumber(s.totalOutValue)}`;
    if (visible.has('runningStock')) totals.runningStock = fmtNumber(s.closingQty);

    doc.leadRows = [columns.map((c) => opening[c.key])];
    doc.trailRows = [columns.map((c) => totals[c.key])];
    return doc;
}

const metaList = (meta) => [
    { label: 'Financial Year', value: meta.fyLabel },
    { label: 'Period', value: meta.periodText },
    ...(meta.filters || []),
    { label: 'Generated', value: meta.generatedAt },
];

// ─── PDF ─────────────────────────────────────────────────────────────────────

const PDF_LAYOUTS = [
    { orientation: 'portrait', fontPt: 8.5, maxColumns: 9 },
    { orientation: 'landscape', fontPt: 8.5 },
    { orientation: 'landscape', fontPt: 7.5 },
    { orientation: 'landscape', fontPt: 6.5 },
    { orientation: 'landscape', fontPt: 6.5, wrapNumbers: true },
    { orientation: 'landscape', fontPt: 6.5, wrapNumbers: true, breakAnywhere: true },
];

let pdfActive = null;
let pdfWaiting = 0;
const MAX_PDF_WAITING = 2;

/** One Chrome at a time for these reports; a short queue, then a friendly "busy" error. */
async function withPdfSlot(task) {
    if (pdfActive && pdfWaiting >= MAX_PDF_WAITING) {
        const err = new Error('Another stock report PDF is being generated. Please try again in a moment.');
        err.statusCode = 429;
        throw err;
    }
    pdfWaiting += 1;
    try {
        while (pdfActive) {
            try { await pdfActive; } catch { /* previous job's error is not ours */ }
        }
    } finally {
        pdfWaiting -= 1;
    }
    const job = (async () => task())();
    pdfActive = job;
    try {
        return await job;
    } finally {
        if (pdfActive === job) pdfActive = null;
    }
}

export async function renderStockReportPdf(doc, { logoBase64 = '' } = {}) {
    const htmlDoc = {
        company: { name: doc.companyName, logoBase64 },
        title: doc.title,
        subtitle: doc.subtitle,
        meta: metaList(doc.meta),
        summary: doc.summary,
        notes: doc.notes,
        columns: doc.columns.map((c) => ({ key: c.key, label: c.label, numeric: NUMERIC_TYPES.has(c.type), nowrap: !!c.nowrap || c.type === 'date' })),
        rows: doc.dataRows.map((r, i) => doc.columns.map((c) => pdfCellText(c, c.value(r, i)))),
        leadRows: doc.leadRows,
        trailRows: doc.trailRows,
    };
    const expectedRows = htmlDoc.rows.length;
    const footerTemplate = buildStockReportFooter({ companyName: doc.companyName, title: doc.title });

    return withPdfSlot(async () => {
        const browser = await puppeteer.launch(getBomPdfLaunchOptions());
        try {
            const page = await browser.newPage();
            await page.emulateMediaType('print');
            await page.setViewport({ width: 1200, height: 1600 });
            const layouts = PDF_LAYOUTS.filter((l) => !l.maxColumns || doc.columns.length <= l.maxColumns);
            let chosen = null;
            for (const layout of layouts) {
                await page.setContent(buildStockReportHtml(htmlDoc, layout), { waitUntil: 'load', timeout: 60000 });
                await page.waitForFunction(() => document.body.getAttribute('data-ready') === '1', { timeout: 20000 });
                const check = await page.evaluate(() => ({
                    overflow: Number(document.body.getAttribute('data-overflow') || 0),
                    rows: Number(document.body.getAttribute('data-rows') || 0),
                }));
                if (check.rows !== expectedRows) {
                    throw new Error(`Stock report PDF row check failed (${check.rows}/${expectedRows})`);
                }
                if (check.overflow === 0) {
                    chosen = layout;
                    break;
                }
            }
            if (!chosen) throw new Error('Stock report PDF layout check failed: columns do not fit on A4. Hide some columns and try again.');
            const pdf = await page.pdf({
                format: 'A4',
                landscape: chosen.orientation === 'landscape',
                printBackground: true,
                preferCSSPageSize: false,
                // Tagged (accessibility) output is ~15x larger for long tables and strains Render memory.
                tagged: false,
                displayHeaderFooter: true,
                headerTemplate: '<div></div>',
                footerTemplate,
                margin: { top: '8mm', right: '7.5mm', bottom: '12mm', left: '7.5mm' },
            });
            return { buffer: Buffer.from(pdf), layout: chosen };
        } finally {
            await browser.close();
        }
    });
}

// ─── EXCEL ───────────────────────────────────────────────────────────────────

const NUM_FMT = { qty: '#,##0.00', money: '#,##0.00', int: '0' };

export async function renderStockReportXlsx(doc) {
    const wb = new ExcelJS.Workbook();
    wb.creator = doc.companyName || 'JSK CRM';
    wb.created = new Date();
    const ws = wb.addWorksheet(safeExcelSheetName(doc.title.slice(0, 31)));
    const nCols = Math.max(1, doc.columns.length);

    const addInfo = (text, opts = {}) => {
        const row = ws.addRow([excelText(text)]);
        row.getCell(1).font = { bold: !!opts.bold, size: opts.size || 10, color: opts.color ? { argb: opts.color } : undefined, italic: !!opts.italic };
        if (nCols > 1) ws.mergeCells(row.number, 1, row.number, nCols);
        row.getCell(1).alignment = { wrapText: !!opts.wrap, vertical: 'top' };
        return row;
    };

    addInfo(doc.companyName, { bold: true, size: 14, color: 'FF1F4E79' });
    addInfo(doc.title, { bold: true, size: 12 });
    if (doc.subtitle) addInfo(doc.subtitle, { italic: true, color: 'FF4B5563' });
    for (const m of metaList(doc.meta)) {
        if (m.value === undefined || m.value === null || m.value === '') continue;
        addInfo(`${m.label}: ${m.value}`);
    }
    for (const n of doc.notes) addInfo(n, { italic: true, color: 'FF374151' });

    if (doc.summary.length) {
        ws.addRow([]);
        for (const s of doc.summary) {
            const row = ws.addRow([excelText(s.label), toNumberOrNull(s.raw) ?? excelText(s.value)]);
            row.getCell(1).font = { bold: true };
            if (typeof row.getCell(2).value === 'number') row.getCell(2).numFmt = s.money ? NUM_FMT.money : (Number.isInteger(s.raw) ? '0' : NUM_FMT.qty);
        }
    }
    if (doc.report === 'ledger' && doc.leadRows.length) {
        const opening = doc.summary.find((s) => s.label === 'Opening Qty');
        const row = ws.addRow([excelText(`Opening Balance as on ${doc.meta.periodFromDmy || '—'}`), toNumberOrNull(opening?.raw)]);
        row.getCell(1).font = { bold: true };
        row.getCell(2).numFmt = NUM_FMT.qty;
    }

    ws.addRow([]);
    const header = ws.addRow(doc.columns.map((c) => c.label));
    header.eachCell((cell, colNumber) => {
        cell.font = { bold: true, color: { argb: 'FFFFFFFF' } };
        cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1F4E79' } };
        cell.alignment = { vertical: 'middle', wrapText: true, horizontal: NUMERIC_TYPES.has(doc.columns[colNumber - 1]?.type) ? 'right' : 'left' };
        cell.border = { bottom: { style: 'thin', color: { argb: 'FF94A3B8' } } };
    });
    const headerRowNumber = header.number;

    const widths = doc.columns.map((c) => Math.max(String(c.label).length + 2, c.type === 'date' ? 12 : 6));
    doc.dataRows.forEach((r, i) => {
        const values = doc.columns.map((c, ci) => {
            const raw = c.value(r, i);
            let v;
            if (NUMERIC_TYPES.has(c.type)) v = toNumberOrNull(raw);
            else if (c.type === 'date') v = excelCalendarDate(raw);
            else v = excelText(raw);
            const len = v instanceof Date ? 10 : String(v ?? '').length;
            widths[ci] = Math.max(widths[ci], Math.min(len + 2, 60));
            return v;
        });
        const row = ws.addRow(values);
        doc.columns.forEach((c, ci) => {
            const cell = row.getCell(ci + 1);
            if (NUM_FMT[c.type]) cell.numFmt = NUM_FMT[c.type];
            else if (c.type === 'date') cell.numFmt = 'dd-mm-yyyy';
            else cell.alignment = { wrapText: true, vertical: 'top' };
        });
    });
    const lastDataRow = headerRowNumber + doc.dataRows.length;

    ws.autoFilter = { from: { row: headerRowNumber, column: 1 }, to: { row: Math.max(headerRowNumber, lastDataRow), column: nCols } };
    ws.views = [{ state: 'frozen', ySplit: headerRowNumber }];
    widths.forEach((w, i) => { ws.getColumn(i + 1).width = clampExcelColumnWidth(w, 12); });

    if (doc.dataRows.length === 0) {
        const row = ws.addRow(['No records found for the selected filters.']);
        row.getCell(1).font = { italic: true, color: { argb: 'FF64748B' } };
    }

    if (doc.report === 'ledger' && doc.trailRows.length) {
        ws.addRow([]);
        const s = Object.fromEntries(doc.summary.map((x) => [x.label, x.raw]));
        const totalsByKey = {
            inQty: s['Total Inward Qty'],
            inValue: s['Total Inward Value'],
            outQty: s['Total Outward Qty'],
            outValue: s['Total Outward Value'],
            runningStock: s['Closing Qty'],
        };
        const values = doc.columns.map((c) => {
            if (c.key === 'voucherType') return 'PERIOD TOTALS';
            return c.key in totalsByKey ? toNumberOrNull(totalsByKey[c.key]) : null;
        });
        const row = ws.addRow(values);
        row.font = { bold: true };
        doc.columns.forEach((c, ci) => {
            if (NUM_FMT[c.type]) row.getCell(ci + 1).numFmt = NUM_FMT[c.type];
        });
    }

    const buffer = Buffer.from(await wb.xlsx.writeBuffer());
    await validateGeneratedXlsxBuffer(buffer, { expectedSheetCount: 1 });
    return buffer;
}

// ─── FILE NAME ───────────────────────────────────────────────────────────────

export function buildStockExportFileName({ fileTitle, dateFrom, dateTo, itemCode, ext }) {
    const from = ymdToDmy(dateFrom);
    const to = ymdToDmy(dateTo);
    const period = from && to ? `${from}_to_${to}` : from ? `from_${from}` : to ? `to_${to}` : 'All_Dates';
    const parts = [fileTitle, itemCode, period].filter(Boolean).join('_');
    const safe = parts.replace(/[^A-Za-z0-9._-]+/g, '_').replace(/_+/g, '_').replace(/^_|_$/g, '');
    return `${safe || 'Stock_Report'}.${ext}`;
}
