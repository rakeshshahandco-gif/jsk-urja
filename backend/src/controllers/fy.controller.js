import httpStatus from 'http-status';
import { FinancialYear } from '../models/financialYear.model.js';
import { ApiError } from '../utils/ApiError.js';
import { ApiResponse } from '../utils/ApiResponse.js';
import { asyncHandler } from '../utils/asyncHandler.js';
import { formatUtcYmd, parseUtcDateOnly } from '../utils/fyUtils.js';
import {
    CREATE_ALLOWLIST,
    UPDATE_ALLOWLIST,
    assertCompanyCanMutateFY,
    assertExceptionalPeriodAuthorized,
    assertNoOverlappingFY,
    getUserId,
    isSuperadmin,
    pickAllowlistedPayload,
    recordFyAuditLog,
    resolveRequestCompanyId,
    runInFyTransaction,
    scanFinancialYearDependencies,
    snapshotFY,
    validateFyPayloadDates,
    withFyMutationLock,
} from '../services/fyValidation.service.js';

const VALID_STATUSES = new Set(['Active', 'Closed', 'Archived']);

function buildScopeFilterForRead(req) {
    const reqCompanyId = resolveRequestCompanyId(req);
    if (!reqCompanyId) return {};
    return {
        $or: [
            { companyId: reqCompanyId },
            { companyId: null },
            { companyId: { $exists: false } },
        ],
    };
}

function buildCurrentScopeFilter(companyId) {
    return companyId
        ? { companyId }
        : { $or: [{ companyId: null }, { companyId: { $exists: false } }] };
}

function getClientIp(req) {
    return String(req.headers?.['x-forwarded-for'] || req.ip || req.socket?.remoteAddress || '');
}

export const createFY = asyncHandler(async (req, res) => {
    const reqCompanyId = resolveRequestCompanyId(req);
    const scopeKey = reqCompanyId ? `company:${reqCompanyId}` : 'shared';

    const fy = await withFyMutationLock(scopeKey, async () => {
        const payload = pickAllowlistedPayload(req.body, CREATE_ALLOWLIST);

        if (payload.status !== undefined && !VALID_STATUSES.has(payload.status)) {
            throw new ApiError(httpStatus.BAD_REQUEST, `Invalid status "${payload.status}". Allowed: Active, Closed, Archived.`);
        }

        const isExceptionalPeriod = Boolean(payload.isExceptionalPeriod);
        if (isExceptionalPeriod) {
            assertExceptionalPeriodAuthorized(payload, req.user);
        }

        const dateValidation = validateFyPayloadDates({
            name: payload.name,
            startDate: payload.startDate,
            endDate: payload.endDate,
            isExceptionalPeriod,
        });

        const cleanName = dateValidation.parsedName.name;
        const userId = getUserId(req.user);
        const wantCurrent = Boolean(payload.isCurrent);
        if (wantCurrent && payload.status && payload.status !== 'Active') {
            throw new ApiError(httpStatus.BAD_REQUEST, 'Only an Active Financial Year can be marked as current.');
        }

        return runInFyTransaction(async (session) => {
            const existing = await FinancialYear.findOne({ name: cleanName }).session(session).lean();
            if (existing) {
                throw new ApiError(httpStatus.CONFLICT, 'Financial Year with this name already exists');
            }

            await assertNoOverlappingFY({
                startDate: dateValidation.start.date,
                endDate: dateValidation.end.date,
                companyId: reqCompanyId,
                session,
            });

            let created;
            try {
                const docs = await FinancialYear.create([{
                    name: cleanName,
                    startDate: dateValidation.start.date,
                    endDate: dateValidation.end.date,
                    statutoryTaxStartDate: dateValidation.parsedName.statutoryStartDate,
                    statutoryTaxEndDate: dateValidation.parsedName.statutoryEndDate,
                    status: payload.status || 'Active',
                    isCurrent: wantCurrent,
                    remarks: payload.remarks !== undefined ? String(payload.remarks).trim() : '',
                    companyId: reqCompanyId || null,
                    isExceptionalPeriod,
                    exceptionJustification: isExceptionalPeriod ? String(payload.exceptionJustification || '').trim() : '',
                    exceptionEvidenceRef: isExceptionalPeriod ? String(payload.exceptionEvidenceRef || '').trim() : '',
                    exceptionApprovedBy: isExceptionalPeriod ? userId : null,
                    exceptionApprovedAt: isExceptionalPeriod ? new Date() : null,
                    createdBy: userId,
                    updatedBy: userId,
                    lastChangeReason: String(
                        payload.changeReason
                        || (isExceptionalPeriod ? payload.exceptionJustification : 'Created Financial Year'),
                    ).trim(),
                }], { session });
                created = docs[0];
            } catch (err) {
                if (err?.code === 11000) {
                    throw new ApiError(httpStatus.CONFLICT, 'Financial Year with this name already exists');
                }
                throw err;
            }

            // Mandatory ACID audit trail inside the exact same transaction
            try {
                await recordFyAuditLog({
                    action: 'CREATE',
                    resourceId: created._id,
                    financialYear: created.name,
                    userId,
                    reason: created.lastChangeReason || 'Created Financial Year',
                    oldValue: null,
                    newValue: snapshotFY(created),
                    ipAddress: getClientIp(req),
                    companyId: reqCompanyId,
                    session,
                });
            } catch (auditErr) {
                throw new ApiError(
                    httpStatus.INTERNAL_SERVER_ERROR,
                    `Financial Year creation aborted because mandatory audit logging failed: ${auditErr.message}`,
                );
            }

            return created;
        });
    });

    res.status(httpStatus.CREATED).send(new ApiResponse(httpStatus.CREATED, fy, 'Financial Year created successfully'));
});

