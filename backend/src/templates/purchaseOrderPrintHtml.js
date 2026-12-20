/**
 * Purchase Order PDF HTML — presentation only.
 * Amount formulas match the existing Purchase Order PDF generator.
 */
import { numberToWords } from '../utils/numberToWords.js';

const TERMS = [
    'Materials must be supplied as per specifications mentioned above.',
    'The PO number must be clearly mentioned on all invoices and delivery documents.',
    'Materials are subject to quality checks and approval by our inspection team.',
    'Payment terms are as per the agreed period from the date of receipt of material and correct invoice.',
    'The company reserves the right to cancel the order if delivery is delayed beyond the expected date.',
];

const esc = (value) => String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

const fnum = (n) => parseFloat((Number(n) || 0).toFixed(2));
const money = (n) => Number(n || 0).toLocaleString('en-IN', { minimumFractionDigits: 2 });
const fmtDate = (d) => (d ? new Date(d).toLocaleDateString('en-IN', { day: '2-digit', month: '2-digit', year: 'numeric' }) : '—');

function itemDescription(item = {}) {
    const name = String(item.itemName || '').trim();
    const desc = String(item.description || '').trim();
    const notes = String(item.additionalNotes || '').trim();
    const extra = [desc && desc !== name ? desc : '', notes].filter(Boolean).join(' — ');
    return { name: name || '—', extra };
}

function rowUnits(item) {
    const { name, extra } = itemDescription(item);
    return Math.min(4, Math.max(1, Math.ceil(`${name} ${extra}`.trim().length / 42)));
}

function rowHeightMm(item) {
    return 6.8 * rowUnits(item);
}

function itemsHeightMm(items = []) {
    return items.reduce((sum, item) => sum + rowHeightMm(item), 0);
}

function takeRowsWithinBudget(items, maxItems, budgetMm) {
    const taken = [];
    let used = 0;
    for (const item of items) {
        if (taken.length >= maxItems) break;
        const next = rowHeightMm(item);
        if (taken.length && used + next > budgetMm) break;
        taken.push(item);
        used += next;
    }
    if (!taken.length && items.length) taken.push(items[0]);
    return taken;
}

function paginate(items = [], remarks = '') {
    const list = Array.isArray(items) ? items : [];
    if (!list.length) return [[]];
    const remarksMm = String(remarks || '').trim() ? 8 : 0;
    if (itemsHeightMm(list) + 164 + remarksMm <= 262) return [list];

    const pages = [];
    let remaining = list.slice();
    while (remaining.length) {
        const isFirst = pages.length === 0;
        const overhead = isFirst ? 98 : 46;
        const close = (isFirst ? 164 : 112) + remarksMm;
        const maxItems = isFirst ? 20 : 30;
        if (remaining.length <= maxItems && itemsHeightMm(remaining) + close <= 262) {
            pages.push(remaining);
            break;
        }
        const leaveForLater = remaining.length > 1 ? remaining.length - 1 : remaining.length;
        const taken = takeRowsWithinBudget(
            remaining,
            Math.min(maxItems, leaveForLater),
            262 - overhead - 4,
        );
        pages.push(taken);
        remaining = remaining.slice(taken.length);
    }
    return pages;
}

/** Existing PDF totals — stored PO values, not a new formula. */
export function computeExistingPoPdfAmounts(po = {}) {
    const items = po.items || [];
    const itemTaxable = fnum(po.subTotal || items.reduce((s, i) => s + ((i.orderedQty || 0) * (i.rate || 0)), 0));
    const freight = fnum(po.freightAmount || 0);
    const freightGstRate = po.freightGstRate || (items.length > 0 ? items[0].taxPercent : 18);
    const freightTax = fnum(freight * freightGstRate / 100);
    const itemTax = fnum(po.taxTotal ? (po.taxTotal - freightTax) : items.reduce((s, i) => s + ((i.orderedQty || 0) * (i.rate || 0) * (i.taxPercent || 0) / 100), 0));
    const totalTaxable = fnum(itemTaxable + freight);
    const totalTax = fnum(itemTax + freightTax);
    const grandTotal = fnum(po.grandTotal || (totalTaxable + totalTax));
    return {
        itemTaxable,
        freight,
        totalTaxable,
        totalTax,
        grandTotal,
        isIGST: po.gstType === 'IGST',
        taxPercent: items[0]?.taxPercent || 18,
    };
}

function chip(label, value) {
    if (!value) return '';
    return `<span class="chip"><strong>${esc(label)}:</strong> ${esc(value)}</span>`;
}

