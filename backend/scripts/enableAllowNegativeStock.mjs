/**
 * Idempotent: set Item.allowNegativeStock = true where it is not already true.
 *
 * LOCAL / production use only after owner approval.
 * Does NOT run on application startup.
 *
 * Usage:
 *   node scripts/enableAllowNegativeStock.mjs --dry-run
 *   node scripts/enableAllowNegativeStock.mjs --execute --confirm-db=<exactDbName>
 *   node scripts/enableAllowNegativeStock.mjs --rollback --backup=<path> --confirm-db=<exactDbName>
 *
 * Options:
 *   --company=<companyId>   limit to one company
 *   --backup=<path>         backup JSON path (required for execute and rollback)
 *   --allow-prod            required together with --execute when DB name contains "prod"
 */
import dotenv from 'dotenv';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import mongoose from 'mongoose';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const backendRoot = path.join(__dirname, '..');

dotenv.config({ path: path.join(backendRoot, '.env') });
if (!process.env.RENDER && process.env.NODE_ENV !== 'production') {
    dotenv.config({ path: path.join(backendRoot, '.env.local'), override: true });
}

const args = process.argv.slice(2);
const has = (flag) => args.includes(flag);
const val = (prefix) => {
    const hit = args.find((a) => a.startsWith(prefix));
    return hit ? hit.slice(prefix.length) : '';
};

const dryRun = has('--dry-run') || (!has('--execute') && !has('--rollback'));
const execute = has('--execute');
const rollback = has('--rollback');
const allowProd = has('--allow-prod');
const companyId = val('--company=');
const confirmDb = val('--confirm-db=');
const backupPathArg = val('--backup=');

function mongoUrl() {
    return process.env.MONGODB_URL || process.env.MONGO_URI || process.env.MONGODB_URI || '';
}

function isLocalHost(url) {
    return /localhost|127\.0\.0\.1/i.test(url);
}

function refuse(msg) {
    console.error(`REFUSED: ${msg}`);
    process.exit(2);
}

async function loadCounts(col, filter) {
    const total = await col.countDocuments(filter);
    const trueCount = await col.countDocuments({ ...filter, allowNegativeStock: true });
    const falseCount = await col.countDocuments({ ...filter, allowNegativeStock: false });
    const missingCount = await col.countDocuments({
        ...filter,
        $or: [{ allowNegativeStock: { $exists: false } }, { allowNegativeStock: null }],
    });
    return { total, trueCount, falseCount, missingCount };
}

const url = mongoUrl();
if (!url) refuse('MONGODB_URL is not set');

await mongoose.connect(url);
const db = mongoose.connection.db;
const dbName = db.databaseName;
const host = mongoose.connection.host || '';
console.log(JSON.stringify({ dbName, host, dryRun, execute, rollback, companyId: companyId || null }, null, 2));

if (/prod/i.test(dbName) && !allowProd) {
    refuse(`database "${dbName}" looks like production. Pass --allow-prod only after owner approval.`);
}
if ((execute || rollback) && confirmDb !== dbName) {
    refuse(`--confirm-db must exactly match connected database "${dbName}"`);
}
if (execute && !isLocalHost(url) && !allowProd) {
    refuse('non-local Mongo host requires --allow-prod after owner approval');
}

const items = db.collection('items');
const filter = {};
if (companyId) {
    if (!mongoose.isValidObjectId(companyId)) refuse('invalid --company id');
    filter.companyId = new mongoose.Types.ObjectId(companyId);
}

