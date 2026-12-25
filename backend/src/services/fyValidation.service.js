import mongoose from 'mongoose';
import httpStatus from 'http-status';
import { FinancialYear } from '../models/financialYear.model.js';
import { AccountingAuditLog } from '../models/accountingAuditLog.model.js';
import { AccountingPeriodLock } from '../models/accountingPeriodLock.model.js';
import { ApiError } from '../utils/ApiError.js';
import {
    formatUtcYmd,
    getShortFY,
    parseUtcDateOnly,
    validateIndianFYDates,
} from '../utils/fyUtils.js';
import { companyScopeAls } from '../utils/companyScopeContext.js';
import { checkUserPermission } from '../utils/permissionUtils.js';

/**
 * Exhaustive catalog of known MongoDB collections referencing Financial Year
 * across accounting, GST, TDS/TCS, inventory, production, numbering, opening balances,
 * documents, service, and reporting modules.
 *
 * Used alongside dynamic `mongoose.models` schema discovery so dependency checks
 * never miss records even if a Mongoose model has not yet been imported in the process.
 */
export const KNOWN_FY_COLLECTIONS = [
    // Core Accounting & Locks
    { collection: 'vouchers', fyFields: ['financialYear'], dateFields: ['date'], category: 'accounting' },
    { collection: 'ledgerentries', fyFields: ['financialYear'], dateFields: ['date'], category: 'accounting' },
    { collection: 'billwiseadjustments', fyFields: ['financialYear'], dateFields: ['date'], category: 'accounting' },
    { collection: 'paymententries', fyFields: ['financialYear'], dateFields: ['paymentDate', 'date'], category: 'accounting' },
    { collection: 'pdccheques', fyFields: ['financialYear'], dateFields: ['chequeDate', 'date'], category: 'accounting' },
    { collection: 'pettycashentries', fyFields: ['financialYear'], dateFields: ['date'], category: 'accounting' },
    { collection: 'pettycashimportbatches', fyFields: ['financialYear'], dateFields: ['date'], category: 'accounting' },
    { collection: 'pettycashsettings', fyFields: ['financialYear'], dateFields: [], category: 'accounting' },
    { collection: 'bankstatementimports', fyFields: ['financialYear'], dateFields: [], category: 'accounting' },
    { collection: 'budgets', fyFields: ['financialYear'], dateFields: [], category: 'accounting' },
    { collection: 'accountingperiodlocks', fyFields: ['financialYear'], dateFields: [], category: 'accounting' },
    { collection: 'accountingauditlogs', fyFields: ['financialYear'], dateFields: [], category: 'audit', excludeSelfResourceType: 'FinancialYear' },

    // Sales, Purchase, Credit/Debit Notes & Numbering
    { collection: 'salesinvoices', fyFields: ['financialYear'], dateFields: ['invoiceDate'], category: 'sales' },
    { collection: 'purchaseinvoices', fyFields: ['financialYear'], dateFields: ['invoiceDate'], category: 'purchase' },
    { collection: 'creditdebitnotes', fyFields: ['financialYear'], dateFields: ['noteDate', 'date'], category: 'sales_purchase' },
    { collection: 'salesorders', fyFields: ['financialYear'], dateFields: ['soDate', 'orderDate'], category: 'sales' },
    { collection: 'purchaseorders', fyFields: ['financialYear'], dateFields: ['poDate', 'orderDate'], category: 'purchase' },
    { collection: 'purchaserfqs', fyFields: ['financialYear'], dateFields: ['date'], category: 'purchase' },
    { collection: 'supplierquotations', fyFields: ['financialYear'], dateFields: ['date'], category: 'purchase' },
    { collection: 'invoiceseries', fyFields: ['financialYear'], dateFields: [], category: 'numbering', matchShortFY: true },
    { collection: 'vouchertypes', fyFields: ['financialYear'], dateFields: [], category: 'numbering' },
    { collection: 'customerpricelists', fyFields: ['financialYear'], dateFields: ['effectiveFrom', 'date'], category: 'sales' },
    { collection: 'salesdocumentaudits', fyFields: ['financialYear', 'financialYearId'], dateFields: [], category: 'audit' },

    // GST Compliance
    { collection: 'gstr1periodstatuses', fyFields: ['financialYear'], dateFields: [], category: 'gst' },
    { collection: 'gstr1amendments', fyFields: ['financialYear'], dateFields: [], category: 'gst' },
    { collection: 'gstr2bdatas', fyFields: ['financialYear'], dateFields: ['invoiceDate'], category: 'gst' },
    { collection: 'gstr3badjustments', fyFields: ['financialYear'], dateFields: [], category: 'gst' },
    { collection: 'gstr9portalimports', fyFields: ['financialYear'], dateFields: [], category: 'gst' },
    { collection: 'gstreconauditlogs', fyFields: ['financialYear'], dateFields: [], category: 'gst' },
    { collection: 'gstrimportbatches', fyFields: ['financialYear'], dateFields: [], category: 'gst' },

    // TDS / TCS / Form 26AS
    { collection: 'tdsdeductions', fyFields: ['financialYear'], dateFields: ['paymentDate', 'deductionDate'], category: 'tds' },
    { collection: 'tdschallans', fyFields: ['financialYear'], dateFields: ['challanDate', 'deductionDate'], category: 'tds' },
    { collection: 'tdsreturns', fyFields: ['financialYear'], dateFields: [], category: 'tds' },
    { collection: 'tdsform16as', fyFields: ['financialYear'], dateFields: [], category: 'tds' },
    { collection: 'tdsvendorsectionbalances', fyFields: ['financialYear'], dateFields: [], category: 'tds' },
    { collection: 'tdsauditlogs', fyFields: ['financialYear'], dateFields: [], category: 'tds' },
    { collection: 'tcsdeductions', fyFields: ['financialYear'], dateFields: ['transactionDate'], category: 'tcs' },
    { collection: 'tcschallans', fyFields: ['financialYear'], dateFields: ['challanDate'], category: 'tcs' },
    { collection: 'form26as', fyFields: ['financialYear'], dateFields: ['transactionDate'], category: 'tds' },

    // Inventory, Production, Service & Textile
    { collection: 'grns', fyFields: ['financialYear'], dateFields: ['grnDate', 'date'], category: 'inventory' },
    { collection: 'stockledgers', fyFields: ['financialYear'], dateFields: ['date'], category: 'inventory' },
    { collection: 'items', fyFields: ['financialYearId'], dateFields: [], category: 'inventory' },
    { collection: 'workorders', fyFields: ['financialYear'], dateFields: ['plannedStart', 'date'], category: 'production' },
    { collection: 'productionsheets', fyFields: ['financialYear'], dateFields: ['orderDate', 'date'], category: 'production' },
    { collection: 'productionplannings', fyFields: ['financialYear'], dateFields: [], category: 'production' },
    { collection: 'modelconversions', fyFields: ['financialYear'], dateFields: ['date'], category: 'inventory' },
    { collection: 'faultyreceipts', fyFields: ['financialYear'], dateFields: ['date'], category: 'service' },
    { collection: 'repairjobcards', fyFields: ['financialYear'], dateFields: ['date'], category: 'service' },
    { collection: 'repairedstockinwards', fyFields: ['financialYear'], dateFields: ['date'], category: 'service' },
    { collection: 'replacementdispatches', fyFields: ['financialYear'], dateFields: ['date'], category: 'service' },
    { collection: 'reworkjobcards', fyFields: ['financialYear'], dateFields: ['date'], category: 'production' },
    { collection: 'scrapentries', fyFields: ['financialYear'], dateFields: ['date'], category: 'inventory' },
    { collection: 'workflowproductionlots', fyFields: ['financialYearId'], dateFields: [], category: 'production' },
    { collection: 'textileproductionorders', fyFields: ['financialYear'], dateFields: ['orderDate'], category: 'production' },
    { collection: 'textiledyeingchallans', fyFields: ['financialYear'], dateFields: [], category: 'production' },
    { collection: 'textileprocessoutputstocks', fyFields: ['financialYear'], dateFields: [], category: 'inventory' },
    { collection: 'textiletransformationentries', fyFields: ['financialYear'], dateFields: ['date'], category: 'production' },

    // Documents, Import Batches & Reports
    { collection: 'customerdocuments', fyFields: ['financialYearId'], dateFields: [], category: 'documents' },
    { collection: 'supplierdocuments', fyFields: ['financialYearId'], dateFields: [], category: 'documents' },
    { collection: 'importhistorylogs', fyFields: ['financialYear'], dateFields: [], category: 'imports' },
    { collection: 'smartimportbatches', fyFields: ['financialYear'], dateFields: [], category: 'imports' },
    { collection: 'scanentrydrafts', fyFields: ['financialYear'], dateFields: [], category: 'imports' },
    { collection: 'directormisaccesslogs', fyFields: ['financialYear'], dateFields: [], category: 'reports' },
];

