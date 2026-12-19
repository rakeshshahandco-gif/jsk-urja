import { checkUserPermission } from './permissionUtils.js';

const COST_FIELDS = [
    'rate',
    'totalCost',
    'pointsLabourCost',
    'purchaseRate',
    'valuationRate',
];

const BOM_COST_FIELDS = [
    'totalRawMaterialCost',
    'totalProcessCost',
    'overheadCost',
    'labourCost',
    'labourCostPerPoint',
    'totalPointsLabourCost',
    'totalTextileProcessLabourCost',
    'finalProductionCostPerUnit',
    'standardCostUpdatedAt',
];

/**
 * View BOM Costing — narrowly scoped.
 * Superadmin and company admin keep existing costing access.
 * Other users need inventory.bom.view_costing.
 */
export function canViewBomCosting(user) {
    if (!user) return false;
    const raw = user.roleName || user.role?.name || '';
    const roleName = String(raw).trim().toLowerCase();
    if (roleName === 'superadmin' || roleName === 'admin') return true;
    return checkUserPermission(user, 'inventory.bom.view_costing');
}

export function resolveBomIncludeCost(user, requested) {
    const wantsCost = requested === true || requested === 'true';
    return wantsCost && canViewBomCosting(user);
}

function stripItemCost(item) {
    if (!item || typeof item !== 'object') return item;
    const next = { ...item };
    for (const key of COST_FIELDS) delete next[key];
    if (next.itemId && typeof next.itemId === 'object') {
        next.itemId = { ...next.itemId };
        delete next.itemId.purchaseRate;
        delete next.itemId.valuationRate;
    }
    return next;
}

export function stripBomCosting(bomDoc) {
    if (!bomDoc) return bomDoc;
    const plain = bomDoc?.toObject ? bomDoc.toObject() : { ...bomDoc };
    for (const key of BOM_COST_FIELDS) delete plain[key];
    if (Array.isArray(plain.components)) {
        plain.components = plain.components.map(stripItemCost);
    }
    if (Array.isArray(plain.textileProcessLabourCosts)) {
        plain.textileProcessLabourCosts = plain.textileProcessLabourCosts.map((row) => {
            const next = { ...row };
            delete next.rate;
            delete next.amount;
            return next;
        });
    }
    if (plain.finishedProductId && typeof plain.finishedProductId === 'object') {
        plain.finishedProductId = { ...plain.finishedProductId };
        delete plain.finishedProductId.purchaseRate;
        delete plain.finishedProductId.valuationRate;
        delete plain.finishedProductId.standardCost;
    }
    return plain;
}

export function preserveExistingBomCosting(existingBom, updateBody) {
    const existing = existingBom?.toObject ? existingBom.toObject() : existingBom;
    const next = { ...updateBody };
    for (const key of BOM_COST_FIELDS) {
        if (existing[key] !== undefined) next[key] = existing[key];
    }
    const existingComponents = existing.components || [];
    next.components = (updateBody.components || []).map((c, idx) => {
        const itemId = String(c.itemId?._id || c.itemId || '');
        const prev = existingComponents[idx]
            || existingComponents.find((row) => String(row.itemId?._id || row.itemId || '') === itemId)
            || {};
        return {
            ...c,
            rate: prev.rate ?? 0,
            totalCost: prev.totalCost ?? 0,
            pointsLabourCost: prev.pointsLabourCost ?? 0,
        };
    });
    if (Array.isArray(existing.textileProcessLabourCosts)) {
        next.textileProcessLabourCosts = existing.textileProcessLabourCosts;
    }
    return next;
}
