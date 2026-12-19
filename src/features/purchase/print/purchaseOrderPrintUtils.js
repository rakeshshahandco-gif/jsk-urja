/** Purchase Order print helpers — layout and pagination only. Amount formulas stay unchanged. */

export const PO_PRINT_ITEMS_PER_PAGE = 10;
export const PO_PRINT_PAGE_MARGIN_MM = 8;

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

/**
 * Max 10 normal item rows per page.
 * Long descriptions consume extra slots so text is not clipped.
 */
export function paginatePoItems(items = []) {
    const list = Array.isArray(items) ? items : [];
    const pages = [];
    let current = [];
    let units = 0;

    list.forEach((item) => {
        const nextUnits = poItemRowUnits(item);
        if (current.length && (current.length >= PO_PRINT_ITEMS_PER_PAGE || units + nextUnits > PO_PRINT_ITEMS_PER_PAGE)) {
            pages.push(current);
            current = [];
            units = 0;
        }
        current.push(item);
        units += nextUnits;
    });

    if (current.length || pages.length === 0) pages.push(current);
    return pages;
}

export function poPrintSerialStart(pages, pageIdx) {
    return pages.slice(0, pageIdx).reduce((sum, page) => sum + page.length, 0);
}