export function buildPurchaseOrderPrintHtml(po, company = {}, user = {}, assets = {}) {
    const items = po.items || [];
    const pages = paginate(items, po.remarks);
    const amounts = computeExistingPoPdfAmounts(po);
    const amountInWords = po.amountInWords || numberToWords(amounts.grandTotal);
    const logo = assets.logoBase64 || '';
    const signature = assets.signatureBase64 || '';
    const supplierName = po.supplierName || po.supplierId?.supplierName || '—';
    const supplierAddress = po.supplierAddress || (po.supplierId?.address ? `${po.supplierId.address}, ${po.supplierId.city || ''}, ${po.supplierId.state || ''}` : '');
    const signName = po.createdBy?.name || user?.name || '';
    const signMobile = po.createdBy?.mobile || user?.mobile || '';
    const expectedDelivery = po.expectedDeliveryDate ? fmtDate(po.expectedDeliveryDate) : '';

    const pageHtml = pages.map((pageItems, pageIdx) => {
        const isFirst = pageIdx === 0;
        const isLast = pageIdx === pages.length - 1;
        const serialStart = pages.slice(0, pageIdx).reduce((sum, page) => sum + page.length, 0);
        const rows = pageItems.map((it, i) => {
            const desc = itemDescription(it);
            return `<tr>
                <td class="ctr">${serialStart + i + 1}</td>
                <td>${esc(it.itemCode || '—')}</td>
                <td><div class="iname">${esc(desc.name)}</div>${desc.extra ? `<div class="iextra">${esc(desc.extra)}</div>` : ''}</td>
                <td class="ctr">${esc(it.hsnCode || '—')}</td>
                <td class="num">${esc(it.orderedQty)}</td>
                <td class="ctr">${esc(it.uom || '—')}</td>
                <td class="num">${money(it.rate)}</td>
                <td class="num">${money((it.orderedQty || 0) * (it.rate || 0))}</td>
            </tr>`;
        }).join('');

        return `<section class="page${isLast ? ' page-last' : ''}">
            <header class="head${isFirst ? '' : ' compact'}">
                <div class="logo">${logo ? `<img src="${logo}" alt="logo" />` : ''}</div>
                <div class="company">
                    <div class="cname">${esc(company.companyName || '')}</div>
                    ${isFirst ? `<div class="cmeta">
                        ${company.address ? `<div>${esc(company.address)}</div>` : ''}
                        <div>${esc([company.city, company.state].filter(Boolean).join(', '))}${company.pincode ? ` - ${esc(company.pincode)}` : ''}</div>
                        <div>${company.phone ? `Phone: ${esc(company.phone)}` : ''}${company.phone && company.email ? ' | ' : ''}${company.email ? `Email: ${esc(company.email)}` : ''}</div>
                        ${company.gstNumber ? `<div><strong>GSTIN: ${esc(company.gstNumber)}</strong></div>` : ''}
                        ${company.panNumber ? `<div><strong>PAN: ${esc(company.panNumber)}</strong></div>` : ''}
                    </div>` : `<div class="cmeta">${esc(po.poNumber)}${company.gstNumber ? ` | GSTIN: ${esc(company.gstNumber)}` : ''}</div>`}
                </div>
                <div class="doc">
                    <h1>PURCHASE ORDER</h1>
                    <div class="pono">${esc(po.poNumber)}</div>
                    <div>PO Date: ${fmtDate(po.poDate)}</div>
                    <div>Due Date: ${fmtDate(po.expectedDeliveryDate)}</div>
                </div>
            </header>
            ${isFirst ? `<div class="parties">
                <div>
                    <div class="plabel">Vendor / Supplier</div>
                    <div class="pname">${esc(supplierName)}</div>
                    ${supplierAddress ? `<div>${esc(supplierAddress)}</div>` : ''}
                    ${(po.supplierGstNumber || po.supplierId?.gstNumber) ? `<div><strong>GSTIN:</strong> ${esc(po.supplierGstNumber || po.supplierId?.gstNumber)}</div>` : ''}
                    ${(po.supplierState || po.supplierId?.state) ? `<div><strong>State:</strong> ${esc(po.supplierState || po.supplierId?.state)}</div>` : ''}
                    ${(po.supplierContact || po.supplierId?.phone) ? `<div><strong>Contact:</strong> ${esc(po.supplierContact || po.supplierId?.phone)}</div>` : ''}
                </div>
                <div>
                    <div class="plabel">Deliver To / Ship To</div>
                    <div class="pname">${esc(company.companyName || '')}</div>
                    ${po.deliveryAddress ? `<div>${esc(po.deliveryAddress)}</div>` : `${company.address ? `<div>${esc(company.address)}</div>` : ''}<div>${esc([company.city, company.state].filter(Boolean).join(', '))}${company.pincode ? ` - ${esc(company.pincode)}` : ''}</div>`}
                    ${po.deliveryFacility ? `<div><strong>Facility:</strong> ${esc(po.deliveryFacility)}</div>` : ''}
                    ${(company.contactNumber || company.phone) ? `<div><strong>Contact:</strong> ${esc(company.contactNumber || company.phone)}</div>` : ''}
                </div>
            </div>
            <div class="dispatch">
                ${chip('Mode of Dispatch', po.dispatchMode || 'By Road')}
                ${chip('Terms of Payment', po.paymentTerms || '—')}
                ${chip('Expected Delivery', expectedDelivery)}
                ${chip('Transporter', po.transporterName)}
                ${chip('Vehicle', po.vehicleNo)}
                ${chip('LR No.', po.lrNumber)}
                ${chip('Warehouse', po.warehouse)}
            </div>` : ''}
            <table class="items">
                <colgroup>
                    <col style="width:6%"><col style="width:14%"><col style="width:34%"><col style="width:10%">
                    <col style="width:8%"><col style="width:7%"><col style="width:10%"><col style="width:11%">
                </colgroup>
                <thead><tr>
                    <th>Sr. No.</th><th>Item Code</th><th>Item Description</th><th>HSN/SAC</th>
                    <th>Qty</th><th>Unit</th><th>Rate</th><th>Amount</th>
                </tr></thead>
                <tbody>${rows}</tbody>
            </table>
            ${!isLast ? '<div class="continued">Continued on next page...</div>' : ''}
            ${isLast ? `<div class="summary">
                <div class="words">
                    <div class="slabel">Amount in words</div>
                    <div class="wtext">${esc(amountInWords)}</div>
                    ${po.remarks ? `<div class="slabel" style="margin-top:2mm">Remarks</div><div>${esc(po.remarks)}</div>` : ''}
                </div>
                <table class="totals">
                    <tr><td class="lbl">Total Taxable</td><td class="val">${money(amounts.itemTaxable)}</td></tr>
                    <tr><td class="lbl">Freight / Shipping</td><td class="val">${money(amounts.freight)}</td></tr>
                    <tr><td class="lbl">Taxable Amount</td><td class="val">${money(amounts.totalTaxable)}</td></tr>
                    ${amounts.isIGST
                        ? `<tr><td class="lbl">IGST @ ${amounts.taxPercent}%</td><td class="val">${money(amounts.totalTax)}</td></tr>`
                        : `<tr><td class="lbl">CGST @ ${amounts.taxPercent / 2}%</td><td class="val">${money(amounts.totalTax / 2)}</td></tr>
                           <tr><td class="lbl">SGST @ ${amounts.taxPercent / 2}%</td><td class="val">${money(amounts.totalTax / 2)}</td></tr>`}
                    <tr class="grand"><td class="lbl">Grand Total</td><td class="val">₹${money(amounts.grandTotal)}</td></tr>
                </table>
            </div>
            <div class="close">
                <div>
                    <div class="slabel">Terms and Conditions</div>
                    <ol>${TERMS.map((line) => `<li>${esc(line)}</li>`).join('')}</ol>
                </div>
                <div class="sign">
                    <div class="signhead">For ${esc(company.companyName || '')}</div>
                    <div class="signbody">
                        ${signature ? `<img src="${signature}" alt="signature" />` : ''}
                        ${signName ? `<div class="signname">${esc(signName)}</div>` : ''}
                        ${signMobile ? `<div>Mob: ${esc(signMobile)}</div>` : ''}
                        <div class="signline">AUTHORIZED SIGNATORY</div>
                    </div>
                </div>
            </div>` : ''}
            <footer class="foot">
                <span>${esc(po.poNumber)}</span>
                <span>${esc(company.companyName || '')}</span>
                <span>Page ${pageIdx + 1} of ${pages.length}</span>
            </footer>
        </section>`;
    }).join('');

    return `<!DOCTYPE html>
<html>
<head>
<meta charset="UTF-8" />
<style>
  * { box-sizing: border-box; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  html, body { margin: 0; padding: 0; background: #fff; color: #000; font-family: Arial, Helvetica, sans-serif; }
  .page { width: 210mm; height: 285mm; padding: 8mm; display: flex; flex-direction: column; page-break-after: always; overflow: hidden; border: 1px solid #111; }
  .page-last { page-break-after: auto; }
  .head { display: grid; grid-template-columns: 38mm 1fr 54mm; gap: 3.5mm; align-items: center; border-bottom: 1.6px solid #111; padding-bottom: 2.4mm; margin-bottom: 2.4mm; }
  .head.compact { grid-template-columns: 32mm 1fr 54mm; padding-bottom: 1.6mm; margin-bottom: 1.8mm; }
  .logo { width: 40mm; min-height: 18mm; display: flex; align-items: center; overflow: hidden; }
  .head.compact .logo { width: 32mm; min-height: 14mm; }
  .logo img { max-height: 18mm; max-width: 38mm; object-fit: contain; display: block; }
  .head.compact .logo img { max-height: 14mm; max-width: 30mm; }
  .company { text-align: center; min-width: 0; }
  .cname { font-size: 12.75pt; font-weight: 800; line-height: 1.15; }
  .cmeta { font-size: 8.75pt; line-height: 1.28; margin-top: 0.8mm; }
  .doc { text-align: right; font-size: 9pt; }
  .doc h1 { margin: 0; font-size: 14pt; font-weight: 800; }
  .pono { font-size: 11pt; font-weight: 800; margin: 0.8mm 0; }
  .parties { display: grid; grid-template-columns: 1fr 1fr; border: 1px solid #111; margin-bottom: 2mm; }
  .parties > div { padding: 1.8mm 2.4mm; font-size: 9pt; }
  .parties > div + div { border-left: 1px solid #111; }
  .plabel { font-size: 8.5pt; font-weight: 800; text-transform: uppercase; border-bottom: 1px solid #111; margin-bottom: 1.1mm; }
  .pname { font-size: 10.5pt; font-weight: 800; }
  .dispatch { display: flex; flex-wrap: wrap; gap: 1.4mm 4.5mm; border: 1px solid #111; padding: 1.4mm 2.4mm; margin-bottom: 2mm; font-size: 9pt; }
  .chip { white-space: nowrap; }
  table.items { width: 100%; border-collapse: collapse; table-layout: fixed; }
  table.items th, table.items td { border: 0.5pt solid #111; padding: 1.25mm 1.3mm; vertical-align: top; font-size: 9.5pt; overflow-wrap: anywhere; word-break: break-word; }
  table.items th { background: #dbeafe; font-size: 8.5pt; text-align: center; font-weight: 800; }
  table.items thead { display: table-header-group; }
  table.items td.ctr { text-align: center; }
  table.items td.num, table.items th:nth-child(5), table.items th:nth-child(7), table.items th:nth-child(8) { text-align: right; }
  table.items tr { break-inside: avoid; page-break-inside: avoid; }
  .iname { font-weight: 700; }
  .iextra { font-size: 8.5pt; }
  .continued { font-size: 8.5pt; font-style: italic; margin-top: 1.2mm; }
  .summary { display: grid; grid-template-columns: 1.15fr 0.85fr; border: 1px solid #111; border-top: none; }
  .words { padding: 2mm 2.4mm; border-right: 1px solid #111; font-size: 9.5pt; }
  .slabel { font-size: 8.5pt; font-weight: 800; text-transform: uppercase; }
  .wtext { font-weight: 700; margin-top: 0.7mm; }
  table.totals { width: 100%; border-collapse: collapse; }
  table.totals td { border-bottom: 0.4pt solid #999; padding: 1.05mm 2.1mm; font-size: 9pt; }
  table.totals td.lbl { text-align: right; font-weight: 700; }
  table.totals td.val { text-align: right; width: 30mm; font-weight: 700; }
  table.totals tr.grand td { background: #dcfce7; font-size: 10.5pt; font-weight: 800; }
  .close { display: grid; grid-template-columns: 1.35fr 0.65fr; gap: 3mm; margin-top: 2.2mm; }
  .close ol { margin: 0.7mm 0 0; padding-left: 4.6mm; font-size: 8.25pt; line-height: 1.32; }
  .sign { border: 1px solid #111; min-height: 30mm; display: flex; flex-direction: column; }
  .signhead { border-bottom: 1px solid #111; text-align: center; font-size: 8.5pt; font-weight: 800; padding: 1.1mm; background: #f8fafc; }
  .signbody { flex: 1; display: flex; flex-direction: column; align-items: center; justify-content: flex-end; padding: 1.6mm; text-align: center; font-size: 8.5pt; }
  .signbody img { max-height: 14mm; max-width: 42mm; object-fit: contain; }
  .signname { font-weight: 800; text-transform: uppercase; }
  .signline { width: 44mm; border-top: 1px solid #111; margin-top: 1mm; padding-top: 0.6mm; font-weight: 800; }
  .foot { margin-top: auto; padding-top: 1.6mm; border-top: 1px solid #111; display: flex; justify-content: space-between; font-size: 8.5pt; font-weight: 700; }
  @page { size: A4 portrait; margin: 0; }
</style>
</head>
<body>${pageHtml}</body>
</html>`;
}
