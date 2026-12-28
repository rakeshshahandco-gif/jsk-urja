import httpStatus from 'http-status';
import { ApiError } from './ApiError.js';

export const DEFAULT_SECTION_COUNT = 1;
export const DEFAULT_SECTION_NAME = 'Main BOM';

export function resolveSectionCount(bom) {
    const n = parseInt(bom?.sectionCount, 10);
    return Number.isFinite(n) && n >= 1 ? n : DEFAULT_SECTION_COUNT;
}

export function buildDefaultSections(sectionCount = DEFAULT_SECTION_COUNT) {
    const count = Math.max(1, parseInt(sectionCount, 10) || DEFAULT_SECTION_COUNT);
    return Array.from({ length: count }, (_, i) => ({
        sectionNo: i + 1,
        sectionName: i === 0 ? DEFAULT_SECTION_NAME : '',
    }));
}

/** Apply safe defaults when reading BOM (legacy rows without section data). */
export function normalizeBomSectionsForRead(bomDoc) {
    const plain = bomDoc?.toObject ? bomDoc.toObject() : { ...(bomDoc || {}) };
    const sectionCount = resolveSectionCount(plain);

    let sections = Array.isArray(plain.sections) && plain.sections.length
        ? plain.sections.map((s, i) => ({
            sectionNo: Number(s.sectionNo) || i + 1,
            sectionName: String(s.sectionName || '').trim() || (Number(s.sectionNo) === 1 ? DEFAULT_SECTION_NAME : ''),
        }))
        : buildDefaultSections(sectionCount);

    if (sections.length < sectionCount) {
        const defaults = buildDefaultSections(sectionCount);
        sections = defaults.map((def, i) => sections[i] || def);
    } else if (sections.length > sectionCount) {
        sections = sections.slice(0, sectionCount);
    }

    const nameByNo = Object.fromEntries(sections.map((s) => [s.sectionNo, s.sectionName]));

    const components = (plain.components || []).map((c) => {
        const sectionNo = Number(c.sectionNo) >= 1 ? Number(c.sectionNo) : DEFAULT_SECTION_COUNT;
        return {
            ...c,
            sectionNo,
            sectionName: String(c.sectionName || '').trim() || nameByNo[sectionNo] || DEFAULT_SECTION_NAME,
        };
    });

    return { ...plain, sectionCount, sections, components };
}

/** Validate and normalize section data before create/update. */
export function normalizeBomSectionsForWrite(body) {
    const sectionCount = Math.max(1, parseInt(body.sectionCount, 10) || DEFAULT_SECTION_COUNT);
    if (!Number.isFinite(sectionCount) || sectionCount < 1) {
        throw new ApiError(httpStatus.BAD_REQUEST, 'BOM section count must be at least 1');
    }

    let sections;
    if (sectionCount === 1) {
        sections = [{ sectionNo: 1, sectionName: DEFAULT_SECTION_NAME }];
    } else {
        const inputSections = Array.isArray(body.sections) ? body.sections : [];
        sections = buildDefaultSections(sectionCount).map((def) => {
            const existing = inputSections.find((s) => Number(s.sectionNo) === def.sectionNo)
                || inputSections[def.sectionNo - 1];
            const sectionName = String(existing?.sectionName || '').trim();
            if (!sectionName) {
                throw new ApiError(httpStatus.BAD_REQUEST, `Section ${def.sectionNo} name is required when using multiple BOM sections`);
            }
            return { sectionNo: def.sectionNo, sectionName };
        });
    }

    const validSectionNos = new Set(sections.map((s) => s.sectionNo));
    const nameByNo = Object.fromEntries(sections.map((s) => [s.sectionNo, s.sectionName]));

    const components = (body.components || []).map((c, idx) => {
        let sectionNo = sectionCount === 1
            ? DEFAULT_SECTION_COUNT
            : (parseInt(c.sectionNo, 10) || DEFAULT_SECTION_COUNT);

        if (sectionNo < 1 || sectionNo > sectionCount) {
            throw new ApiError(
                httpStatus.BAD_REQUEST,
                `Component row ${idx + 1} has invalid section ${sectionNo}. Valid sections: 1 to ${sectionCount}.`
            );
        }
        if (!validSectionNos.has(sectionNo)) {
            throw new ApiError(httpStatus.BAD_REQUEST, `Component row ${idx + 1} references unknown section ${sectionNo}`);
        }

        return {
            ...c,
            sectionNo,
            sectionName: nameByNo[sectionNo] || DEFAULT_SECTION_NAME,
        };
    });

    return { ...body, sectionCount, sections, components };
}