export const CREATE_ALLOWLIST = [
    'name',
    'startDate',
    'endDate',
    'status',
    'isCurrent',
    'remarks',
    'isExceptionalPeriod',
    'exceptionJustification',
    'exceptionEvidenceRef',
    'exceptionApproved',
    'changeReason',
];

export const UPDATE_ALLOWLIST = [
    'name',
    'startDate',
    'endDate',
    'status',
    'isCurrent',
    'remarks',
    'isExceptionalPeriod',
    'exceptionJustification',
    'exceptionEvidenceRef',
    'exceptionApproved',
    'allowPostTransactionEdit',
    'changeReason',
    'expectedVersion',
    'expectedName',
    'expectedStartDate',
    'expectedEndDate',
];

/**
 * Pick only explicitly allowlisted keys from request body.
 * Rejects attempts to spoof protected ownership or approval metadata if passed explicitly.
 */
export const PROTECTED_FY_FIELDS = new Set([
    '_id',
    'companyId',
    'createdBy',
    'updatedBy',
    'createdAt',
    'updatedAt',
    '__v',
    'exceptionApprovedBy',
    'exceptionApprovedAt',
    'statutoryTaxStartDate',
    'statutoryTaxEndDate',
]);

export function pickAllowlistedPayload(body, allowlist) {
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
        throw new ApiError(httpStatus.BAD_REQUEST, 'Invalid request payload');
    }
    const clean = {};
    for (const key of allowlist) {
        if (Object.prototype.hasOwnProperty.call(body, key) && body[key] !== undefined) {
            clean[key] = body[key];
        }
    }
    return clean;
}