/** Ensure at least current + previous Indian FY exist (fresh / Render DB with no rows). */
const ensureBaselineFinancialYears = async () => {
    const count = await FinancialYear.countDocuments();
    if (count > 0) return;
    const now = new Date();
    const startYear = now.getUTCMonth() >= 3 ? now.getUTCFullYear() : now.getUTCFullYear() - 1;
    const prev = startYear - 1;
    const rows = [
        {
            name: `${prev}-${startYear}`,
            startDate: new Date(Date.UTC(prev, 3, 1, 0, 0, 0, 0)),
            endDate: new Date(Date.UTC(startYear, 2, 31, 0, 0, 0, 0)),
            statutoryTaxStartDate: new Date(Date.UTC(prev, 3, 1, 0, 0, 0, 0)),
            statutoryTaxEndDate: new Date(Date.UTC(startYear, 2, 31, 0, 0, 0, 0)),
            status: 'Active',
            isCurrent: false,
        },
        {
            name: `${startYear}-${startYear + 1}`,
            startDate: new Date(Date.UTC(startYear, 3, 1, 0, 0, 0, 0)),
            endDate: new Date(Date.UTC(startYear + 1, 2, 31, 0, 0, 0, 0)),
            statutoryTaxStartDate: new Date(Date.UTC(startYear, 3, 1, 0, 0, 0, 0)),
            statutoryTaxEndDate: new Date(Date.UTC(startYear + 1, 2, 31, 0, 0, 0, 0)),
            status: 'Active',
            isCurrent: true,
        },
    ];
    for (const row of rows) {
        await FinancialYear.findOneAndUpdate(
            { name: row.name },
            { $setOnInsert: row },
            { upsert: true },
        );
    }
};

export const getFYs = asyncHandler(async (req, res) => {
    await ensureBaselineFinancialYears();
    const filter = buildScopeFilterForRead(req);
    const fys = await FinancialYear.find(filter).sort({ startDate: -1 });
    res.send(new ApiResponse(httpStatus.OK, fys, 'Financial Years fetched successfully'));
});

export const getFYById = asyncHandler(async (req, res) => {
    const fy = await FinancialYear.findById(req.params.id);
    if (!fy) {
        throw new ApiError(httpStatus.NOT_FOUND, 'Financial Year not found');
    }
    const reqCompanyId = resolveRequestCompanyId(req);
    if (fy.companyId && reqCompanyId && String(fy.companyId) !== String(reqCompanyId)) {
        throw new ApiError(httpStatus.FORBIDDEN, 'Cross-company access denied for this Financial Year.');
    }
    res.send(new ApiResponse(httpStatus.OK, fy, 'Financial Year fetched successfully'));
});

