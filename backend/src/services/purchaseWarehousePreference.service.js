import { PurchaseWarehouseLocation } from '../models/purchaseWarehouseLocation.model.js';
import { PurchaseWarehouseUserPref } from '../models/purchaseWarehouseUserPref.model.js';
import { PurchaseOrder } from '../models/purchaseOrder.model.js';
import { ApiError } from '../utils/ApiError.js';
import httpStatus from 'http-status';

export const normalizeWarehouseName = (value) => String(value || '').trim().replace(/\s+/g, ' ');

export const warehouseNameKey = (value) => normalizeWarehouseName(value).toLowerCase();

const toLocationDto = (name) => ({ name });

async function findLocationByKey(nameKey) {
    if (!nameKey) return null;
    return PurchaseWarehouseLocation.findOne({ nameKey });
}

async function collectKnownWarehouseNames() {
    const [saved, poRows] = await Promise.all([
        PurchaseWarehouseLocation.find({}).select('name nameKey').lean(),
        PurchaseOrder.find({
            isDeleted: { $ne: true },
            warehouse: { $nin: ['', null] },
        }).select('warehouse').lean(),
    ]);

    const byKey = new Map();
    for (const row of saved) {
        const name = normalizeWarehouseName(row.name);
        const key = row.nameKey || warehouseNameKey(name);
        if (key && !byKey.has(key)) byKey.set(key, name);
    }
    for (const row of poRows) {
        const name = normalizeWarehouseName(row.warehouse);
        const key = warehouseNameKey(name);
        if (key && !byKey.has(key)) byKey.set(key, name);
    }

    return [...byKey.values()].sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' }));
}

async function getOrCreateUserPref(userId) {
    let pref = await PurchaseWarehouseUserPref.findOne({ userId });
    if (!pref) {
        pref = await PurchaseWarehouseUserPref.create({
            userId,
            defaultWarehouse: '',
            lastWarehouse: '',
        });
    }
    return pref;
}

export async function ensureWarehouseLocation(name, userId) {
    const normalized = normalizeWarehouseName(name);
    if (!normalized) {
        throw new ApiError(httpStatus.BAD_REQUEST, 'Warehouse / Store name is required');
    }
    const nameKey = warehouseNameKey(normalized);
    const existing = await findLocationByKey(nameKey);
    if (existing) {
        return { location: toLocationDto(existing.name), alreadyExists: true };
    }

    try {
        const created = await PurchaseWarehouseLocation.create({
            name: normalized,
            nameKey,
            createdBy: userId || null,
        });
        return { location: toLocationDto(created.name), alreadyExists: false };
    } catch (err) {
        if (err?.code === 11000) {
            const raced = await findLocationByKey(nameKey);
            if (raced) return { location: toLocationDto(raced.name), alreadyExists: true };
        }
        throw err;
    }
}

export async function getPurchaseWarehouseOptions(userId) {
    const [names, pref] = await Promise.all([
        collectKnownWarehouseNames(),
        userId ? PurchaseWarehouseUserPref.findOne({ userId }).lean() : null,
    ]);

    const defaultWarehouse = normalizeWarehouseName(pref?.defaultWarehouse);
    const lastWarehouse = normalizeWarehouseName(pref?.lastWarehouse);
    const suggestedWarehouse = defaultWarehouse || lastWarehouse || '';

    const locations = names.map((name) => ({ name }));
    if (suggestedWarehouse && !locations.some((row) => warehouseNameKey(row.name) === warehouseNameKey(suggestedWarehouse))) {
        locations.push({ name: suggestedWarehouse });
        locations.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
    }

    return {
        locations,
        defaultWarehouse,
        lastWarehouse,
        suggestedWarehouse,
    };
}

export async function addPurchaseWarehouseLocation(name, userId) {
    const result = await ensureWarehouseLocation(name, userId);
    const options = await getPurchaseWarehouseOptions(userId);
    return { ...result, ...options };
}

export async function setPurchaseWarehouseDefault(userId, warehouseName) {
    const normalized = normalizeWarehouseName(warehouseName);
    if (!normalized) {
        throw new ApiError(httpStatus.BAD_REQUEST, 'Select a Warehouse / Store before setting a default');
    }

    const names = await collectKnownWarehouseNames();
    const match = names.find((name) => warehouseNameKey(name) === warehouseNameKey(normalized));
    const ensured = match
        ? { name: match }
        : (await ensureWarehouseLocation(normalized, userId)).location;

    const pref = await getOrCreateUserPref(userId);
    pref.defaultWarehouse = ensured.name;
    await pref.save();
    return getPurchaseWarehouseOptions(userId);
}

export async function clearPurchaseWarehouseDefault(userId) {
    const pref = await PurchaseWarehouseUserPref.findOne({ userId });
    if (pref) {
        pref.defaultWarehouse = '';
        await pref.save();
    }
    return getPurchaseWarehouseOptions(userId);
}

export async function rememberPurchaseWarehouse({ userId, warehouse }) {
    const normalized = normalizeWarehouseName(warehouse);
    if (!userId || !normalized) return;

    await ensureWarehouseLocation(normalized, userId);
    const pref = await getOrCreateUserPref(userId);
    pref.lastWarehouse = normalized;
    await pref.save();
}