export function isSuperadmin(user) {
    const raw = user?.roleName || user?.role?.name || '';
    return String(raw).trim().toLowerCase() === 'superadmin';
}

export function getUserId(user) {
    return user?._id || user?.id || null;
}

/**
 * Resolve optional X-Company-Id from req (works on both scoped mutation routes
 * and company-scope-exempt GET routes when the header is provided).
 */
export function resolveRequestCompanyId(req) {
    if (req?.companyId && mongoose.Types.ObjectId.isValid(String(req.companyId))) {
        return new mongoose.Types.ObjectId(String(req.companyId));
    }
    const raw = req?.headers?.['x-company-id'] || req?.headers?.['X-Company-Id'];
    if (raw && typeof raw === 'string' && mongoose.Types.ObjectId.isValid(raw.trim())) {
        return new mongoose.Types.ObjectId(raw.trim());
    }
    return null;
}

/**
 * In-process async mutex keyed by scope to prevent concurrent FY mutations
 * from racing past overlap checks or leaving multiple `isCurrent: true` rows.
 */
const _scopeLocks = new Map();

export async function withFyMutationLock(scopeKey, fn) {
    const key = String(scopeKey || 'global');
    const prev = _scopeLocks.get(key) || Promise.resolve();
    let release;
    const next = new Promise((resolve) => {
        release = resolve;
    });
    const tail = prev.then(() => next);
    _scopeLocks.set(key, tail);

    await prev;
    try {
        return await fn();
    } finally {
        release();
        if (_scopeLocks.get(key) === tail) {
            _scopeLocks.delete(key);
        }
    }
}

/**
 * Build merged dependency target list combining KNOWN_FY_COLLECTIONS and any
 * registered Mongoose models whose schemas declare financialYear / financialYearId.
 */