export const getFYDependencies = asyncHandler(async (req, res) => {
    const fy = await FinancialYear.findById(req.params.id);
    if (!fy) {
        throw new ApiError(httpStatus.NOT_FOUND, 'Financial Year not found');
    }
    const reqCompanyId = resolveRequestCompanyId(req);
    if (fy.companyId && reqCompanyId && String(fy.companyId) !== String(reqCompanyId)) {
        throw new ApiError(httpStatus.FORBIDDEN, 'Cross-company access denied for this Financial Year.');
    }
    const deps = await scanFinancialYearDependencies(fy);
    res.send(new ApiResponse(httpStatus.OK, deps, 'Financial Year dependencies fetched successfully'));
});

export const updateFY = asyncHandler(async (req, res) => {
    const reqCompanyId = resolveRequestCompanyId(req);
    const scopeKey = reqCompanyId ? `company:${reqCompanyId}` : 'shared';

    const updated = await withFyMutationLock(scopeKey, async () => {
        const payload = pickAllowlistedPayload(req.body, UPDATE_ALLOWLIST);
        if (payload.status !== undefined && !VALID_STATUSES.has(payload.status)) {
            throw new ApiError(httpStatus.BAD_REQUEST, `Invalid status "${payload.status}". Allowed: Active, Closed, Archived.`);
        }

        return runInFyTransaction(async (session) => {
            const fy = await FinancialYear.findById(req.params.id).session(session);
            if (!fy) {
                throw new ApiError(httpStatus.NOT_FOUND, 'Financial Year not found');
            }

            // Full optimistic-concurrency preconditions (document version + changed fields)
            const curVersion = typeof fy.__v === 'number' ? fy.__v : 0;
            const curStartYmd = formatUtcYmd(fy.startDate);
            const curEndYmd = formatUtcYmd(fy.endDate);

            if (payload.expectedVersion !== undefined && Number(payload.expectedVersion) !== curVersion) {
                throw new ApiError(
                    httpStatus.CONFLICT,
                    `Optimistic concurrency mismatch: expected version ${payload.expectedVersion}, actual version ${curVersion}.`,
                );
            }
            if (payload.expectedName !== undefined && String(payload.expectedName).trim() !== fy.name) {
                throw new ApiError(
                    httpStatus.CONFLICT,
                    `Optimistic concurrency mismatch: expected name "${payload.expectedName}", actual "${fy.name}".`,
                );
            }
            if (payload.expectedStartDate !== undefined && formatUtcYmd(payload.expectedStartDate) !== curStartYmd) {
                throw new ApiError(
                    httpStatus.CONFLICT,
                    `Optimistic concurrency mismatch: expected startDate ${formatUtcYmd(payload.expectedStartDate)}, actual ${curStartYmd}.`,
                );
            }
            if (payload.expectedEndDate !== undefined && formatUtcYmd(payload.expectedEndDate) !== curEndYmd) {
                throw new ApiError(
                    httpStatus.CONFLICT,
                    `Optimistic concurrency mismatch: expected endDate ${formatUtcYmd(payload.expectedEndDate)}, actual ${curEndYmd}.`,
                );
            }

            const nextName = payload.name !== undefined ? String(payload.name).trim() : fy.name;
            const nextStartRaw = payload.startDate !== undefined ? payload.startDate : fy.startDate;
            const nextEndRaw = payload.endDate !== undefined ? payload.endDate : fy.endDate;
            const nextStatus = payload.status !== undefined ? payload.status : fy.status;
            const nextIsCurrent = payload.isCurrent !== undefined ? Boolean(payload.isCurrent) : Boolean(fy.isCurrent);
            const nextIsExceptional = payload.isExceptionalPeriod !== undefined
                ? Boolean(payload.isExceptionalPeriod)
                : Boolean(fy.isExceptionalPeriod);

            const nameChanged = nextName !== fy.name;
            const parsedNextStart = parseUtcDateOnly(nextStartRaw);
            const parsedNextEnd = parseUtcDateOnly(nextEndRaw);
            const startChanged = !parsedNextStart || parsedNextStart.ymd !== curStartYmd;
            const endChanged = !parsedNextEnd || parsedNextEnd.ymd !== curEndYmd;
            const datesOrNameChanged = nameChanged || startChanged || endChanged;

            // Validate payload dates & exceptional period governance
            const effectiveExceptionalPayload = {
                isExceptionalPeriod: nextIsExceptional,
                exceptionJustification: payload.exceptionJustification !== undefined
                    ? payload.exceptionJustification
                    : fy.exceptionJustification,
                exceptionEvidenceRef: payload.exceptionEvidenceRef !== undefined
                    ? payload.exceptionEvidenceRef
                    : fy.exceptionEvidenceRef,
                exceptionApproved: payload.exceptionApproved !== undefined
                    ? payload.exceptionApproved
                    : Boolean(fy.exceptionApprovedBy && !datesOrNameChanged && !payload.isExceptionalPeriod),
            };

            if (nextIsExceptional && (payload.isExceptionalPeriod === true || datesOrNameChanged)) {
                assertExceptionalPeriodAuthorized(effectiveExceptionalPayload, req.user);
            }

            const dateValidation = validateFyPayloadDates({
                name: nextName,
                startDate: nextStartRaw,
                endDate: nextEndRaw,
                isExceptionalPeriod: nextIsExceptional,
            });

            if (nextIsCurrent && nextStatus !== 'Active') {
                throw new ApiError(httpStatus.BAD_REQUEST, 'Cannot mark a Closed or Archived Financial Year as current.');
            }

            // Scan all referencing collections INSIDE the snapshot transaction
            const deps = await scanFinancialYearDependencies(fy, {
                proposedStartDate: datesOrNameChanged ? dateValidation.start.date : null,
                proposedEndDate: datesOrNameChanged ? dateValidation.end.date : null,
                session,
            });

            // Company-wise isolation check
            assertCompanyCanMutateFY(fy, req, deps);

            const changeReason = String(payload.changeReason || '').trim();

            if (datesOrNameChanged) {
                if (changeReason.length < 5) {
                    throw new ApiError(
                        httpStatus.BAD_REQUEST,
                        'A documented changeReason (minimum 5 characters) is required when modifying Financial Year name or dates.',
                    );
                }

                if (deps.hasActivePeriodLock && (!isSuperadmin(req.user) || payload.allowPostTransactionEdit !== true)) {
                    throw new ApiError(
                        httpStatus.FORBIDDEN,
                        `Financial Year "${fy.name}" has an active accounting/GST/TDS period lock; superadmin override with allowPostTransactionEdit and reason is required.`,
                    );
                }

                if (deps.totalCount > 0) {
                    if (nameChanged) {
                        throw new ApiError(
                            httpStatus.BAD_REQUEST,
                            `Cannot rename Financial Year "${fy.name}" because ${deps.totalCount} existing record(s) reference it across ${Object.keys(deps.byCollection).length} collection(s).`,
                        );
                    }

                    if (deps.orphanedByProposedRange > 0) {
                        throw new ApiError(
                            httpStatus.BAD_REQUEST,
                            `Cannot change Financial Year "${fy.name}" dates to ${dateValidation.start.ymd}..${dateValidation.end.ymd}: `
                            + `${deps.orphanedByProposedRange} existing dated record(s) would fall outside the new period `
                            + `(${Object.keys(deps.orphanedCollections).join(', ')}).`,
                        );
                    }

                    if (!isSuperadmin(req.user) || payload.allowPostTransactionEdit !== true) {
                        throw new ApiError(
                            httpStatus.FORBIDDEN,
                            `Financial Year "${fy.name}" has ${deps.totalCount} referenced record(s). `
                            + 'Modifying dates after transactions exist requires superadmin authorization with allowPostTransactionEdit: true and a documented changeReason.',
                        );
                    }
                }
            }

            if (nameChanged) {
                const dup = await FinancialYear.findOne({ name: dateValidation.parsedName.name, _id: { $ne: fy._id } })
                    .session(session)
                    .lean();
                if (dup) {
                    throw new ApiError(httpStatus.CONFLICT, 'Financial Year with this name already exists');
                }
            }

            await assertNoOverlappingFY({
                startDate: dateValidation.start.date,
                endDate: dateValidation.end.date,
                companyId: fy.companyId || reqCompanyId,
                excludeId: fy._id,
                session,
            });

            const beforeSnap = snapshotFY(fy);
            const userId = getUserId(req.user);

            const setFields = {
                name: dateValidation.parsedName.name,
                startDate: dateValidation.start.date,
                endDate: dateValidation.end.date,
                statutoryTaxStartDate: dateValidation.parsedName.statutoryStartDate,
                statutoryTaxEndDate: dateValidation.parsedName.statutoryEndDate,
                status: nextStatus,
                isCurrent: nextIsCurrent,
                remarks: payload.remarks !== undefined ? String(payload.remarks).trim() : (fy.remarks || ''),
                isExceptionalPeriod: nextIsExceptional,
                updatedBy: userId,
                lastChangeReason: changeReason || 'Updated Financial Year',
            };

            if (nextIsExceptional) {
                setFields.exceptionJustification = String(effectiveExceptionalPayload.exceptionJustification || '').trim();
                setFields.exceptionEvidenceRef = String(effectiveExceptionalPayload.exceptionEvidenceRef || '').trim();
                if (payload.isExceptionalPeriod === true || datesOrNameChanged) {
                    setFields.exceptionApprovedBy = userId;
                    setFields.exceptionApprovedAt = new Date();
                }
            } else {
                setFields.exceptionJustification = '';
                setFields.exceptionEvidenceRef = '';
                setFields.exceptionApprovedBy = null;
                setFields.exceptionApprovedAt = null;
            }

            if (nextIsCurrent) {
                await FinancialYear.updateMany(
                    { ...buildCurrentScopeFilter(fy.companyId || null), _id: { $ne: fy._id } },
                    { $set: { isCurrent: false } },
                    { session },
                );
            }

            // Conditional optimistic-concurrency update checking complete expected version + key fields
            let saved;
            try {
                saved = await FinancialYear.findOneAndUpdate(
                    {
                        _id: fy._id,
                        __v: curVersion,
                        name: fy.name,
                        startDate: fy.startDate,
                        endDate: fy.endDate,
                    },
                    {
                        $set: setFields,
                        $inc: { __v: 1 },
                    },
                    { session, new: true, runValidators: true },
                );
            } catch (err) {
                if (err?.code === 11000) {
                    throw new ApiError(httpStatus.CONFLICT, 'Financial Year with this name already exists');
                }
                throw err;
            }

            if (!saved) {
                throw new ApiError(
                    httpStatus.CONFLICT,
                    'Concurrent modification detected while updating Financial Year; transaction aborted safely.',
                );
            }

            // Mandatory ACID audit trail inside the exact same transaction
            try {
                await recordFyAuditLog({
                    action: 'UPDATE',
                    resourceId: saved._id,
                    financialYear: saved.name,
                    userId,
                    reason: saved.lastChangeReason,
                    oldValue: beforeSnap,
                    newValue: snapshotFY(saved),
                    ipAddress: getClientIp(req),
                    companyId: saved.companyId || reqCompanyId,
                    session,
                });
            } catch (auditErr) {
                throw new ApiError(
                    httpStatus.INTERNAL_SERVER_ERROR,
                    `Financial Year update aborted because mandatory audit logging failed: ${auditErr.message}`,
                );
            }

            return saved;
        });
    });

    res.send(new ApiResponse(httpStatus.OK, updated, 'Financial Year updated successfully'));
});

