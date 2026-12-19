/** BOM print helpers — layout and pagination only. Costing values stay as stored. */

export const BOM_PRINT_ITEMS_WITH_AMOUNT = 30;
export const BOM_PRINT_ITEMS_WITHOUT_AMOUNT = 33;
export const BOM_PRINT_LAST_PAGE_RESERVE_WITH_AMOUNT = 6;
export const BOM_PRINT_LAST_PAGE_RESERVE_WITHOUT_AMOUNT = 7;

export function fmtBomDate(d) {
    if (!d) return '—';
    return new Date(d).toLocaleDateString('en-GB');
}

export function fmtBomMoney(n) {
    return Number(n || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

export function bomItemName(item = {}) {
    return String(item.itemName || item.itemId?.itemName || '').trim() || '—';
}

export function bomItemCode(item = {}) {
    return String(item.itemCode || item.itemId?.itemCode || '').trim() || '—';
}

export function bomItemUom(item = {}) {
    return String(item.uom || item.itemId?.uom || 'NOS').trim() || 'NOS';
}

export function bomPrintRowUnits(item = {}, includeCost = false) {
    const desc = bomItemName(item);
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

export function canSelectBomCosting(hasPermission) {
    return Boolean(hasPermission?.('inventory.bom.view_costing'));
}