function buildDependencyTargets() {
    const byCollection = new Map();
    for (const entry of KNOWN_FY_COLLECTIONS) {
        byCollection.set(entry.collection, {
            collection: entry.collection,
            fyFields: [...entry.fyFields],
            dateFields: [...entry.dateFields],
            category: entry.category,
            matchShortFY: Boolean(entry.matchShortFY),
            excludeSelfResourceType: entry.excludeSelfResourceType || null,
        });
    }

    for (const model of Object.values(mongoose.models)) {
        if (!model?.schema || model.modelName === 'FinancialYear') continue;
        const colName = model.collection?.name;
        if (!colName) continue;
        const fyFields = [];
        if (model.schema.path('financialYear')) fyFields.push('financialYear');
        if (model.schema.path('financialYearId')) fyFields.push('financialYearId');
        if (fyFields.length === 0) continue;

        const existing = byCollection.get(colName);
        if (existing) {
            for (const f of fyFields) {
                if (!existing.fyFields.includes(f)) existing.fyFields.push(f);
            }
        } else {
            const dateFields = [];
            for (const df of ['invoiceDate', 'voucherDate', 'poDate', 'soDate', 'orderDate', 'grnDate', 'paymentDate', 'noteDate', 'transactionDate', 'date']) {
                if (model.schema.path(df)) dateFields.push(df);
            }
            byCollection.set(colName, {
                collection: colName,
                fyFields,
                dateFields,
                category: 'other',
                matchShortFY: false,
                excludeSelfResourceType: null,
            });
        }
    }

    return [...byCollection.values()];
}

const ACCOUNTING_EXCEPTION_CATEGORIES = new Set([
    'accounting',
    'sales',
    'purchase',
    'sales_purchase',
    'gst',
    'tds',
]);

function toUtcDayEnd(raw) {
    const p = raw ? parseUtcDateOnly(raw) : null;
    return p ? new Date(Date.UTC(p.year, p.month - 1, p.day, 23, 59, 59, 999)) : null;
}

/**
 * Scan ALL referencing collections across the database (unfiltered by tenant ALS
 * so shared FYs cannot be broken by one company while another company holds records).
 *
 * Returns total dependency count, per-collection breakdown, distinct referencing companyIds,
 * active period locks, pre-existing out-of-range exceptions (reported separately and never mutated),
 * and count of dated records that would be NEWLY excluded by tightening either boundary of
 * [proposedStartDate, proposedEndDate] relative to the current FY dates.
 */