export const deleteFY = asyncHandler(async (req, res) => {
    const reqCompanyId = resolveRequestCompanyId(req);
    const scopeKey = reqCompanyId ? `company:${reqCompanyId}` : 'shared';

    await withFyMutationLock(scopeKey, async () => {
        await runInFyTransaction(async (session) => {
            const fy = await FinancialYear.findById(req.params.id).session(session);
            if (!fy) {
                throw new ApiError(httpStatus.NOT_FOUND, 'Financial Year not found');
            }

            const deps = await scanFinancialYearDependencies(fy, { session });
            assertCompanyCanMutateFY(fy, req, deps);

            if (fy.isCurrent) {
                throw new ApiError(httpStatus.BAD_REQUEST, 'Cannot delete the current active Financial Year.');
            }

            if (deps.hasActivePeriodLock) {
                throw new ApiError(
                    httpStatus.FORBIDDEN,
                    `Cannot delete Financial Year "${fy.name}" because an active accounting/GST/TDS period lock exists.`,
                );
            }

            if (deps.totalCount > 0) {
                const sampleCols = Object.keys(deps.byCollection).slice(0, 8).join(', ');
                throw new ApiError(
                    httpStatus.BAD_REQUEST,
                    `Cannot delete Financial Year "${fy.name}": ${deps.totalCount} dependent record(s) exist across `
                    + `${Object.keys(deps.byCollection).length} collection(s) (${sampleCols}).`,
                );
            }

            const beforeSnap = snapshotFY(fy);
            const fyId = fy._id;
            const fyName = fy.name;
            const fyCompanyId = fy.companyId || reqCompanyId;
            const userId = getUserId(req.user);
            const reason = String(req.body?.changeReason || 'Deleted unused Financial Year').trim();

            await fy.deleteOne({ session });

            try {
                await recordFyAuditLog({
                    action: 'DELETE',
                    resourceId: fyId,
                    financialYear: fyName,
                    userId,
                    reason,
                    oldValue: beforeSnap,
                    newValue: null,
                    ipAddress: getClientIp(req),
                    companyId: fyCompanyId,
                    session,
                });
            } catch (auditErr) {
                throw new ApiError(
                    httpStatus.INTERNAL_SERVER_ERROR,
                    `Financial Year deletion aborted because mandatory audit logging failed: ${auditErr.message}`,
                );
            }
        });
    });

    res.send(new ApiResponse(httpStatus.OK, null, 'Financial Year deleted successfully'));
});

