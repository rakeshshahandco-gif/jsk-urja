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

export const BOM_ALL_BOARDS = 'all';

function bomBoards(bom = {}) {
    const comps = Array.isArray(bom.components) ? bom.components : [];
    const sections = Array.isArray(bom.sections) ? bom.sections : [];
    return sections
        .map((s, i) => {
            const sectionNo = Number(s.sectionNo) || i + 1;
            return {
                sectionNo,
                sectionName: String(s.sectionName || '').trim() || `Section ${sectionNo}`,
                componentCount: comps.filter((c) => (Number(c.sectionNo) || 1) === sectionNo).length,
            };
        })
        .sort((a, b) => a.sectionNo - b.sectionNo);
}

/** Output-only board choices for multi-section BOMs; empty for single-section BOMs. */
export function getBomBoardOptions(bom = {}) {
    const boards = bomBoards(bom);
    if (boards.length < 2) return [];
    return [
        { value: BOM_ALL_BOARDS, label: 'All Boards — Complete BOM', meta: `${(bom.components || []).length} components` },
        ...boards.map((b) => ({ value: String(b.sectionNo), label: `${b.sectionNo}. ${b.sectionName}`, meta: `${b.componentCount} components` })),
    ];
}

export function filterBomForBoard(bom = {}, board = BOM_ALL_BOARDS) {
    if (!board || board === BOM_ALL_BOARDS) return bom;
    const no = Number(board);
    return { ...bom, components: (bom.components || []).filter((c) => (Number(c.sectionNo) || 1) === no) };
}

export function sanitizeBomFileNamePart(value) {
    return String(value ?? '')
        .normalize('NFKD')
        .replace(/[^\x20-\x7E]/g, '')
        .replace(/[\\/:*?"<>|]+/g, '-')
        .replace(/\s+/g, '-')
        .replace(/[^A-Za-z0-9._-]/g, '')
        .replace(/-+/g, '-')
        .replace(/^[-.]+|[-.]+$/g, '')
        .toUpperCase();
}

/** Mirrors backend bomOutputFileName, e.g. JUDCTD20N-NEW-POWER-SIDE-COSTING.pdf */
export function buildBomOutputFileName(bom = {}, board = BOM_ALL_BOARDS, includeCost = false, ext = 'pdf') {
    const boards = bomBoards(bom);
    let tag = '';
    if (boards.length > 1 || Number(bom.sectionCount) > 1) {
        const picked = board && board !== BOM_ALL_BOARDS ? boards.find((b) => String(b.sectionNo) === String(board)) : null;
        tag = picked ? picked.sectionName : 'ALL-BOARDS';
    }
    const parts = [sanitizeBomFileNamePart(bom.bomNumber) || 'BOM', sanitizeBomFileNamePart(tag), includeCost ? 'COSTING' : 'PRODUCTION'];
    return `${parts.filter(Boolean).join('-')}.${ext}`;
}