export async function scanFinancialYearDependencies(
    fyDoc,
    { proposedStartDate = null, proposedEndDate = null, session = null } = {},
) {
    const db = mongoose.connection?.db;
    if (!db) {
        throw new ApiError(httpStatus.INTERNAL_SERVER_ERROR, 'Database connection unavailable for dependency verification');
    }

    const fyName = String(fyDoc.name || '').trim();
    const shortFY = getShortFY(fyName);
    const fyId = fyDoc._id instanceof mongoose.Types.ObjectId
        ? fyDoc._id
        : new mongoose.Types.ObjectId(String(fyDoc._id));

    // Note: listCollections cannot run inside a MongoDB transaction; run it outside session,
    // while every countDocuments / distinct query runs inside { session } for snapshot isolation.
    const existingCols = new Set(
        (await db.listCollections({}, { nameOnly: true }).toArray()).map((c) => c.name),
    );
    const targets = buildDependencyTargets().filter((t) => existingCols.has(t.collection));
    const sessOpt = session ? { session } : {};

    const byCollection = {};
    const referencingCompanyIds = new Set();
    let totalCount = 0;
    let orphanedByProposedRange = 0;
    const orphanedCollections = {};
    let preExistingOutOfRange = 0;
    const preExistingOutOfRangeCollections = {};

    const curStart = fyDoc.startDate ? parseUtcDateOnly(fyDoc.startDate)?.date : null;
    const curEnd = toUtcDayEnd(fyDoc.endDate);
    const rangeStart = proposedStartDate ? parseUtcDateOnly(proposedStartDate)?.date : null;
    const rangeEnd = toUtcDayEnd(proposedEndDate);

    // Determine which boundaries are actually tightening relative to current FY dates.
    // Records that were ALREADY outside [curStart, curEnd] before the edit are reported
    // separately in preExistingOutOfRange and must not block an unrelated boundary fix.
    const startTightened = Boolean(rangeStart && (!curStart || rangeStart > curStart));
    const endTightened = Boolean(rangeEnd && (!curEnd || rangeEnd < curEnd));

    await companyScopeAls.run({}, async () => {
        for (const target of targets) {
            const orClauses = [];
            for (const f of target.fyFields) {
                if (f === 'financialYearId') {
                    orClauses.push({ financialYearId: fyId });
                    orClauses.push({ financialYearId: String(fyId) });
                } else {
                    const names = target.matchShortFY && shortFY ? [fyName, shortFY] : [fyName];
                    orClauses.push({ [f]: names.length > 1 ? { $in: names } : fyName });
                }
            }
            if (orClauses.length === 0) continue;

            const baseQuery = orClauses.length === 1 ? orClauses[0] : { $or: orClauses };
            const filter = target.excludeSelfResourceType
                ? { $and: [baseQuery, { resourceType: { $ne: target.excludeSelfResourceType } }] }
                : baseQuery;

            // Ignore soft-deleted records only where collection uses isDeleted; keep cancelled/posted protected!
            const col = db.collection(target.collection);
            const count = await col.countDocuments(filter, sessOpt);
            if (count <= 0) continue;

            totalCount += count;
            byCollection[target.collection] = { count, category: target.category };

            const distinctCompanies = await col.distinct('companyId', filter, sessOpt);
            for (const cid of distinctCompanies) {
                if (cid) referencingCompanyIds.add(String(cid));
            }

            if (target.dateFields.length > 0) {
                const dateField = target.dateFields[0];

                // 1. Report pre-existing records already outside current [curStart, curEnd]
                // as separate accounting/operational exceptions without mutating or blocking.
                if (curStart && curEnd) {
                    const preExistingQuery = {
                        $and: [
                            filter,
                            { [dateField]: { $type: 'date' } },
                            {
                                $or: [
                                    { [dateField]: { $lt: curStart } },
                                    { [dateField]: { $gt: curEnd } },
                                ],
                            },
                        ],
                    };
                    const preCount = await col.countDocuments(preExistingQuery, sessOpt);
                    if (preCount > 0) {
                        preExistingOutOfRange += preCount;
                        preExistingOutOfRangeCollections[target.collection] = {
                            count: preCount,
                            category: target.category,
                            exceptionType: ACCOUNTING_EXCEPTION_CATEGORIES.has(target.category)
                                ? 'accounting'
                                : 'operational',
                            dateField,
                        };
                    }
                }

                // 2. Block ONLY records that are NEWLY excluded by a tightened boundary.
                if (rangeStart && rangeEnd && (startTightened || endTightened)) {
                    const newlyExcludedClauses = [];
                    if (startTightened) {
                        if (curStart && curEnd) {
                            newlyExcludedClauses.push({
                                [dateField]: { $gte: curStart, $lt: rangeStart, $lte: curEnd },
                            });
                        } else {
                            newlyExcludedClauses.push({ [dateField]: { $lt: rangeStart } });
                        }
                    }
                    if (endTightened) {
                        if (curStart && curEnd) {
                            newlyExcludedClauses.push({
                                [dateField]: { $gt: rangeEnd, $lte: curEnd, $gte: curStart },
                            });
                        } else {
                            newlyExcludedClauses.push({ [dateField]: { $gt: rangeEnd } });
                        }
                    }

                    const newlyExcludedQuery = {
                        $and: [
                            filter,
                            { [dateField]: { $type: 'date' } },
                            newlyExcludedClauses.length === 1
                                ? newlyExcludedClauses[0]
                                : { $or: newlyExcludedClauses },
                        ],
                    };
                    const outCount = await col.countDocuments(newlyExcludedQuery, sessOpt);
                    if (outCount > 0) {
                        orphanedByProposedRange += outCount;
                        orphanedCollections[target.collection] = outCount;
                    }
                }
            }
        }
    });

    // Check active AccountingPeriodLock (reusing existing period-lock model)
    const activeLocks = await companyScopeAls.run({}, () => {
        const q = AccountingPeriodLock.find({ financialYear: fyName, isActive: true });
        if (session) q.session(session);
        return q.lean();
    });
    const hasActivePeriodLock = activeLocks.some(
        (l) => Boolean(l.booksLockedTill || l.gstLockedTill || l.tdsLockedTill),
    );

    return {
        financialYear: fyName,
        totalCount,
        byCollection,
        referencingCompanyIds: [...referencingCompanyIds],
        hasActivePeriodLock,
        activeLockCount: activeLocks.length,
        orphanedByProposedRange,
        orphanedCollections,
        preExistingOutOfRange,
        preExistingOutOfRangeCollections,
    };
}