export const getCurrentFY = asyncHandler(async (req, res) => {
    const scopeFilter = buildScopeFilterForRead(req);
    const reqCompanyId = resolveRequestCompanyId(req);

    let fy = null;
    if (reqCompanyId) {
        fy = await FinancialYear.findOne({ companyId: reqCompanyId, isCurrent: true });
    }
    if (!fy) {
        fy = await FinancialYear.findOne({ ...scopeFilter, isCurrent: true });
    }

    if (!fy) {
        // If none marked as current, try to find one matching today's date
        const today = new Date();
        fy = await FinancialYear.findOne({
            ...scopeFilter,
            startDate: { $lte: today },
            endDate: { $gte: today },
        });
    }

    if (!fy) {
        // Fallback to latest one
        fy = await FinancialYear.findOne(scopeFilter).sort({ startDate: -1 });
    }

    res.send(new ApiResponse(httpStatus.OK, fy, 'Current Financial Year fetched successfully'));
});

export const setCurrentFY = asyncHandler(async (req, res) => {
    const reqCompanyId = resolveRequestCompanyId(req);
    const scopeKey = reqCompanyId ? `company:${reqCompanyId}` : 'shared';

    const fy = await withFyMutationLock(scopeKey, async () => {
        return runInFyTransaction(async (session) => {
            const doc = await FinancialYear.findById(req.params.id).session(session);
            if (!doc) {
                throw new ApiError(httpStatus.NOT_FOUND, 'Financial Year not found');
            }

            assertCompanyCanMutateFY(doc, req);

            if (doc.status !== 'Active') {
                throw new ApiError(httpStatus.BAD_REQUEST, `Cannot set a ${doc.status} Financial Year as current.`);
            }

            const beforeSnap = snapshotFY(doc);
            const userId = getUserId(req.user);
            const curVersion = typeof doc.__v === 'number' ? doc.__v : 0;

            await FinancialYear.updateMany(
                { ...buildCurrentScopeFilter(doc.companyId || null), _id: { $ne: doc._id } },
                { $set: { isCurrent: false } },
                { session },
            );

            const saved = await FinancialYear.findOneAndUpdate(
                { _id: doc._id, __v: curVersion },
                {
                    $set: {
                        isCurrent: true,
                        updatedBy: userId,
                        lastChangeReason: String(req.body?.changeReason || 'Set Financial Year as current').trim(),
                    },
                    $inc: { __v: 1 },
                },
                { session, new: true },
            );

            if (!saved) {
                throw new ApiError(
                    httpStatus.CONFLICT,
                    'Concurrent modification detected while setting current Financial Year; transaction aborted safely.',
                );
            }

            try {
                await recordFyAuditLog({
                    action: 'UPDATE',
                    resourceId: saved._id,
                    financialYear: saved.name,
                    userId,
                    reason: saved.lastChangeReason,
                    oldValue: beforeSnap,
                    newValue: snapshotFY(saved),
                    ipAddress: getClientIp(req),
                    companyId: saved.companyId || reqCompanyId,
                    session,
                });
            } catch (auditErr) {
                throw new ApiError(
                    httpStatus.INTERNAL_SERVER_ERROR,
                    `Set current Financial Year aborted because mandatory audit logging failed: ${auditErr.message}`,
                );
            }

            return saved;
        });
    });

    res.send(new ApiResponse(httpStatus.OK, fy, 'Financial Year set as current'));
});