export function calcSectionCostTotals(components = []) {
    const map = new Map();
    for (const c of components) {
        const no = Number(c.sectionNo) || DEFAULT_SECTION_COUNT;
        const prev = map.get(no) || { sectionNo: no, sectionName: c.sectionName || DEFAULT_SECTION_NAME, rawMaterialCost: 0, pointsLabourCost: 0 };
        prev.rawMaterialCost += Number(c.totalCost) || 0;
        prev.pointsLabourCost += Number(c.pointsLabourCost) || 0;
        prev.sectionName = c.sectionName || prev.sectionName;
        map.set(no, prev);
    }
    return [...map.values()].sort((a, b) => a.sectionNo - b.sectionNo);
}

export const ALL_BOARDS = 'all';

/** Boards / sections of a normalized BOM (stable key = sectionNo), with component counts and points. */
export function listBomBoards(bom = {}) {
    const sections = Array.isArray(bom.sections) && bom.sections.length
        ? bom.sections
        : buildDefaultSections(resolveSectionCount(bom));
    return sections
        .map((s) => {
            const sectionNo = Number(s.sectionNo);
            const rows = (bom.components || []).filter((c) => (Number(c.sectionNo) || DEFAULT_SECTION_COUNT) === sectionNo);
            return {
                sectionNo,
                sectionName: String(s.sectionName || '').trim() || `Section ${sectionNo}`,
                componentCount: rows.length,
                totalPoints: rows.reduce((sum, c) => sum + (Number(c.points) || 0), 0),
            };
        })
        .sort((a, b) => a.sectionNo - b.sectionNo);
}

/**
 * Resolve the requested board for document output only (never used for saves).
 * Accepts 'all' / empty, or a section number. Single-section BOMs always resolve to the complete BOM.
 */
export function resolveBomBoardSelection(bom = {}, requested) {
    const boards = listBomBoards(bom);
    const multiSection = resolveSectionCount(bom) > 1;
    const raw = String(requested ?? '').trim().toLowerCase();
    if (!multiSection || !raw || raw === ALL_BOARDS) {
        return {
            mode: ALL_BOARDS,
            multiSection,
            sectionNo: null,
            sectionName: '',
            label: multiSection ? 'All Boards — Complete BOM' : 'Complete BOM',
            fileTag: multiSection ? 'ALL-BOARDS' : '',
            boards,
        };
    }
    const sectionNo = parseInt(raw, 10);
    const board = Number.isFinite(sectionNo) && String(sectionNo) === raw
        ? boards.find((b) => b.sectionNo === sectionNo)
        : null;
    if (!board) {
        throw new ApiError(httpStatus.BAD_REQUEST, `Unknown board / section "${requested}" for this BOM`);
    }
    return {
        mode: 'single',
        multiSection,
        sectionNo: board.sectionNo,
        sectionName: board.sectionName,
        label: `${board.sectionNo}. ${board.sectionName}`,
        fileTag: board.sectionName,
        boards,
    };
}

/** Output-only copy of the BOM limited to the selected board. The stored BOM is not modified. */
export function filterBomForBoard(bom = {}, selection) {
    if (!selection || selection.mode !== 'single') return { ...bom };
    return {
        ...bom,
        components: (bom.components || []).filter(
            (c) => (Number(c.sectionNo) || DEFAULT_SECTION_COUNT) === selection.sectionNo,
        ),
    };
}

export function sanitizeFileNamePart(value) {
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

/** e.g. JUDCTD20N-NEW-POWER-SIDE-PRODUCTION.pdf */
export function bomOutputFileName(bomNumber, selection, includeCost, ext) {
    const parts = [
        sanitizeFileNamePart(bomNumber) || 'BOM',
        sanitizeFileNamePart(selection?.fileTag || ''),
        includeCost ? 'COSTING' : 'PRODUCTION',
    ].filter(Boolean);
    return `${parts.join('-')}.${ext}`;
}