/**
 * Enforce company-wise isolation without changing existing disableTenant:true architecture or indexes.
 */
export function assertCompanyCanMutateFY(fyDoc, req, deps = null) {
    const reqCompanyId = resolveRequestCompanyId(req);
    const fyCompanyId = fyDoc.companyId ? String(fyDoc.companyId) : null;

    if (fyCompanyId && reqCompanyId && fyCompanyId !== String(reqCompanyId)) {
        throw new ApiError(
            httpStatus.FORBIDDEN,
            'Cross-company access denied: cannot modify or delete a Financial Year owned by another company.',
        );
    }

    if (!fyCompanyId && deps && reqCompanyId && !isSuperadmin(req.user)) {
        const otherCompanies = (deps.referencingCompanyIds || []).filter(
            (cid) => cid !== String(reqCompanyId),
        );
        if (otherCompanies.length > 0) {
            throw new ApiError(
                httpStatus.FORBIDDEN,
                'Shared Financial Year is referenced by other companies; only superadmin can modify it.',
            );
        }
    }
}

/**
 * Validate exceptional financial period governance.
 * Superadmin alone is NOT sufficient — requires legal justification, documentary evidence reference,
 * explicit approval confirmation, and superadmin + FY management permission.
 */
export function assertExceptionalPeriodAuthorized(payload, user) {
    if (!payload.isExceptionalPeriod) return;

    if (!isSuperadmin(user) || !checkUserPermission(user, 'admin.financial_year.manage')) {
        throw new ApiError(
            httpStatus.FORBIDDEN,
            'Exceptional financial periods require superadmin authorization with Financial Year management permission.',
        );
    }

    const justification = String(payload.exceptionJustification || '').trim();
    if (justification.length < 15) {
        throw new ApiError(
            httpStatus.BAD_REQUEST,
            'Exceptional financial period requires a documented legal justification (minimum 15 characters, e.g., Companies Act Sec 2(41) basis).',
        );
    }

    const evidenceRef = String(payload.exceptionEvidenceRef || '').trim();
    if (evidenceRef.length < 3) {
        throw new ApiError(
            httpStatus.BAD_REQUEST,
            'Exceptional financial period requires a supporting documentary/legal evidence reference (e.g., Board Resolution / ROC / Tribunal order number).',
        );
    }

    if (payload.exceptionApproved !== true) {
        throw new ApiError(
            httpStatus.BAD_REQUEST,
            'Exceptional financial period requires explicit authorized approval confirmation (exceptionApproved: true).',
        );
    }
}

/**
 * Prevent overlapping FY date ranges within the applicable company scope.
 * Checks against company-owned FYs AND shared FYs (companyId == null).
 */
export async function assertNoOverlappingFY({ startDate, endDate, companyId = null, excludeId = null, session = null }) {
    const start = parseUtcDateOnly(startDate)?.date;
    const end = parseUtcDateOnly(endDate)?.date;
    if (!start || !end) return;

    const scopeClause = companyId
        ? { $or: [{ companyId }, { companyId: null }, { companyId: { $exists: false } }] }
        : {};

    const query = {
        ...scopeClause,
        startDate: { $lte: end },
        endDate: { $gte: start },
    };
    if (excludeId) {
        query._id = { $ne: excludeId };
    }

    const q = FinancialYear.findOne(query);
    if (session) q.session(session);
    const overlapping = await q.lean();
    if (overlapping) {
        throw new ApiError(
            httpStatus.CONFLICT,
            `Financial Year dates (${formatUtcYmd(start)} to ${formatUtcYmd(end)}) overlap with existing Financial Year "${overlapping.name}" `
            + `(${formatUtcYmd(overlapping.startDate)} to ${formatUtcYmd(overlapping.endDate)}).`,
        );
    }
}

