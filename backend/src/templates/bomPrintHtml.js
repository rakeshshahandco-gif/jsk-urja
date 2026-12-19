/**
 * BOM PDF/print HTML — presentation only.
 * Uses stored BOM quantities, rates and costing totals. No new formulas.
 */

const esc = (value) => String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

const money = (n) => Number(n || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const fmtDate = (d) => (d ? new Date(d).toLocaleDateString('en-GB') : '—');

export const BOM_PRINT_ITEMS_WITH_AMOUNT = 30;
export const BOM_PRINT_ITEMS_WITHOUT_AMOUNT = 33;
export const BOM_PRINT_LAST_PAGE_RESERVE_WITH_AMOUNT = 6;
export const BOM_PRINT_LAST_PAGE_RESERVE_WITHOUT_AMOUNT = 7;

function itemName(it = {}) {
    return String(it.itemName || it.itemId?.itemName || '').trim() || '—';
}
function itemCode(it = {}) {
    return String(it.itemCode || it.itemId?.itemCode || '').trim() || '—';
}
function itemUom(it = {}) {
    return String(it.uom || it.itemId?.uom || 'NOS').trim() || 'NOS';
}

export function bomPrintRowUnits(item = {}, includeCost = false) {
    const desc = itemName(item);
    const remarks = String(item.remarks || '').trim();
    const descWidth = includeCost ? 26 : 40;
    const remWidth = includeCost ? 16 : 26;
    const descLines = Math.max(1, Math.ceil(desc.length / descWidth));
    const remLines = remarks ? Math.max(1, Math.ceil(remarks.length / remWidth)) : 1;
    return Math.min(4, Math.max(descLines, remLines));
}

export function paginateBomPrintItems(items = [], includeCost = false) {
    const list = Array.isArray(items) ? items : [];
    const perPage = includeCost ? BOM_PRINT_ITEMS_WITH_AMOUNT : BOM_PRINT_ITEMS_WITHOUT_AMOUNT;
    const lastReserve = includeCost ? BOM_PRINT_LAST_PAGE_RESERVE_WITH_AMOUNT : BOM_PRINT_LAST_PAGE_RESERVE_WITHOUT_AMOUNT;
    if (!list.length) return [[]];

    const pages = [];
    let current = [];
    let units = 0;

    const pushPage = () => {
        if (current.length) pages.push(current);
        current = [];
        units = 0;
    };

    list.forEach((item) => {
        const next = bomPrintRowUnits(item, includeCost);
        if (current.length && (current.length >= perPage || units + next > perPage)) {
            pushPage();
        }
        current.push(item);
        units += next;
    });
    pushPage();

    const last = pages[pages.length - 1];
    const lastUnits = last.reduce((s, it) => s + bomPrintRowUnits(it, includeCost), 0);
    if (lastUnits + lastReserve > perPage && last.length > 4) {
        const moved = [];
        while (last.length > 4 && last.reduce((s, it) => s + bomPrintRowUnits(it, includeCost), 0) + lastReserve > perPage) {
            moved.unshift(last.pop());
        }
        if (moved.length) pages.push(moved);
    } else if (pages.length > 1 && last.length <= 2) {
        const prev = pages[pages.length - 2];
        while (last.length < 4 && prev.length > 4) last.unshift(prev.pop());
    }
    return pages.filter((page, idx) => page.length || idx === 0);
}

function productOf(bom = {}) {
    const fp = bom.finishedProductId || {};
    return {
        name: fp.itemName || bom.finishedProductName || '—',
        code: fp.itemCode || bom.finishedProductCode || '—',
        uom: fp.uom || 'NOS',
    };
}

function headerHtml({ bom, company, logoBase64, includeCost, pageIdx, compact }) {
    const product = productOf(bom);
    const outputType = includeCost ? 'COSTING BOM' : 'PRODUCTION BOM';
    return `<header class="head${compact ? ' compact' : ''}">
        <div class="logo">${logoBase64 ? `<img src="${logoBase64}" alt="logo" />` : ''}</div>
        <div>
            <div class="cname">${esc(company.companyName || '')}</div>
            ${compact ? `<div class="cmeta">${company.gstNumber ? `GSTIN: ${esc(company.gstNumber)}` : ''}</div>` : `<div class="cmeta">
                ${company.address ? `<div>${esc(company.address)}</div>` : ''}
                <div>${esc([company.city, company.state].filter(Boolean).join(', '))}${company.pincode ? ` - ${esc(company.pincode)}` : ''}</div>
                <div>${company.phone ? `Phone: ${esc(company.phone)}` : ''}${company.phone && company.email ? ' | ' : ''}${company.email ? `Email: ${esc(company.email)}` : ''}</div>
                ${company.gstNumber ? `<div><strong>GSTIN: ${esc(company.gstNumber)}</strong></div>` : ''}
            </div>`}
        </div>
        <div class="doc">
            <h1>BILL OF MATERIAL</h1>
            <div class="otype">${esc(outputType)}</div>
            <div class="bno">${esc(bom.bomNumber || '')}</div>
            <div>Version: ${esc(bom.version || '—')}</div>
        </div>
    </header>
    <div class="meta">
        <div><span>Finished Product</span><strong>${esc(product.name)}</strong><em>${esc(product.code)}</em></div>
        <div><span>Version</span><strong>${esc(bom.version || '—')}</strong></div>
        <div><span>Revision Date</span><strong>${fmtDate(bom.revisionDate)}</strong></div>
        <div><span>Status</span><strong>${esc(bom.status || '—')}</strong></div>
        <div><span>Prod. Qty</span><strong>${esc(bom.productionQuantity)} ${esc(product.uom)}</strong></div>
        <div><span>BOM Type</span><strong>${esc(bom.bomType || '—')}</strong></div>
    </div>`;
}

function colgroup(includeCost) {
    if (includeCost) {
        return `<colgroup>
            <col style="width:4%"><col style="width:13.5%"><col style="width:19.5%"><col style="width:6.5%">
            <col style="width:6%"><col style="width:5.5%"><col style="width:8%"><col style="width:10%">
            <col style="width:6%"><col style="width:8%"><col style="width:13%">
        </colgroup>`;
    }
    return `<colgroup>
        <col style="width:5%"><col style="width:16%"><col style="width:31%"><col style="width:9%">
        <col style="width:7%"><col style="width:7%"><col style="width:7%"><col style="width:18%">
    </colgroup>`;
}

function tableHead(includeCost) {
    if (includeCost) {
        return `<tr>
            <th>Sr</th><th>Item Code</th><th>Item Description</th><th>Type</th>
            <th>Qty</th><th>UOM</th><th>Rate</th><th>Material Cost</th>
            <th>Points</th><th>Labour</th><th>Remarks / PCB Ref</th>
        </tr>`;
    }
    return `<tr>
        <th>Sr</th><th>Item Code</th><th>Item Description</th><th>Type</th>
        <th>Qty</th><th>UOM</th><th>Points</th><th>Remarks / PCB Ref</th>
    </tr>`;
}

function itemRow(it, sr, includeCost) {
    const costCells = includeCost
        ? `<td class="num">${money(it.rate)}</td><td class="num">${money(it.totalCost)}</td>`
        : '';
    const labourCell = includeCost ? `<td class="num">${money(it.pointsLabourCost)}</td>` : '';
    return `<tr>
        <td class="ctr">${sr}</td>
        <td class="code">${esc(itemCode(it))}</td>
        <td>${esc(itemName(it))}</td>
        <td class="ctr">${esc(it.componentType || '—')}</td>
        <td class="num">${esc(it.quantity)}</td>
        <td class="ctr">${esc(itemUom(it))}</td>
        ${costCells}
        <td class="ctr">${esc(it.points || 0)}</td>
        ${labourCell}
        <td>${esc(it.remarks || '')}</td>
    </tr>`;
}

function renderPageRows(pageItems, serialStart, includeCost, bom) {
    const sectionCount = parseInt(bom.sectionCount, 10) || 1;
    if (sectionCount <= 1) {
        return pageItems.map((it, i) => itemRow(it, serialStart + i + 1, includeCost)).join('');
    }
    let html = '';
    let lastSection = null;
    pageItems.forEach((it, i) => {
        const no = Number(it.sectionNo) || 1;
        if (no !== lastSection) {
            const name = it.sectionName || `Section ${no}`;
            html += `<tr class="sec"><td colspan="${includeCost ? 11 : 8}">Section ${esc(no)}: ${esc(name)}</td></tr>`;
            lastSection = no;
        }
        html += itemRow(it, serialStart + i + 1, includeCost);
    });
    return html;
}

function summaryHtml(bom, includeCost) {
    const processBits = Object.entries(bom.processes || {})
        .filter(([, v]) => v)
        .map(([k]) => esc(k.replace(/([A-Z])/g, ' $1').trim()))
        .join(', ');
    const remarks = bom.remarks
        ? `<div class="slabel">BOM Remarks</div><div>${esc(bom.remarks)}</div>`
        : '';
    const flow = processBits
        ? `<div class="slabel" style="margin-top:1.5mm">Manufacturing Flow</div><div>${processBits}</div>`
        : '';

    const textileRows = includeCost && Array.isArray(bom.textileProcessLabourCosts) && bom.textileProcessLabourCosts.length
        ? `<div class="slabel" style="margin-top:1.5mm">Process Labour</div>
           ${bom.textileProcessLabourCosts.map((row) => `<div>${esc(row.processName || '')} — ${money(row.amount)}</div>`).join('')}`
        : '';

    if (!includeCost) {
        return `<div class="close">
            <div>${remarks}${flow}</div>
            <div class="sign">
                <div class="signhead">Authorization</div>
                <div class="signgrid">
                    <div>Prepared By</div><div>Production Head</div><div>Authorized By</div>
                </div>
            </div>
        </div>`;
    }

    const labourLabel = bom.totalTextileProcessLabourCost ? 'Process Labour Cost' : 'Labour Cost';
    const labourValue = bom.totalTextileProcessLabourCost || bom.totalPointsLabourCost;
    return `<div class="summary">
        <div class="notes">${remarks}${flow}${textileRows}</div>
        <table class="totals">
            <tr><td class="lbl">Raw Material Cost</td><td class="val">${money(bom.totalRawMaterialCost)}</td></tr>
            <tr><td class="lbl">${labourLabel}</td><td class="val">${money(labourValue)}</td></tr>
            ${bom.totalProcessCost ? `<tr><td class="lbl">Process Cost</td><td class="val">${money(bom.totalProcessCost)}</td></tr>` : ''}
            ${bom.overheadCost ? `<tr><td class="lbl">Overhead Cost</td><td class="val">${money(bom.overheadCost)}</td></tr>` : ''}
            ${bom.labourCost ? `<tr><td class="lbl">Other Labour Cost</td><td class="val">${money(bom.labourCost)}</td></tr>` : ''}
            <tr class="grand"><td class="lbl">Final Unit Cost</td><td class="val">${money(bom.finalProductionCostPerUnit)}</td></tr>
        </table>
    </div>
    <div class="signrow">
        <div>Prepared By</div><div>Production Head</div><div>Authorized By</div>
    </div>`;
}

export function buildBomPrintHtml(bom, company = {}, { logoBase64 = '', includeCost = false } = {}) {
    const items = bom.components || [];
    const pages = paginateBomPrintItems(items, includeCost);
    const pageHtml = pages.map((pageItems, pageIdx) => {
        const isFirst = pageIdx === 0;
        const isLast = pageIdx === pages.length - 1;
        const serialStart = pages.slice(0, pageIdx).reduce((sum, page) => sum + page.length, 0);
        return `<section class="page">
            ${headerHtml({ bom, company, logoBase64, includeCost, pageIdx, compact: !isFirst })}
            <table class="items">
                ${colgroup(includeCost)}
                <thead>${tableHead(includeCost)}</thead>
                <tbody>${renderPageRows(pageItems, serialStart, includeCost, bom)}</tbody>
            </table>
            ${!isLast ? '<div class="continued">Continued on next page...</div>' : summaryHtml(bom, includeCost)}
            <footer class="foot">
                <span>${esc(bom.bomNumber || '')}</span>
                <span>${includeCost ? 'Costing BOM' : 'Production BOM'}</span>
                <span>Page ${pageIdx + 1} of ${pages.length}</span>
            </footer>
        </section>`;
    }).join('');

    return `<!DOCTYPE html>
<html>
<head>
<meta charset="UTF-8" />
<title>${esc(bom.bomNumber || 'BOM')} ${includeCost ? 'Costing' : 'Production'}</title>
<style>
  * { box-sizing: border-box; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  body { margin: 0; padding: 0; background: #fff; color: #000; font-family: Arial, Helvetica, sans-serif; }
  .page { width: 210mm; min-height: 297mm; padding: 7.5mm; display: flex; flex-direction: column; page-break-after: always; }
  .page:last-child { page-break-after: auto; }
  .head { display: grid; grid-template-columns: 18mm 1fr 48mm; gap: 3mm; border-bottom: 1.5px solid #000; padding-bottom: 1.6mm; margin-bottom: 1.6mm; }
  .head.compact { grid-template-columns: 14mm 1fr 46mm; }
  .logo img { max-height: 48px; max-width: 18mm; object-fit: contain; }
  .head.compact .logo img { max-height: 32px; }
  .cname { font-size: 12pt; font-weight: 800; line-height: 1.15; }
  .cmeta { font-size: 7.5pt; line-height: 1.25; margin-top: 0.5mm; }
  .doc { text-align: right; font-size: 8pt; }
  .doc h1 { margin: 0; font-size: 12pt; }
  .otype { font-size: 8pt; font-weight: 800; letter-spacing: 0.04em; margin-top: 0.4mm; }
  .bno { font-size: 10pt; font-weight: 800; margin: 0.4mm 0; }
  .meta { display: grid; grid-template-columns: 1.6fr repeat(5, 1fr); border: 1px solid #000; margin-bottom: 1.6mm; }
  .meta > div { padding: 1mm 1.4mm; border-right: 0.4pt solid #000; font-size: 7.5pt; }
  .meta > div:last-child { border-right: none; }
  .meta span { display: block; font-size: 6.5pt; font-weight: 800; text-transform: uppercase; color: #334155; }
  .meta strong { display: block; font-size: 8pt; }
  .meta em { display: block; font-style: normal; font-family: Consolas, monospace; font-size: 7.5pt; }
  table.items { width: 100%; border-collapse: collapse; table-layout: fixed; }
  table.items th, table.items td { border: 0.4pt solid #000; padding: 0.55mm 0.9mm; vertical-align: top; font-size: 7.6pt; overflow-wrap: break-word; word-break: normal; }
  table.items th { background: #dbeafe; font-size: 7pt; text-align: center; font-weight: 800; }
  table.items td.ctr { text-align: center; }
  table.items td.num { text-align: right; }
  table.items td.code { font-family: Consolas, monospace; font-size: 7pt; }
  table.items tr { break-inside: avoid; page-break-inside: avoid; }
  table.items tr.sec td { background: #f1f5f9; font-weight: 800; font-size: 7.5pt; }
  .continued { font-size: 8pt; font-style: italic; margin-top: 1mm; }
  .summary { display: grid; grid-template-columns: 1.15fr 0.85fr; border: 1px solid #000; border-top: none; }
  .notes { padding: 1.6mm 2mm; border-right: 1px solid #000; font-size: 8pt; }
  .slabel { font-size: 7.5pt; font-weight: 800; text-transform: uppercase; }
  table.totals { width: 100%; border-collapse: collapse; }
  table.totals td { border-bottom: 0.4pt solid #999; padding: 1mm 2mm; font-size: 8pt; }
  table.totals td.lbl { text-align: right; font-weight: 700; }
  table.totals td.val { text-align: right; width: 28mm; font-weight: 700; }
  table.totals tr.grand td { background: #dcfce7; font-size: 9.5pt; font-weight: 800; }
  .signrow { display: grid; grid-template-columns: 1fr 1fr 1fr; gap: 8mm; margin-top: 8mm; text-align: center; font-size: 8pt; font-weight: 800; }
  .signrow div { border-top: 1px solid #000; padding-top: 1mm; }
  .close { display: grid; grid-template-columns: 1.2fr 0.8fr; gap: 3mm; margin-top: 2mm; }
  .sign { border: 1px solid #000; min-height: 22mm; }
  .signhead { border-bottom: 1px solid #000; text-align: center; font-size: 8pt; font-weight: 800; padding: 1mm; }
  .signgrid { display: grid; grid-template-columns: 1fr 1fr 1fr; gap: 2mm; padding: 8mm 2mm 2mm; text-align: center; font-size: 7.5pt; font-weight: 800; }
  .foot { margin-top: auto; padding-top: 1.4mm; border-top: 1px solid #000; display: flex; justify-content: space-between; font-size: 8pt; font-weight: 700; }
  @page { size: A4 portrait; margin: 0; }
</style>
</head>
<body>${pageHtml}</body>
</html>`;
}

export function bomPrintHtmlContainsCostLeak(html) {
    const text = String(html || '');
    return /Material Cost|Final Unit Cost|Raw Material Cost|Labour Cost|<th>Rate<\/th>|<th>Labour<\/th>/i.test(text);
}