if (rollback) {
    if (!backupPathArg) refuse('--backup=<path> is required for rollback');
    const backup = JSON.parse(fs.readFileSync(backupPathArg, 'utf8'));
    if (backup.dbName !== dbName) refuse(`backup dbName ${backup.dbName} does not match ${dbName}`);
    let restored = 0;
    for (const row of backup.items || []) {
        const set = {};
        if (row.allowNegativeStock === undefined) {
            await items.updateOne(
                { _id: new mongoose.Types.ObjectId(row._id) },
                { $unset: { allowNegativeStock: '' } },
            );
        } else {
            set.allowNegativeStock = row.allowNegativeStock;
            await items.updateOne(
                { _id: new mongoose.Types.ObjectId(row._id) },
                { $set: set },
            );
        }
        restored += 1;
    }
    const after = await loadCounts(items, filter);
    console.log(JSON.stringify({ action: 'rollback', restored, after }, null, 2));
    await mongoose.disconnect();
    process.exit(0);
}

const before = await loadCounts(items, filter);
const companies = await items.aggregate([
    { $match: filter },
    {
        $group: {
            _id: '$companyId',
            total: { $sum: 1 },
            trueCount: { $sum: { $cond: [{ $eq: ['$allowNegativeStock', true] }, 1, 0] } },
            falseCount: { $sum: { $cond: [{ $eq: ['$allowNegativeStock', false] }, 1, 0] } },
            missingCount: {
                $sum: {
                    $cond: [
                        { $or: [{ $eq: ['$allowNegativeStock', null] }, { $not: ['$allowNegativeStock'] }] },
                        1,
                        0,
                    ],
                },
            },
        },
    },
]).toArray();

// missingCount above treats false as missing because $not false is true.
// Recompute company missing precisely.
const companyRows = [];
for (const row of companies) {
    const cFilter = { ...filter, companyId: row._id };
    const counts = await loadCounts(items, row._id ? cFilter : { ...filter, companyId: row._id });
    companyRows.push({
        companyId: row._id ? String(row._id) : null,
        ...counts,
    });
}

const toChangeFilter = {
    ...filter,
    $or: [
        { allowNegativeStock: false },
        { allowNegativeStock: { $exists: false } },
        { allowNegativeStock: null },
    ],
};
const affected = await items.find(toChangeFilter, {
    projection: { _id: 1, itemCode: 1, companyId: 1, allowNegativeStock: 1, isActive: 1 },
}).toArray();

const backup = {
    createdAt: new Date().toISOString(),
    dbName,
    host,
    companyId: companyId || null,
    before,
    items: affected.map((row) => ({
        _id: String(row._id),
        itemCode: row.itemCode || '',
        companyId: row.companyId ? String(row.companyId) : null,
        isActive: row.isActive,
        allowNegativeStock: Object.prototype.hasOwnProperty.call(row, 'allowNegativeStock')
            ? row.allowNegativeStock
            : undefined,
    })),
};

const defaultBackup = path.join(
    'D:/JSK-ARCHIVE/CRM-BACKUPS',
    `allow-negative-stock-${dbName}-${new Date().toISOString().replace(/[:.]/g, '-')}.json`,
);
const backupPath = backupPathArg || defaultBackup;

console.log(JSON.stringify({
    action: dryRun ? 'dry-run' : 'execute',
    before,
    companies: companyRows,
    affectedCount: affected.length,
    backupPath,
}, null, 2));

if (dryRun) {
    await mongoose.disconnect();
    process.exit(0);
}

fs.mkdirSync(path.dirname(backupPath), { recursive: true });
fs.writeFileSync(backupPath, JSON.stringify(backup, null, 2));

const result = await items.updateMany(toChangeFilter, { $set: { allowNegativeStock: true } });
const after = await loadCounts(items, filter);
const activeChanged = await items.countDocuments({
    _id: { $in: affected.map((r) => r._id) },
    isActive: { $nin: [true, false] },
});

console.log(JSON.stringify({
    action: 'execute',
    matched: result.matchedCount,
    modified: result.modifiedCount,
    after,
    backupPath,
    note: 'Only allowNegativeStock was updated. isActive and stock fields were not written.',
    activeFieldAnomaly: activeChanged,
}, null, 2));

await mongoose.disconnect();
