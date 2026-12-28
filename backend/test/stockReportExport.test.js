/**
 * Raw Material / Finished Goods / Stock Movement Ledger exports — focused checks.
 * Run: node --test backend/test/stockReportExport.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import ExcelJS from 'exceljs';
import {
    STOCK_EXPORT_COLUMNS,
    resolveExportColumns,
    buildStockExportDocument,
    renderStockReportXlsx,
    renderStockReportPdf,
    buildStockExportFileName,
    formatDateDmy,
    excelCalendarDate,
} from '../src/services/stockReportExport.service.js';
import { buildStockReportHtml } from '../src/templates/stockReportPrintHtml.js';
import { resolveBomPdfExecutablePath } from '../src/utils/bomPdfLaunch.util.js';

const require = createRequire(import.meta.url);

const meta = (over = {}) => ({
    fyLabel: '2026-2027',
    periodText: '01-04-2026 to 28-12-2026',
    periodFromDmy: '01-04-2026',
    filters: [],
    generatedAt: '28-12-2026 10:00 IST',
    ...over,
});

const rawRow = (i, over = {}) => ({
    itemId: `id${i}`,
    itemCode: `RM-${String(i).padStart(5, '0')}X`,
    itemName: `Raw item ${i}`,
    itemType: 'TH',
    uom: 'NOS',
    openingQty: 10 + i,
    purchaseQty: 5,
    consumedQty: 2,
    returnedQty: 0,
    replacementQty: 0,
    rejectionQty: 0,
    closingQty: 13 + i,
    currentStock: 13 + i,
    stockValue: (13 + i) * 2.5,
    belowReorder: i % 3 === 0,
    ...over,
});

const ledgerRow = (i, over = {}) => ({
    _id: `l${i}`,
    date: new Date(Date.UTC(2026, 3, 19, 20, 0, 0) + i * 3600 * 1000),
    voucherType: i % 2 ? 'Sales Outward' : 'Purchase Inward',
    referenceNo: `REF-${String(i).padStart(6, '0')}X`,
    itemGroup: 'FINISHED_GOOD',
    stockSource: 'Manufacturing',
    partyName: `Party ${i}`,
    partyCode: `P${i}`,
    inQty: i % 2 ? 0 : 3,
    outQty: i % 2 ? 1 : 0,
    rate: 750,
    amount: i % 2 ? 750 : 2250,
    runningStock: 1000 + i,
    remarks: '',
    ...over,
});

describe('stock export columns', () => {
    it('keeps catalog order, drops unknown keys and always includes locked columns', () => {
        const cols = resolveExportColumns('raw', 'closingQty,bogus,__proto__,uom');
        assert.deepEqual(cols.map((c) => c.key), ['itemCode', 'itemName', 'uom', 'closingQty']);
        const ledger = resolveExportColumns('ledger', 'remarks');
        assert.deepEqual(ledger.map((c) => c.key), ['date', 'voucherType', 'referenceNo', 'remarks']);
    });

    it('falls back to all columns when nothing valid is requested', () => {
        assert.equal(resolveExportColumns('fg', '').length, STOCK_EXPORT_COLUMNS.fg.length);
        assert.equal(resolveExportColumns('fg', 'nope').length, STOCK_EXPORT_COLUMNS.fg.length);
    });

    it('rejects unknown reports', () => {
        assert.throws(() => resolveExportColumns('ageing', ''), /Unknown stock report/);
    });
});

describe('stock export document', () => {
    it('omits value and reorder summary when those columns are hidden', () => {
        const columns = resolveExportColumns('raw', 'itemCode,itemName,closingQty');
        const doc = buildStockExportDocument({ report: 'raw', payload: [rawRow(1), rawRow(2)], columns, meta: meta(), title: 'Raw', companyName: 'Co' });
        assert.deepEqual(doc.summary.map((s) => s.label), ['Total Items']);
        assert.ok(!doc.notes.join(' ').includes('Current Value'));
        const all = buildStockExportDocument({ report: 'raw', payload: [rawRow(1), rawRow(3)], columns: resolveExportColumns('raw', ''), meta: meta(), title: 'Raw', companyName: 'Co' });
        assert.deepEqual(all.summary.map((s) => s.label), ['Total Items', 'Total Current Value (Today)', 'Below Reorder (Today)']);
        assert.equal(all.summary[1].raw, Math.round((rawRow(1).stockValue + rawRow(3).stockValue) * 100) / 100);
        assert.equal(all.summary[2].raw, 1);
    });

    it('uses ledger summary and running balances exactly as returned', () => {
        const payload = {
            summary: { openingQty: 449, openingValue: 179600, totalInQty: 0, totalInValue: 0, totalOutQty: 218, totalOutValue: 150425, closingQty: 231, closingValue: 29175 },
            rows: [ledgerRow(1, { runningStock: 448 }), ledgerRow(3, { runningStock: 447 })],
        };
        const hiddenValues = buildStockExportDocument({ report: 'ledger', payload, columns: resolveExportColumns('ledger', 'inQty,outQty,runningStock,remarks'), meta: meta(), title: 'L', companyName: 'Co' });
        assert.ok(hiddenValues.summary.every((s) => !s.money));
        assert.ok(!JSON.stringify(hiddenValues.leadRows).includes('₹'));
        assert.ok(!JSON.stringify(hiddenValues.trailRows).includes('₹'));
        const withValues = buildStockExportDocument({ report: 'ledger', payload, columns: resolveExportColumns('ledger', ''), meta: meta(), title: 'L', companyName: 'Co' });
        const cols = withValues.columns.map((c) => c.key);
        assert.equal(withValues.leadRows[0][cols.indexOf('runningStock')], '449.00');
        assert.equal(withValues.trailRows[0][cols.indexOf('runningStock')], '231.00');
        assert.equal(withValues.trailRows[0][cols.indexOf('voucherType')], 'PERIOD TOTALS');
        const balance = withValues.columns.find((c) => c.key === 'runningStock');
        assert.deepEqual(withValues.dataRows.map((r, i) => balance.value(r, i)), [448, 447]);
    });
});

describe('stock export Excel', () => {
    it('writes numeric quantity cells, IST date cells, frozen header and AutoFilter', async () => {
        const columns = resolveExportColumns('ledger', '');
        const payload = { summary: { openingQty: 10, totalInQty: 3, totalOutQty: 1, closingQty: 12 }, rows: [ledgerRow(0), ledgerRow(1)] };
        const doc = buildStockExportDocument({ report: 'ledger', payload, columns, meta: meta(), title: 'Stock Movement Ledger', companyName: 'Co' });
        const wb = new ExcelJS.Workbook();
        await wb.xlsx.load(await renderStockReportXlsx(doc));
        const ws = wb.worksheets[0];
        const m = /([A-Z]+)(\d+):([A-Z]+)(\d+)/.exec(String(ws.autoFilter));
        assert.ok(m, 'autoFilter range present');
        const headerRow = Number(m[2]);
        assert.equal(Number(m[4]) - headerRow, 2);
        assert.equal(ws.views[0].state, 'frozen');
        assert.equal(ws.views[0].ySplit, headerRow);
        const header = ws.getRow(headerRow).values.slice(1);
        const first = ws.getRow(headerRow + 1);
        const dateCell = first.getCell(header.indexOf('Date') + 1).value;
        assert.ok(dateCell instanceof Date);
        assert.equal(dateCell.toISOString().slice(0, 10), '2026-04-20');
        assert.equal(typeof first.getCell(header.indexOf('Inward Qty') + 1).value, 'number');
        assert.equal(typeof first.getCell(header.indexOf('Balance') + 1).value, 'number');
        assert.equal(first.getCell(header.indexOf('Outward Qty') + 1).value, null);
    });

    it('neutralises formula injection and excludes hidden columns', async () => {
        const columns = resolveExportColumns('raw', 'itemCode,itemName,closingQty');
        const rows = [rawRow(1, { itemName: '=HYPERLINK("http://x","y")' }), rawRow(2, { itemCode: '+SUM(A1)' }), rawRow(4, { itemName: '\tTabbed' })];
        const doc = buildStockExportDocument({ report: 'raw', payload: rows, columns, meta: meta(), title: 'Raw Material Stock Report', companyName: 'Co' });
        const wb = new ExcelJS.Workbook();
        await wb.xlsx.load(await renderStockReportXlsx(doc));
        const ws = wb.worksheets[0];
        const texts = [];
        ws.eachRow((row) => row.eachCell((cell) => {
            if (cell.formula) texts.push('FORMULA');
            texts.push(String(cell.value ?? ''));
        }));
        assert.ok(!texts.includes('FORMULA'));
        assert.ok(texts.includes('\'=HYPERLINK("http://x","y")'));
        assert.ok(texts.includes("'+SUM(A1)"));
        assert.ok(texts.includes("'\tTabbed"));
        const joined = texts.join('|');
        for (const hidden of ['Current Value', 'Status', 'Purchase (GRN)', 'Low Stock']) assert.ok(!joined.includes(hidden), hidden);
    });

    it('produces a valid workbook for empty results', async () => {
        const doc = buildStockExportDocument({ report: 'fg', payload: [], columns: resolveExportColumns('fg', ''), meta: meta(), title: 'Finished Goods Stock Report', companyName: 'Co' });
        const wb = new ExcelJS.Workbook();
        await wb.xlsx.load(await renderStockReportXlsx(doc));
        const values = [];
        wb.worksheets[0].eachRow((row) => values.push(String(row.getCell(1).value ?? '')));
        assert.ok(values.some((v) => v.includes('No records found')));
    });
});

describe('stock export helpers', () => {
    it('builds meaningful, safe file names', () => {
        assert.equal(buildStockExportFileName({ fileTitle: 'Raw_Material_Stock_Report', dateFrom: '2026-04-01', dateTo: '2026-12-28', ext: 'pdf' }), 'Raw_Material_Stock_Report_01-04-2026_to_28-12-2026.pdf');
        assert.equal(buildStockExportFileName({ fileTitle: 'Stock_Movement_Ledger', dateFrom: '2026-04-01', dateTo: '2026-12-28', itemCode: 'A/B "C"', ext: 'xlsx' }), 'Stock_Movement_Ledger_A_B_C_01-04-2026_to_28-12-2026.xlsx');
        assert.equal(buildStockExportFileName({ fileTitle: 'Finished_Goods_Stock_Report', ext: 'pdf' }), 'Finished_Goods_Stock_Report_All_Dates.pdf');
    });

    it('formats dates in Asia/Kolkata', () => {
        assert.equal(formatDateDmy('2026-04-19T20:00:00.000Z'), '20-04-2026');
        assert.equal(excelCalendarDate('2026-04-19T18:29:00.000Z').toISOString().slice(0, 10), '2026-04-19');
    });

    it('escapes HTML in the print template', () => {
        const html = buildStockReportHtml({ company: { name: '<b>Co</b>' }, title: 'T', meta: [], summary: [], notes: [], columns: [{ key: 'a', label: 'A', numeric: false }], rows: [['<script>x</script>']] }, { orientation: 'portrait', fontPt: 8.5 });
        assert.ok(!html.includes('<script>x</script>'));
        assert.ok(html.includes('&lt;b&gt;Co&lt;/b&gt;'));
    });
});

const chromeAvailable = !!resolveBomPdfExecutablePath();

async function pdfPages(buffer) {
    const pdfParse = require('pdf-parse');
    const pages = [];
    await pdfParse(buffer, {
        pagerender: async (pageData) => {
            const tc = await pageData.getTextContent();
            const text = tc.items.map((i) => i.str).join(' ');
            pages.push(text);
            return text;
        },
    });
    return pages;
}

const squash = (s) => String(s).replace(/\s+/g, '');
const countOf = (hay, needle) => hay.split(needle).length - 1;

describe('stock export PDF (large data, Chrome)', { skip: !chromeAvailable && 'Chrome not available' }, () => {
    it('ledger: 3000 rows with long text — every row once, footer on every page, no blank pages', async () => {
        const longText = 'Long remark text that should wrap neatly within the cell without clipping or overflow ';
        const rows = Array.from({ length: 3000 }, (_, i) => ledgerRow(i, { partyName: `Party ${i} ${'Industries Private Limited '.repeat(2)}`, remarks: i % 7 === 0 ? longText.repeat(2) : '' }));
        const payload = { summary: { openingQty: 1000, totalInQty: 4500, totalOutQty: 1500, closingQty: 4000, openingValue: 1, totalInValue: 2, totalOutValue: 3, closingValue: 4 }, rows };
        const doc = buildStockExportDocument({ report: 'ledger', payload, columns: resolveExportColumns('ledger', ''), meta: meta(), title: 'Stock Movement Ledger', companyName: 'JSK Test Co' });
        const started = Date.now();
        const { buffer, layout } = await renderStockReportPdf(doc);
        const ms = Date.now() - started;
        const pages = await pdfPages(buffer);
        const all = squash(pages.join(' '));
        const missing = rows.filter((r) => countOf(all, r.referenceNo) !== 1);
        assert.equal(missing.length, 0, `rows missing/duplicated: ${missing.slice(0, 3).map((r) => r.referenceNo)}`);
        pages.forEach((p, i) => {
            assert.ok(squash(p).includes(`Page${i + 1}of${pages.length}`), `footer on page ${i + 1}`);
            assert.ok(squash(p).replace(/Page\d+of\d+/, '').length > 200, `page ${i + 1} has content`);
        });
        assert.equal(layout.orientation, 'landscape');
        console.log(`[ledger 3000 rows] pages=${pages.length} bytes=${buffer.length} ms=${ms} font=${layout.fontPt}`);
    });

    it('raw material: 900 items with long names in portrait-friendly column set', async () => {
        const rows = Array.from({ length: 900 }, (_, i) => rawRow(i, { itemName: `${'Very long raw material description with many words '.repeat(3)}#${i}` }));
        const doc = buildStockExportDocument({ report: 'raw', payload: rows, columns: resolveExportColumns('raw', 'sr,itemCode,itemName,uom,openingQty,closingQty,currentStock'), meta: meta(), title: 'Raw Material Stock Report', companyName: 'JSK Test Co' });
        const { buffer, layout } = await renderStockReportPdf(doc);
        const pages = await pdfPages(buffer);
        const all = squash(pages.join(' '));
        const missing = rows.filter((r) => countOf(all, r.itemCode) !== 1);
        assert.equal(missing.length, 0);
        assert.equal(layout.orientation, 'portrait');
        pages.forEach((p, i) => assert.ok(squash(p).includes(`Page${i + 1}of${pages.length}`)));
        console.log(`[raw 900 rows portrait] pages=${pages.length} bytes=${buffer.length}`);
    });

    it('empty result renders a single "No records found" page', async () => {
        const doc = buildStockExportDocument({ report: 'fg', payload: [], columns: resolveExportColumns('fg', ''), meta: meta(), title: 'Finished Goods Stock Report', companyName: 'JSK Test Co' });
        const { buffer } = await renderStockReportPdf(doc);
        const pages = await pdfPages(buffer);
        assert.equal(pages.length, 1);
        assert.ok(pages[0].includes('No records found'));
    });
});
