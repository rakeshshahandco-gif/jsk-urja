/**
 * BOM PDF/print HTML — presentation only.
 * Uses stored BOM quantities, rates and costing totals. No new formulas.
 *
 * Layout: A4 portrait, 7.5 mm margins applied by the PDF renderer (page.pdf margin / @page),
 * so each page box is the printable area (195 x 281 mm, 1 mm below the 282 mm printable height).
 * Pagination runs inside Chrome against measured row heights (wrapped descriptions / PCB refs).
 */

const esc = (value) => String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

const money = (n) => Number(n || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const fmtDate = (d) => (d ? new Date(d).toLocaleDateString('en-GB') : '—');
const num = (n) => Number(n) || 0;

export const BOM_PAGE_LAYOUT = {
    pageWidthMm: 195,
    pageHeightMm: 281,
    marginMm: 7.5,
    safetyMm: 1.5,
    tailRows: 3,
};

function itemName(it = {}) {
    return String(it.itemName || it.itemId?.itemName || '').trim() || '—';
}
function itemCode(it = {}) {
    return String(it.itemCode || it.itemId?.itemCode || '').trim() || '—';
}
function itemUom(it = {}) {
    return String(it.uom || it.itemId?.uom || 'NOS').trim() || 'NOS';
}

function productOf(bom = {}) {
    const fp = bom.finishedProductId && typeof bom.finishedProductId === 'object' ? bom.finishedProductId : {};
    return {
        name: fp.itemName || bom.finishedProductName || '—',
        code: fp.itemCode || bom.finishedProductCode || '—',
        uom: fp.uom || 'NOS',
    };
}

function sectionTitle(no, name) {
    return `SECTION ${esc(no)} — ${esc(name || `Section ${no}`)}`;
}

/**
 * Pure page packer, also injected into the HTML (via toString) and run in Chrome with measured heights.
 * blocks: [{ kind: 'sec' | 'row', sec, h }]
 * layout: { firstAvail, nextAvail, contNoteH, closeH, contSecH, tailRows, continuedSections }
 * Returns pages: [[{ kind: 'sec' | 'row' | 'cont', index?, sec }]]
 */
export function paginateBomBlocks(blocks, layout) {
    const pages = [];
    let cur = { first: true, items: [], used: 0 };
    let currentSec = null;
    const avail = (p) => (p.first ? layout.firstAvail : layout.nextAvail);
    const hasContent = (p) => p.items.some((x) => x.kind !== 'cont');
    const rowIdx = [];
    blocks.forEach((b, i) => { if (b.kind === 'row') rowIdx.push(i); });
    let tailStart = rowIdx.length ? rowIdx[Math.max(0, rowIdx.length - (layout.tailRows || 3))] : blocks.length;
    if (tailStart > 0 && blocks[tailStart - 1] && blocks[tailStart - 1].kind === 'sec') tailStart -= 1;

    const newPage = (nextBlock) => {
        pages.push(cur);
        cur = { first: false, items: [], used: 0 };
        if (layout.continuedSections && currentSec !== null && nextBlock && nextBlock.kind === 'row') {
            cur.items.push({ kind: 'cont', sec: currentSec });
            cur.used += layout.contSecH;
        }
    };

    for (let i = 0; i < blocks.length; i++) {
        const b = blocks[i];
        if (i === tailStart && hasContent(cur)) {
            let group = layout.closeH;
            for (let j = i; j < blocks.length; j++) group += blocks[j].h;
            const freshCap = layout.nextAvail - (layout.continuedSections ? layout.contSecH : 0);
            if (cur.used + group > avail(cur) && group <= freshCap) newPage(b);
        }
        let need = b.h;
        if (b.kind === 'sec') {
            const nx = blocks[i + 1];
            if (nx && nx.kind === 'row') need += nx.h;
        }
        if (hasContent(cur) && cur.used + need > avail(cur) - layout.contNoteH) newPage(b);
        if (b.kind === 'sec') currentSec = b.sec;
        cur.items.push({ kind: b.kind, index: i, sec: b.sec });
        cur.used += b.h;
    }
    if (hasContent(cur) && cur.used + layout.closeH > avail(cur)) newPage(null);
    pages.push(cur);
    return pages.map((p) => p.items);
}

function columns(includeCost) {
    if (includeCost) {
        return [
            ['Sr', '7mm'], ['Item Code', '24mm'], ['Item Description', ''], ['Type', '14.5mm'],
            ['Qty', '10mm'], ['UOM', '10mm'], ['Rate', '13mm'], ['Material Cost', '16mm'],
            ['Points', '12.5mm'], ['Labour Cost', '14mm'], ['Remarks / PCB Ref', '25mm'],
        ];
    }
    return [
        ['Sr', '9mm'], ['Item Code', '30mm'], ['Item Description', ''], ['Type', '14.5mm'],
        ['Qty', '12mm'], ['UOM', '11mm'], ['Points', '13mm'], ['Remarks / PCB Ref', '40mm'],
    ];
}

function colgroup(includeCost) {
    return `<colgroup>${columns(includeCost).map(([, w]) => `<col${w ? ` style="width:${w}"` : ''}>`).join('')}</colgroup>`;
}

function tableHead(includeCost) {
    return `<thead><tr>${columns(includeCost).map(([label]) => `<th>${label}</th>`).join('')}</tr></thead>`;
}

function itemRow(it, sr, includeCost) {
    const cost = (v) => (includeCost ? `<td class="num">${money(v)}</td>` : '');
    return `<tr data-kind="row" data-sec="${esc(it.sectionNo || 1)}">`
        + `<td class="ctr">${sr}</td>`
        + `<td class="code">${esc(itemCode(it))}</td>`
        + `<td>${esc(itemName(it))}</td>`
        + `<td class="ctr">${esc(it.componentType || '—')}</td>`
        + `<td class="num">${esc(it.quantity)}</td>`
        + `<td class="ctr">${esc(itemUom(it))}</td>`
        + cost(it.rate)
        + cost(it.totalCost)
        + `<td class="ctr">${esc(it.points || 0)}</td>`
        + cost(it.pointsLabourCost)
        + `<td>${esc(it.remarks || '')}</td>`
        + '</tr>';
}

function sectionRow(board, includeCost, continued = false) {
    const span = columns(includeCost).length;
    const tail = continued
        ? ' <span class="sec-note">(continued)</span>'
        : ` <span class="sec-note">(${board.componentCount} component${board.componentCount === 1 ? '' : 's'})</span>`;
    return `<tr data-kind="${continued ? 'cont' : 'sec'}" data-sec="${esc(board.sectionNo)}" class="sec${continued ? ' cont' : ''}">`
        + `<td colspan="${span}">${sectionTitle(board.sectionNo, board.sectionName)}${tail}</td></tr>`;
}

function companyAddressLines(company = {}) {
    const cityLine = [company.city, company.state].filter(Boolean).join(', ') + (company.pincode ? ` - ${company.pincode}` : '');
    const contact = [company.phone ? `Phone: ${company.phone}` : '', company.email ? `Email: ${company.email}` : ''].filter(Boolean).join('  |  ');
    return [company.address, cityLine.trim(), contact].filter((s) => String(s || '').trim());
}

function headerFull({ bom, company, logoBase64, includeCost, selection }) {
    const product = productOf(bom);
    const docType = includeCost ? 'COSTING BOM' : 'PRODUCTION BOM';
    return `<div class="hd">
        <div class="hd-logo">${logoBase64 ? `<img src="${logoBase64}" alt="Company logo" />` : ''}</div>
        <div class="hd-co">
            <div class="co-name">${esc(company.companyName || '')}</div>
            ${companyAddressLines(company).map((l) => `<div class="co-line">${esc(l)}</div>`).join('')}
            ${company.gstNumber ? `<div class="co-gst">GSTIN: ${esc(company.gstNumber)}</div>` : ''}
        </div>
        <div class="hd-doc">
            <div class="doc-title">BILL OF MATERIAL</div>
            <div class="doc-type">${docType}</div>
            <div class="doc-board">${esc(selection.label)}</div>
        </div>
    </div>
    <div class="meta">
        <div><span>BOM No.</span><strong class="mono">${esc(bom.bomNumber || '—')}</strong></div>
        <div class="span2"><span>Finished Product</span><strong>${esc(product.name)}</strong><em class="mono">${esc(product.code)}</em></div>
        <div><span>Version</span><strong>${esc(bom.version || '—')}</strong></div>
        <div><span>Revision Date</span><strong>${fmtDate(bom.revisionDate)}</strong></div>
        <div><span>Status</span><strong>${esc(bom.status || '—')}</strong></div>
        <div><span>Production Qty</span><strong>${esc(bom.productionQuantity ?? '—')} ${esc(product.uom)}</strong></div>
        <div><span>BOM Type</span><strong>${esc(bom.bomType || '—')}</strong></div>
        <div><span>Board / Section</span><strong>${esc(selection.label)}</strong></div>
        <div><span>Document</span><strong>${includeCost ? 'Costing BOM (With Amount)' : 'Production BOM (Without Amount)'}</strong></div>
    </div>`;
}

function headerCompact({ bom, company, logoBase64, includeCost, selection }) {
    return `<div class="hd hd-compact">
        <div class="hd-logo">${logoBase64 ? `<img src="${logoBase64}" alt="Company logo" />` : ''}</div>
        <div class="hd-co">
            <div class="co-name">${esc(company.companyName || '')}</div>
            ${company.gstNumber ? `<div class="co-gst">GSTIN: ${esc(company.gstNumber)}</div>` : ''}
        </div>
        <div class="hd-doc">
            <div class="doc-line"><b class="mono">${esc(bom.bomNumber || '')}</b> · ${esc(bom.version || '—')}</div>
            <div class="doc-line">${includeCost ? 'COSTING BOM' : 'PRODUCTION BOM'} · ${esc(selection.label)}</div>
        </div>
    </div>`;
}

function notesHtml(bom, includeCost) {
    const processBits = Object.entries(bom.processes || {})
        .filter(([, v]) => v)
        .map(([k]) => esc(k.replace(/([A-Z])/g, ' $1').trim()))
        .join(', ');
    let html = '';
    if (bom.remarks) html += `<div class="slabel">BOM Remarks</div><div>${esc(bom.remarks)}</div>`;
    if (processBits) html += `<div class="slabel">Manufacturing Flow</div><div>${processBits}</div>`;
    if (includeCost && Array.isArray(bom.textileProcessLabourCosts) && bom.textileProcessLabourCosts.length) {
        html += `<div class="slabel">Process Labour</div>${bom.textileProcessLabourCosts
            .map((row) => `<div>${esc(row.processName || '')} — ${money(row.amount)}</div>`).join('')}`;
    }
    return html;
}

function signaturesHtml() {
    return `<div class="signs"><div>Prepared By</div><div>Production Head</div><div>Authorized By</div></div>`;
}

function productionSummary(bom, selection) {
    const comps = bom.components || [];
    const totalPoints = comps.reduce((s, c) => s + num(c.points), 0);
    if (selection.mode === 'all' && selection.multiSection) {
        const rows = selection.boards.map((b) => `<tr><td>${sectionTitle(b.sectionNo, b.sectionName)}</td><td class="num">${b.componentCount}</td><td class="num">${b.totalPoints}</td></tr>`).join('');
        return `<table class="mini"><thead><tr><th>Board / Section</th><th>Components</th><th>Points</th></tr></thead><tbody>${rows}
            <tr class="tot"><td>All Boards — Complete BOM</td><td class="num">${comps.length}</td><td class="num">${totalPoints}</td></tr></tbody></table>`;
    }
    return `<table class="mini"><tbody>
        <tr><td>${selection.mode === 'single' ? `${sectionTitle(selection.sectionNo, selection.sectionName)} — Components` : 'Total Components'}</td><td class="num">${comps.length}</td></tr>
        <tr><td>Total Points</td><td class="num">${totalPoints}</td></tr></tbody></table>`;
}

function boardCosting(components, sectionNo) {
    const rows = components.filter((c) => (Number(c.sectionNo) || 1) === sectionNo);
    const material = rows.reduce((s, c) => s + num(c.totalCost), 0);
    const labour = rows.reduce((s, c) => s + num(c.pointsLabourCost), 0);
    const points = rows.reduce((s, c) => s + num(c.points), 0);
    return { count: rows.length, material, labour, points, total: material + labour };
}

function costingSummary(bom, selection) {
    const comps = bom.components || [];
    const labourLabel = bom.totalTextileProcessLabourCost ? 'Process Labour Cost' : 'Labour Cost';
    const labourValue = bom.totalTextileProcessLabourCost || bom.totalPointsLabourCost;
    const commonRows = [
        bom.totalProcessCost ? ['Process Cost', bom.totalProcessCost] : null,
        bom.overheadCost ? ['Overhead Cost', bom.overheadCost] : null,
        bom.labourCost ? ['Other Labour Cost', bom.labourCost] : null,
    ].filter(Boolean);

    if (selection.mode === 'single') {
        const b = boardCosting(comps, selection.sectionNo);
        return `<table class="totals">
            <tr class="cap"><td colspan="2">${sectionTitle(selection.sectionNo, selection.sectionName)} — Board Costing</td></tr>
            <tr><td class="lbl">Board Material Cost</td><td class="val">${money(b.material)}</td></tr>
            <tr><td class="lbl">Board Labour Cost (points)</td><td class="val">${money(b.labour)}</td></tr>
            <tr><td class="lbl">Board Total Points</td><td class="val">${b.points}</td></tr>
            <tr class="grand"><td class="lbl">Board Total Cost (Material + Labour)</td><td class="val">${money(b.total)}</td></tr>
        </table>
        <div class="fineprint">Selected-board total only — not the finished-product cost. Common BOM costs (process, overhead, other labour) are not allocated to boards.</div>`;
    }

    if (selection.multiSection) {
        const breakup = selection.boards.map((bd) => ({ ...bd, ...boardCosting(comps, bd.sectionNo) }));
        const sumMaterial = breakup.reduce((s, b) => s + b.material, 0);
        const sumLabour = breakup.reduce((s, b) => s + b.labour, 0);
        const sumPoints = breakup.reduce((s, b) => s + b.points, 0);
        const diffMaterial = Math.abs(sumMaterial - num(bom.totalRawMaterialCost));
        const rows = breakup.map((b) => `<tr><td>${sectionTitle(b.sectionNo, b.sectionName)}</td><td class="num">${b.count}</td><td class="num">${b.points}</td><td class="num">${money(b.material)}</td><td class="num">${money(b.labour)}</td><td class="num">${money(b.total)}</td></tr>`).join('');
        return `<table class="mini wide"><thead><tr><th>Board / Section</th><th>Comp.</th><th>Points</th><th>Material Cost</th><th>Labour Cost</th><th>Board Total</th></tr></thead><tbody>${rows}
            <tr class="tot"><td>Combined (All Boards)</td><td class="num">${comps.length}</td><td class="num">${sumPoints}</td><td class="num">${money(sumMaterial)}</td><td class="num">${money(sumLabour)}</td><td class="num">${money(sumMaterial + sumLabour)}</td></tr></tbody></table>
        <table class="totals">
            <tr><td class="lbl">Raw Material Cost (BOM total)</td><td class="val">${money(bom.totalRawMaterialCost)}</td></tr>
            <tr><td class="lbl">${labourLabel} (BOM total)</td><td class="val">${money(labourValue)}</td></tr>
            ${commonRows.map(([l, v]) => `<tr><td class="lbl">${l} <span class="tag">common</span></td><td class="val">${money(v)}</td></tr>`).join('')}
            <tr class="grand"><td class="lbl">Final Unit Cost (Finished Product)</td><td class="val">${money(bom.finalProductionCostPerUnit)}</td></tr>
        </table>
        ${diffMaterial > 0.01 ? `<div class="fineprint">Board breakup material total differs from the stored BOM raw-material total by ${money(diffMaterial)}; stored BOM totals are shown above.</div>` : ''}
        ${commonRows.length ? '<div class="fineprint">Common costs apply to the complete product and are not allocated to individual boards.</div>' : ''}`;
    }

    return `<table class="totals">
        <tr><td class="lbl">Raw Material Cost</td><td class="val">${money(bom.totalRawMaterialCost)}</td></tr>
        <tr><td class="lbl">${labourLabel}</td><td class="val">${money(labourValue)}</td></tr>
        ${commonRows.map(([l, v]) => `<tr><td class="lbl">${l}</td><td class="val">${money(v)}</td></tr>`).join('')}
        <tr class="grand"><td class="lbl">Final Unit Cost</td><td class="val">${money(bom.finalProductionCostPerUnit)}</td></tr>
    </table>`;
}

function closingHtml(bom, includeCost, selection) {
    const notes = notesHtml(bom, includeCost);
    const summary = includeCost ? costingSummary(bom, selection) : productionSummary(bom, selection);
    return `<div class="close">
        <div class="close-grid">
            <div class="close-notes">${notes || '<div class="muted">—</div>'}</div>
            <div class="close-sum">${summary}</div>
        </div>
        ${signaturesHtml()}
    </div>`;
}

function footerHtml(bom, includeCost, selection) {
    return `<div class="foot"><span class="mono">${esc(bom.bomNumber || '')} · ${esc(bom.version || '')}</span>`
        + `<span>${includeCost ? 'Costing BOM' : 'Production BOM'} — ${esc(selection.label)}</span>`
        + '<span>Page {{PAGE}} of {{PAGES}}</span></div>';
}

function bodyRows(bom, includeCost, selection) {
    const comps = bom.components || [];
    if (!comps.length) {
        return `<tr data-kind="row" data-sec="0"><td colspan="${columns(includeCost).length}" class="ctr muted">No components in this ${selection.mode === 'single' ? 'board / section' : 'BOM'}.</td></tr>`;
    }
    if (!selection.multiSection) {
        return comps.map((it, i) => itemRow(it, i + 1, includeCost)).join('');
    }
    const boards = selection.mode === 'single'
        ? selection.boards.filter((b) => b.sectionNo === selection.sectionNo)
        : selection.boards;
    let sr = 0;
    return boards.map((b) => {
        const rows = comps.filter((c) => (Number(c.sectionNo) || 1) === b.sectionNo);
        if (!rows.length) return '';
        return sectionRow({ ...b, componentCount: rows.length }, includeCost)
            + rows.map((it) => itemRow(it, ++sr, includeCost)).join('');
    }).join('');
}

const CSS = `
  * { box-sizing: border-box; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  @page { size: A4 portrait; margin: 7.5mm; }
  html, body { margin: 0; padding: 0; background: #fff; color: #000; font-family: Arial, Helvetica, sans-serif; }
  .mono { font-family: Consolas, 'Courier New', monospace; }
  .page { width: 195mm; height: 281mm; position: relative; overflow: hidden; break-after: page; page-break-after: always; }
  .page:last-child { break-after: auto; page-break-after: auto; }
  .src { position: absolute; left: -10000mm; top: 0; width: 195mm; visibility: hidden; }
  .hd { display: grid; grid-template-columns: 34mm minmax(0, 1fr) 54mm; column-gap: 4mm; align-items: center; padding-bottom: 2mm; border-bottom: 1.6px solid #000; }
  .hd-logo { height: 20mm; display: flex; align-items: center; justify-content: flex-start; overflow: hidden; }
  .hd-logo img { max-width: 34mm; max-height: 20mm; width: auto; height: auto; object-fit: contain; display: block; }
  .hd-co { min-width: 0; overflow-wrap: anywhere; }
  .co-name { font-size: 14pt; font-weight: 800; line-height: 1.15; }
  .co-line { font-size: 8.5pt; line-height: 1.3; }
  .co-gst { font-size: 9pt; font-weight: 800; margin-top: 0.4mm; }
  .hd-doc { text-align: right; border: 1.2px solid #000; padding: 1.5mm 2mm; }
  .doc-title { font-size: 13pt; font-weight: 800; letter-spacing: 0.02em; }
  .doc-type { display: inline-block; margin-top: 0.8mm; padding: 0.4mm 1.6mm; background: #0f172a; color: #fff; font-size: 8.5pt; font-weight: 800; letter-spacing: 0.05em; }
  .doc-board { font-size: 9pt; font-weight: 700; margin-top: 0.8mm; overflow-wrap: anywhere; }
  .hd-compact { grid-template-columns: 17mm minmax(0, 1fr) 82mm; padding-bottom: 1.2mm; }
  .hd-compact .hd-logo { height: 10mm; }
  .hd-compact .hd-logo img { max-width: 17mm; max-height: 10mm; }
  .hd-compact .co-name { font-size: 10.5pt; }
  .hd-compact .co-gst { font-size: 8pt; }
  .hd-compact .hd-doc { padding: 0.8mm 1.6mm; }
  .doc-line { font-size: 8.5pt; line-height: 1.3; overflow-wrap: anywhere; }
  .meta { display: grid; grid-template-columns: repeat(5, minmax(0, 1fr)); border: 1px solid #000; border-top: none; margin: 0; }
  .head-full { padding-bottom: 2mm; }
  .meta > div { padding: 0.9mm 1.6mm; border-right: 0.5pt solid #000; border-top: 0.5pt solid #000; min-width: 0; overflow-wrap: anywhere; }
  .meta > div:nth-child(4), .meta > div:nth-child(9) { border-right: none; }
  .meta .span2 { grid-column: span 2; }
  .meta span { display: block; font-size: 7pt; font-weight: 800; text-transform: uppercase; color: #334155; letter-spacing: 0.03em; }
  .meta strong { display: block; font-size: 9pt; line-height: 1.25; }
  .meta em { display: block; font-style: normal; font-size: 8.5pt; }
  table.items { width: 100%; border-collapse: collapse; table-layout: fixed; }
  table.items th, table.items td { border: 0.5pt solid #000; padding: 0.7mm 1mm; vertical-align: top; font-size: 9pt; line-height: 1.22; overflow-wrap: anywhere; word-break: normal; }
  table.items th { background: #dbeafe; font-size: 8.3pt; text-align: center; font-weight: 800; vertical-align: middle; }
  table.items td.ctr { text-align: center; }
  table.items td.num { text-align: right; }
  table.items td.code { font-family: Consolas, 'Courier New', monospace; font-size: 8.5pt; }
  table.items tr { break-inside: avoid; page-break-inside: avoid; }
  table.items tr.sec td { background: #e2e8f0; font-weight: 800; font-size: 9.5pt; letter-spacing: 0.02em; padding: 1mm 1.4mm; }
  table.items tr.sec .sec-note { font-weight: 600; font-size: 8.5pt; color: #334155; letter-spacing: 0; }
  .continued { font-size: 8.5pt; font-style: italic; text-align: right; padding-top: 1mm; }
  .close { padding-top: 2mm; }
  .close-grid { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1.15fr); column-gap: 3mm; }
  .close-notes { border: 1px solid #000; padding: 1.6mm 2mm; font-size: 8.5pt; line-height: 1.3; min-width: 0; overflow-wrap: anywhere; }
  .slabel { font-size: 7.5pt; font-weight: 800; text-transform: uppercase; margin-top: 1mm; }
  .slabel:first-child { margin-top: 0; }
  .muted { color: #64748b; }
  table.mini { width: 100%; border-collapse: collapse; }
  table.mini th, table.mini td { border: 0.5pt solid #000; padding: 0.8mm 1.4mm; font-size: 8.5pt; }
  table.mini th { background: #f1f5f9; font-size: 8pt; }
  table.mini td.num { text-align: right; }
  table.mini tr.tot td { font-weight: 800; background: #f8fafc; }
  table.totals { width: 100%; border-collapse: collapse; margin-top: 1.5mm; }
  table.totals td { border: 0.5pt solid #000; padding: 0.9mm 1.6mm; font-size: 9pt; }
  table.totals td.lbl { text-align: right; font-weight: 700; }
  table.totals td.val { text-align: right; width: 30mm; font-weight: 700; }
  table.totals tr.cap td { background: #f1f5f9; font-weight: 800; font-size: 8.5pt; }
  table.totals tr.grand td { background: #dcfce7; font-size: 10pt; font-weight: 800; }
  .tag { font-size: 7pt; font-weight: 700; border: 0.5pt solid #64748b; padding: 0 1mm; color: #334155; }
  .fineprint { font-size: 7.5pt; color: #334155; margin-top: 1mm; }
  .signs { display: grid; grid-template-columns: repeat(3, 1fr); column-gap: 10mm; margin-top: 14mm; text-align: center; font-size: 9pt; font-weight: 800; }
  .signs > div { border-top: 1px solid #000; padding-top: 1mm; }
  .foot { position: absolute; left: 0; right: 0; bottom: 0; border-top: 1px solid #000; padding-top: 1.2mm; display: flex; justify-content: space-between; gap: 4mm; font-size: 8.5pt; font-weight: 700; background: #fff; }
`;

function paginationScript(layout, continuedSections) {
    return `(function () {
  var paginate = ${paginateBomBlocks.toString()};
  function run() {
    var src = document.getElementById('bom-src');
    var out = document.getElementById('bom-out');
    var probe = document.createElement('div');
    probe.style.cssText = 'position:absolute;visibility:hidden;height:' + ${layout.pageHeightMm} + 'mm;width:1mm';
    document.body.appendChild(probe);
    var pageH = probe.getBoundingClientRect().height;
    probe.style.height = '1mm';
    var mm = probe.getBoundingClientRect().height;
    document.body.removeChild(probe);
    var h = function (el) { return el ? el.getBoundingClientRect().height : 0; };
    var headFull = src.querySelector('#m-head-full');
    var headCompact = src.querySelector('#m-head-compact');
    var table = src.querySelector('#m-table');
    var thead = table.querySelector('thead');
    var foot = src.querySelector('#m-foot-wrap .foot');
    var contNote = src.querySelector('#m-cont-note');
    var closeEl = src.querySelector('#m-close');
    var contRows = {};
    var contH = 0;
    src.querySelectorAll('#m-cont-rows tr').forEach(function (tr) { contRows[tr.getAttribute('data-sec')] = tr.outerHTML; contH = Math.max(contH, h(tr)); });
    var trs = Array.prototype.slice.call(table.querySelectorAll('tbody > tr'));
    var blocks = trs.map(function (tr) { return { kind: tr.getAttribute('data-kind'), sec: tr.getAttribute('data-sec'), h: h(tr), html: tr.outerHTML }; });
    var safety = ${layout.safetyMm} * mm;
    var fixed = h(thead) + h(foot) + safety;
    var pages = paginate(blocks, {
      firstAvail: pageH - h(headFull) - fixed,
      nextAvail: pageH - h(headCompact) - fixed,
      contNoteH: h(contNote),
      closeH: h(closeEl),
      contSecH: contH,
      tailRows: ${layout.tailRows},
      continuedSections: ${continuedSections ? 'true' : 'false'}
    });
    var colgroup = table.querySelector('colgroup').outerHTML;
    var theadHtml = thead.outerHTML;
    var html = '';
    pages.forEach(function (items, idx) {
      var last = idx === pages.length - 1;
      var rows = items.map(function (it) { return it.kind === 'cont' ? (contRows[it.sec] || '') : blocks[it.index].html; }).join('');
      html += '<section class="page">'
        + (idx === 0 ? headFull.outerHTML : headCompact.outerHTML)
        + (rows ? '<table class="items">' + colgroup + theadHtml + '<tbody>' + rows + '</tbody></table>' : '')
        + (last ? closeEl.outerHTML : contNote.outerHTML)
        + foot.outerHTML.replace('{{PAGE}}', String(idx + 1)).replace('{{PAGES}}', String(pages.length))
        + '</section>';
    });
    out.innerHTML = html.replace(/ id="m-[a-z-]+"/g, '');
    src.parentNode.removeChild(src);
    var overflow = 0;
    out.querySelectorAll('section.page').forEach(function (pg) {
      var f = pg.querySelector('.foot');
      var limit = f.getBoundingClientRect().top + 0.5;
      Array.prototype.forEach.call(pg.children, function (c) { if (c !== f && c.getBoundingClientRect().bottom > limit) overflow++; });
    });
    var rendered = out.querySelectorAll('tbody tr[data-kind="row"]').length;
    document.body.setAttribute('data-pages', String(pages.length));
    document.body.setAttribute('data-rows', String(rendered));
    document.body.setAttribute('data-overflow', String(overflow));
    document.body.setAttribute('data-paginated', '1');
  }
  if (document.readyState === 'complete') run(); else window.addEventListener('load', run);
})();`;
}

/**
 * @param {object} bom normalized BOM (already filtered to the selected board and cost-stripped when !includeCost)
 * @param {object} company
 * @param {{ logoBase64?: string, includeCost?: boolean, selection?: object }} opts
 */
export function buildBomPrintHtml(bom, company = {}, { logoBase64 = '', includeCost = false, selection } = {}) {
    const sel = selection || {
        mode: 'all',
        multiSection: (parseInt(bom.sectionCount, 10) || 1) > 1,
        label: (parseInt(bom.sectionCount, 10) || 1) > 1 ? 'All Boards — Complete BOM' : 'Complete BOM',
        boards: (bom.sections || []).map((s) => ({
            sectionNo: Number(s.sectionNo),
            sectionName: s.sectionName,
            componentCount: (bom.components || []).filter((c) => (Number(c.sectionNo) || 1) === Number(s.sectionNo)).length,
            totalPoints: (bom.components || []).filter((c) => (Number(c.sectionNo) || 1) === Number(s.sectionNo)).reduce((t, c) => t + num(c.points), 0),
        })),
    };
    const ctx = { bom, company, logoBase64, includeCost, selection: sel };
    const contRows = sel.multiSection
        ? sel.boards.map((b) => sectionRow(b, includeCost, true)).join('')
        : '';

    return `<!DOCTYPE html>
<html>
<head>
<meta charset="UTF-8" />
<title>${esc(bom.bomNumber || 'BOM')} ${includeCost ? 'Costing BOM' : 'Production BOM'} — ${esc(sel.label)}</title>
<style>${CSS}</style>
</head>
<body>
<div id="bom-src" class="src">
  <div id="m-head-full" class="head-full">${headerFull(ctx)}</div>
  <div id="m-head-compact">${headerCompact(ctx)}</div>
  <table id="m-table" class="items">${colgroup(includeCost)}${tableHead(includeCost)}<tbody>${bodyRows(bom, includeCost, sel)}</tbody></table>
  <table class="items">${colgroup(includeCost)}<tbody id="m-cont-rows">${contRows}</tbody></table>
  <div id="m-cont-note" class="continued">Continued on next page…</div>
  <div id="m-close">${closingHtml(bom, includeCost, sel)}</div>
  <div id="m-foot-wrap" style="position:relative;height:12mm">${footerHtml(bom, includeCost, sel)}</div>
</div>
<div id="bom-out"></div>
<script>${paginationScript(BOM_PAGE_LAYOUT, sel.multiSection)}</script>
</body>
</html>`;
}

const COST_LEAK_RX = /Material Cost|Final Unit Cost|Raw Material Cost|Labour Cost|Board Total|Process Cost|Overhead Cost|Other Labour|<th>Rate<\/th>|Costing BOM|COSTING BOM/i;

export function bomPrintHtmlContainsCostLeak(html) {
    return COST_LEAK_RX.test(String(html || ''));
}