/**
 * Snapshot FY document fields for immutable audit logging.
 */
export function snapshotFY(doc) {
    if (!doc) return null;
    const plain = typeof doc.toObject === 'function' ? doc.toObject() : doc;
    return {
        _id: plain._id ? String(plain._id) : null,
        __v: typeof plain.__v === 'number' ? plain.__v : 0,
        name: plain.name,
        startDate: formatUtcYmd(plain.startDate),
        endDate: formatUtcYmd(plain.endDate),
        statutoryTaxStartDate: formatUtcYmd(plain.statutoryTaxStartDate),
        statutoryTaxEndDate: formatUtcYmd(plain.statutoryTaxEndDate),
        status: plain.status,
        isCurrent: Boolean(plain.isCurrent),
        remarks: plain.remarks || '',
        companyId: plain.companyId ? String(plain.companyId) : null,
        isExceptionalPeriod: Boolean(plain.isExceptionalPeriod),
        exceptionJustification: plain.exceptionJustification || '',
        exceptionEvidenceRef: plain.exceptionEvidenceRef || '',
        exceptionApprovedBy: plain.exceptionApprovedBy ? String(plain.exceptionApprovedBy) : null,
    };
}

/**
 * Execute a Financial Year mutation + mandatory AccountingAuditLog inside a true
 * MongoDB ACID session transaction (snapshot readConcern + majority writeConcern).
 * Fails closed if the MongoDB deployment does not support ACID transactions.
 */
export async function runInFyTransaction(fn) {
    // Ensure target collections exist before starting a transaction (MongoDB cannot implicitly create collections in tx on older versions)
    await Promise.all([
        FinancialYear.createCollection().catch(() => {}),
        AccountingAuditLog.createCollection().catch(() => {}),
    ]);
    const session = await mongoose.startSession();
    try {
        let result;
        await session.withTransaction(
            async () => {
                result = await fn(session);
            },
            {
                readConcern: { level: 'snapshot' },
                writeConcern: { w: 'majority' },
            },
        );
        return result;
    } catch (err) {
        if (err instanceof ApiError) throw err;
        if (err?.code === 20 || /Transaction numbers are only allowed on a replica set/i.test(String(err?.message || ''))) {
            throw new ApiError(
                httpStatus.SERVICE_UNAVAILABLE,
                'Transactional Financial Year update requires a MongoDB replica set; mutation aborted safely.',
            );
        }
        throw err;
    } finally {
        await session.endSession();
    }
}

/**
 * Write mandatory append-only audit record into existing AccountingAuditLog.
 * Participates in the caller's ACID MongoDB session when provided.
 */
export async function recordFyAuditLog({
    action,
    resourceId,
    financialYear,
    userId,
    reason,
    oldValue,
    newValue,
    ipAddress = '',
    companyId = null,
    session = null,
}) {
    const payload = {
        action,
        moduleSource: 'FinancialYearMaster',
        resourceType: 'FinancialYear',
        resourceId,
        voucherNo: financialYear || '',
        financialYear: financialYear || '',
        userId: userId || null,
        reason: String(reason || '').trim(),
        oldValue,
        newValue,
        ipAddress: String(ipAddress || ''),
    };
    if (companyId) payload.companyId = companyId;
    if (session) {
        const created = await AccountingAuditLog.create([payload], { session });
        return Array.isArray(created) ? created[0] : created;
    }
    return AccountingAuditLog.create(payload);
}

/**
 * Validate complete FY creation/update business rules (reusable from controller & tests).
 */
export function validateFyPayloadDates(payload) {
    const res = validateIndianFYDates({
        name: payload.name,
        startDate: payload.startDate,
        endDate: payload.endDate,
        isExceptionalPeriod: Boolean(payload.isExceptionalPeriod),
    });
    if (!res.valid) {
        throw new ApiError(httpStatus.BAD_REQUEST, res.errors.join(' '));
    }
    return res;
}
