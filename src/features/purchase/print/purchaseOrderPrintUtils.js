/** Purchase Order print helpers — layout and pagination only. Amount formulas stay unchanged. */

export const PO_PRINT_ITEMS_PER_PAGE = 10;
export const PO_PRINT_PAGE_MARGIN_MM = 8;
/** Fits A4 even when Chrome print margins are about 0.19in top and bottom. */
export const PO_PRINT_PAGE_HEIGHT_MM = 285;
export const PO_PRINT_FIRST_PAGE_MAX_ITEMS = 20;
export const PO_PRINT_NEXT_PAGE_MAX_ITEMS = 30;

const PO_PRINT_CONTENT_MM = 262;
const PO_PRINT_FIRST_OVERHEAD_MM = 98;
const PO_PRINT_NEXT_OVERHEAD_MM = 46;
const PO_PRINT_FIRST_CLOSE_MM = 164;
const PO_PRINT_NEXT_CLOSE_MM = 112;
const PO_PRINT_ROW_MM = 6.8;
const PO_PRINT_CONTINUED_MM = 4;

const fnum = (n) => parseFloat((Number(n) || 0).toFixed(2));

export function fmtPoDate(d) {
    if (!d) return '—';
    return new Date(d).toLocaleDateString('en-IN', {
        day: '2-digit',
        month: '2-digit',
        year: 'numeric',
    });
}

export function fmtPoMoney(n) {
    return Number(n || 0).toLocaleString('en-IN', { minimumFractionDigits: 2 });
}

/** Same browser-print totals currently used on Purchase Order detail print. */
export function computePoPrintAmounts(po = {}) {
    const items = po.items || [];
    const itemTaxable = items.reduce((s, i) => fnum(s + ((i.orderedQty || 0) * (i.rate || 0))), 0);
    const freight = po.freightAmount || 0;
    const freightGstRate = po.freightGstRate || (items.length > 0 ? items[0].taxPercent : 18);
    const freightTax = fnum(freight * freightGstRate / 100);
    const itemTax = items.reduce((s, i) => fnum(s + ((i.orderedQty || 0) * (i.rate || 0) * (i.taxPercent || 0) / 100)), 0);
    const totalTaxable = fnum(itemTaxable + freight);
    const totalTax = fnum(itemTax + freightTax);
    const grandTotal = fnum(totalTaxable + totalTax);
    return {
        itemTaxable,
        freight,
        freightGstRate,
        freightTax,
        itemTax,
        totalTaxable,
        totalTax,
        grandTotal,
        isIGST: po.gstType === 'IGST',
        taxPercent: items[0]?.taxPercent || 18,
    };
}

export function poItemDescription(item = {}) {
    const name = String(item.itemName || '').trim();
    const desc = String(item.description || '').trim();
    const notes = String(item.additionalNotes || '').trim();
    const extra = [desc && desc !== name ? desc : '', notes].filter(Boolean).join(' — ');
    return { name: name || '—', extra };
}

/** Row weight so long descriptions can use more than one normal row slot. */
export function poItemRowUnits(item = {}) {
    const { name, extra } = poItemDescription(item);
    const text = `${name} ${extra}`.trim();
    const lines = Math.max(1, Math.ceil(text.length / 42));
    return Math.min(4, lines);
}

function poItemRowHeightMm(item = {}) {
    return PO_PRINT_ROW_MM * poItemRowUnits(item);
}

function poItemsHeightMm(items = []) {
    return items.reduce((sum, item) => sum + poItemRowHeightMm(item), 0);
}

function takeRowsWithinBudget(items, maxItems, budgetMm) {
    const taken = [];
    let used = 0;
    for (const item of items) {
        if (taken.length >= maxItems) break;
        const next = poItemRowHeightMm(item);
        if (taken.length && used + next > budgetMm) break;
        taken.push(item);
        used += next;
    }
    if (!taken.length && items.length) taken.push(items[0]);
    return taken;
}

/**
 * Single page when the approved closing block still fits.
 * Multipage orders use available height, up to 20 items on page 1 and 30 later.
 * The last page keeps room for GST summary, amount in words, terms and signature.
 */
export function paginatePoItems(items = [], options = {}) {
    const list = Array.isArray(items) ? items : [];
    if (!list.length) return [[]];

    const remarksMm = String(options.remarks || '').trim() ? 8 : 0;
    const itemsMm = poItemsHeightMm(list);
    if (itemsMm + PO_PRINT_FIRST_CLOSE_MM + remarksMm <= PO_PRINT_CONTENT_MM) {
        return [list];
    }

    const pages = [];
    let remaining = list.slice();
    while (remaining.length) {
        const isFirst = pages.length === 0;
        const overhead = isFirst ? PO_PRINT_FIRST_OVERHEAD_MM : PO_PRINT_NEXT_OVERHEAD_MM;
        const close = (isFirst ? PO_PRINT_FIRST_CLOSE_MM : PO_PRINT_NEXT_CLOSE_MM) + remarksMm;
        const maxItems = isFirst ? PO_PRINT_FIRST_PAGE_MAX_ITEMS : PO_PRINT_NEXT_PAGE_MAX_ITEMS;
        const remainingMm = poItemsHeightMm(remaining);

        if (remaining.length <= maxItems && remainingMm + close <= PO_PRINT_CONTENT_MM) {
            pages.push(remaining);
            break;
        }

        const leaveForLater = remaining.length > 1 ? remaining.length - 1 : remaining.length;
        const taken = takeRowsWithinBudget(
            remaining,
            Math.min(maxItems, leaveForLater),
            PO_PRINT_CONTENT_MM - overhead - PO_PRINT_CONTINUED_MM,
        );
        pages.push(taken);
        remaining = remaining.slice(taken.length);
    }

    return pages;
}

export function poPrintSerialStart(pages, pageIdx) {
    return pages.slice(0, pageIdx).reduce((sum, page) => sum + page.length, 0);
}
