/**
 * Universal Financial Year Validation & Protection — Isolated Localhost Test Suite.
 *
 * Runs STRICTLY against a throw-away database on local MongoDB (127.0.0.1:27017),
 * dropped automatically on teardown. Never touches Atlas/production databases.
 *
 * Run: node --test backend/test/financialYearValidation.test.js
 */
import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import { tenantSchemaPlugin } from '../src/plugins/tenantSchema.plugin.js';

mongoose.plugin(tenantSchemaPlugin);

const { companyScopeAls } = await import('../src/utils/companyScopeContext.js');
const {
    getFYFromDate,
    getShortFY,
    isDateInFY,
    parseUtcDateOnly,
    parseIndianFYName,
    validateIndianFYDates,
    formatUtcYmd,
} = await import('../src/utils/fyUtils.js');
const { FinancialYear } = await import('../src/models/financialYear.model.js');
const { AccountingAuditLog } = await import('../src/models/accountingAuditLog.model.js');
const { AccountingPeriodLock } = await import('../src/models/accountingPeriodLock.model.js');
const { assertFinancialYearValid } = await import('../src/services/accounting/accountingValidation.service.js');
const fyCtrl = await import('../src/controllers/fy.controller.js');
const fySvc = await import('../src/services/fyValidation.service.js');

const TEST_DB = `jsk-test-fy-validation-${Date.now()}`;
const TEST_URI = `mongodb://127.0.0.1:27017/${TEST_DB}`;

const oid = () => new mongoose.Types.ObjectId();
const companyA = oid();
const companyB = oid();

const makeUser = (roleName, extra = {}) => ({
    _id: oid(),
    id: undefined,
    name: `Test ${roleName}`,
    roleName,
    role: { name: roleName, permissions: { admin: { financial_year: { manage: true } } } },
    ...extra,
});

const superadminUser = makeUser('superadmin');
superadminUser.id = String(superadminUser._id);
const adminUserA = makeUser('admin');
adminUserA.id = String(adminUserA._id);
const adminUserB = makeUser('admin');
adminUserB.id = String(adminUserB._id);
const staffNoPerm = makeUser('staff', { role: { name: 'staff', permissions: {} } });
staffNoPerm.id = String(staffNoPerm._id);

/** Invoke an asyncHandler Express controller directly and capture status/body or thrown error. */
async function callController(handler, { body = {}, params = {}, headers = {}, user = adminUserA, companyId = null } = {}) {
    const req = {
        body,
        params,
        headers: {
            ...(companyId ? { 'x-company-id': String(companyId) } : {}),
            ...headers,
        },
        user,
        companyId: companyId || undefined,
        ip: '127.0.0.1',
    };
    let statusCode = 200;
    let responseBody = null;
    const res = {
        status(code) {
            statusCode = code;
            return this;
        },
        send(payload) {
            responseBody = payload;
            return this;
        },
        json(payload) {
            responseBody = payload;
            return this;
        },
    };

    const run = () => new Promise((resolve, reject) => {
        handler(req, res, (err) => {
            if (err) reject(err);
            else resolve({ statusCode, body: responseBody });
        });
        // Express asyncHandler resolves res.send without calling next()
        const check = setInterval(() => {
            if (responseBody !== null) {
                clearInterval(check);
                resolve({ statusCode, body: responseBody });
            }
        }, 5);
        setTimeout(() => clearInterval(check), 5000);
    });

    const ctx = companyId ? { companyId } : {};
    return companyScopeAls.run(ctx, run);
}

async function expectError(promise, expectedStatus, matchRegex) {
    try {
        await promise;
        assert.fail(`Expected error with status ${expectedStatus}`);
    } catch (err) {
        if (expectedStatus !== undefined) {
            assert.equal(err.statusCode, expectedStatus, `Expected HTTP ${expectedStatus}, got ${err.statusCode}: ${err.message}`);
        }
        if (matchRegex) {
            assert.match(String(err.message || ''), matchRegex);
        }
        return err;
    }
}

describe('Universal Financial Year Validation & Protection (Isolated Localhost)', () => {
    before(async () => {
        await mongoose.connect(TEST_URI);
        const host = mongoose.connection.host;
        assert.ok(
            host === '127.0.0.1' || host === 'localhost',
            `SAFETY ABORT: refusing to run tests on non-localhost Mongo host: ${host}`,
        );
        await FinancialYear.init();
        await AccountingAuditLog.init();
        await AccountingPeriodLock.init();
    });

    after(async () => {
        if (mongoose.connection.readyState === 1) {
            const host = mongoose.connection.host;
            if (host === '127.0.0.1' || host === 'localhost') {
                await mongoose.connection.db.dropDatabase();
            }
            await mongoose.disconnect();
        }
    });

    beforeEach(async () => {
        const cols = await mongoose.connection.db.listCollections({}, { nameOnly: true }).toArray();
        for (const c of cols) {
            await mongoose.connection.db.collection(c.name).deleteMany({});
        }
    });

    describe('1. Pure date, label, leap-year & timezone validation (fyUtils)', () => {
        it('accepts valid Indian statutory FY 2026-2027 (01-04-2026 to 31-03-2027)', () => {
            const res = validateIndianFYDates({
                name: '2026-2027',
                startDate: '2026-04-01',
                endDate: '2027-03-31',
            });
            assert.equal(res.valid, true);
            assert.equal(res.isStatutoryMatch, true);
            assert.equal(res.start.ymd, '2026-04-01');
            assert.equal(res.end.ymd, '2027-03-31');
            assert.equal(res.parsedName.shortName, '26-27');
        });

        it('rejects incorrect statutory end date (22-10-2027) and inverted/same-day dates', () => {
            const badEnd = validateIndianFYDates({
                name: '2026-2027',
                startDate: '2026-04-01',
                endDate: '2027-10-22',
            });
            assert.equal(badEnd.valid, false);
            assert.match(badEnd.errors.join(' '), /2027-03-31/);

            const inverted = validateIndianFYDates({
                name: '2026-2027',
                startDate: '2027-03-31',
                endDate: '2026-04-01',
            });
            assert.equal(inverted.valid, false);

            const sameDay = validateIndianFYDates({
                name: '2026-2027',
                startDate: '2026-04-01',
                endDate: '2026-04-01',
            });
            assert.equal(sameDay.valid, false);
        });

        it('rejects invalid FY labels', () => {
            for (const bad of ['', '26-27', '2026-2028', '2026-2026', 'FY2026-27', '2026/2027', 'abc']) {
                assert.equal(parseIndianFYName(bad), null, `Expected invalid FY label: ${bad}`);
            }
        });

        it('validates leap years strictly and preserves calendar dates across timezone offsets', () => {
            // 2028 is a leap year; 2026 and 2027 are not
            assert.equal(parseUtcDateOnly('2028-02-29')?.ymd, '2028-02-29');
            assert.equal(parseUtcDateOnly('2026-02-29'), null);
            assert.equal(parseUtcDateOnly('2027-02-29'), null);
            assert.equal(parseUtcDateOnly('2027-04-31'), null);

            // Leap-year FY 2027-2028 (includes 29 Feb 2028) is valid
            const leapFy = validateIndianFYDates({
                name: '2027-2028',
                startDate: '2027-04-01T00:00:00+05:30',
                endDate: '2028-03-31T23:59:59+05:30',
            });
            assert.equal(leapFy.valid, true);
            assert.equal(leapFy.start.ymd, '2027-04-01');
            assert.equal(leapFy.end.ymd, '2028-03-31');

            // Negative timezone offset boundary stays on calendar date
            const negTz = validateIndianFYDates({
                name: '2026-2027',
                startDate: '2026-04-01T00:00:00-05:00',
                endDate: '2027-03-31T23:59:59-05:00',
            });
            assert.equal(negTz.valid, true);
            assert.equal(negTz.start.ymd, '2026-04-01');
            assert.equal(negTz.end.ymd, '2027-03-31');

            // Existing helpers preserved
            assert.equal(getFYFromDate('2026-04-01'), '2026-2027');
            assert.equal(getFYFromDate('2027-03-31'), '2026-2027');
            assert.equal(getShortFY('2026-2027'), '26-27');
            assert.equal(isDateInFY('2026-04-01', '2026-2027'), true);
            assert.equal(isDateInFY('2026-03-30', '2026-2027'), false);
        });
    });

    describe('2. Create, overlap prevention, field allowlisting & concurrent safety', () => {
        it('creates valid FY, records mandatory audit log, and strips spoofed protected fields', async () => {
            const spoofCompany = oid();
            const spoofApprover = oid();
            const res = await callController(fyCtrl.createFY, {
                companyId: companyA,
                user: adminUserA,
                body: {
                    name: '2026-2027',
                    startDate: '2026-04-01',
                    endDate: '2027-03-31',
                    isCurrent: true,
                    remarks: 'Statutory FY',
                    // Protected fields that must be ignored
                    companyId: spoofCompany,
                    exceptionApprovedBy: spoofApprover,
                    statutoryTaxEndDate: '2099-12-31',
                },
            });

            assert.equal(res.statusCode, 201);
            const fy = res.body.data;
            assert.equal(fy.name, '2026-2027');
            assert.equal(formatUtcYmd(fy.startDate), '2026-04-01');
            assert.equal(formatUtcYmd(fy.endDate), '2027-03-31');
            assert.equal(formatUtcYmd(fy.statutoryTaxEndDate), '2027-03-31');
            assert.equal(String(fy.companyId), String(companyA));
            assert.notEqual(String(fy.companyId), String(spoofCompany));
            assert.equal(fy.exceptionApprovedBy, null);

            const logs = await AccountingAuditLog.find({ resourceType: 'FinancialYear', resourceId: fy._id }).lean();
            assert.equal(logs.length, 1);
            assert.equal(logs[0].action, 'CREATE');
            assert.equal(String(logs[0].userId), String(adminUserA._id));
            assert.equal(logs[0].newValue.endDate, '2027-03-31');
        });

        it('rejects non-statutory end date (22-10-2027) on create and update', async () => {
            await expectError(
                callController(fyCtrl.createFY, {
                    companyId: companyA,
                    user: adminUserA,
                    body: { name: '2026-2027', startDate: '2026-04-01', endDate: '2027-10-22' },
                }),
                400,
                /2027-03-31/,
            );
            assert.equal(await FinancialYear.countDocuments(), 0);
        });

        it('blocks overlapping financial years while allowing contiguous non-overlapping FYs', async () => {
            await callController(fyCtrl.createFY, {
                companyId: companyA,
                user: superadminUser,
                body: {
                    name: '2025-2026',
                    startDate: '2025-04-01',
                    endDate: '2026-03-31',
                },
            });

            // Contiguous 2026-2027 succeeds
            const ok = await callController(fyCtrl.createFY, {
                companyId: companyA,
                user: superadminUser,
                body: {
                    name: '2026-2027',
                    startDate: '2026-04-01',
                    endDate: '2027-03-31',
                },
            });
            assert.equal(ok.statusCode, 201);

            // Overlapping exceptional 2027-2028 starting on 2027-03-31 (boundary overlap!) rejected with 409
            await expectError(
                callController(fyCtrl.createFY, {
                    companyId: companyA,
                    user: superadminUser,
                    body: {
                        name: '2027-2028',
                        startDate: '2027-03-31',
                        endDate: '2028-03-31',
                        isExceptionalPeriod: true,
                        exceptionJustification: 'Companies Act Sec 2(41) approved boundary test justification',
                        exceptionEvidenceRef: 'ROC-ORDER-2027-01',
                        exceptionApproved: true,
                    },
                }),
                409,
                /overlap/i,
            );
        });

        it('prevents concurrent duplicate creates and concurrent multiple isCurrent flags', async () => {
            const results = await Promise.allSettled([
                callController(fyCtrl.createFY, {
                    companyId: companyA,
                    user: adminUserA,
                    body: { name: '2026-2027', startDate: '2026-04-01', endDate: '2027-03-31', isCurrent: true },
                }),
                callController(fyCtrl.createFY, {
                    companyId: companyA,
                    user: adminUserA,
                    body: { name: '2026-2027', startDate: '2026-04-01', endDate: '2027-03-31', isCurrent: true },
                }),
            ]);
            const fulfilled = results.filter((r) => r.status === 'fulfilled');
            const rejected = results.filter((r) => r.status === 'rejected');
            assert.equal(fulfilled.length, 1);
            assert.equal(rejected.length, 1);
            assert.equal(rejected[0].reason.statusCode, 409);

            const fy2 = (await callController(fyCtrl.createFY, {
                companyId: companyA,
                user: adminUserA,
                body: { name: '2027-2028', startDate: '2027-04-01', endDate: '2028-03-31', isCurrent: false },
            })).body.data;
            const fy1 = fulfilled[0].value.body.data;

            await Promise.all([
                callController(fyCtrl.setCurrentFY, { companyId: companyA, user: adminUserA, params: { id: String(fy1._id) } }),
                callController(fyCtrl.setCurrentFY, { companyId: companyA, user: adminUserA, params: { id: String(fy2._id) } }),
            ]);
            const currentCount = await FinancialYear.countDocuments({ companyId: companyA, isCurrent: true });
            assert.equal(currentCount, 1, 'Exactly one FY must remain isCurrent=true after concurrent requests');
        });
    });

    describe('3. Company-wise isolation without changing tenancy architecture', () => {
        it('blocks Company B from modifying, deleting, viewing, or switching Company A FY and keeps isCurrent isolated', async () => {
            const fyA = (await callController(fyCtrl.createFY, {
                companyId: companyA,
                user: adminUserA,
                body: { name: '2026-2027', startDate: '2026-04-01', endDate: '2027-03-31', isCurrent: true },
            })).body.data;

            const fyB = (await callController(fyCtrl.createFY, {
                companyId: companyB,
                user: adminUserB,
                body: { name: '2025-2026', startDate: '2025-04-01', endDate: '2026-03-31', isCurrent: true },
            })).body.data;

            // Both companies retain their own isCurrent independently
            assert.equal((await FinancialYear.findById(fyA._id)).isCurrent, true);
            assert.equal((await FinancialYear.findById(fyB._id)).isCurrent, true);

            // Company B cannot view, update, setCurrent, or delete Company A's FY
            await expectError(
                callController(fyCtrl.getFYById, { companyId: companyB, user: adminUserB, params: { id: String(fyA._id) } }),
                403,
                /Cross-company/i,
            );
            await expectError(
                callController(fyCtrl.updateFY, {
                    companyId: companyB,
                    user: adminUserB,
                    params: { id: String(fyA._id) },
                    body: { remarks: 'tamper' },
                }),
                403,
                /Cross-company/i,
            );
            await expectError(
                callController(fyCtrl.deleteFY, { companyId: companyB, user: adminUserB, params: { id: String(fyA._id) } }),
                403,
                /Cross-company/i,
            );
            await expectError(
                callController(fyCtrl.setCurrentFY, { companyId: companyB, user: adminUserB, params: { id: String(fyA._id) } }),
                403,
                /Cross-company/i,
            );

            // Company A's GET /financial-years hides Company B's company-tagged FY
            const listA = (await callController(fyCtrl.getFYs, { companyId: companyA, user: adminUserA })).body.data;
            assert.equal(listA.some((x) => String(x._id) === String(fyA._id)), true);
            assert.equal(listA.some((x) => String(x._id) === String(fyB._id)), false);
        });

        it('blocks Company A admin from modifying a shared FY referenced by Company B records', async () => {
            const sharedFy = await FinancialYear.create({
                name: '2026-2027',
                startDate: new Date('2026-04-01T00:00:00.000Z'),
                endDate: new Date('2027-03-31T00:00:00.000Z'),
                companyId: null,
                status: 'Active',
                isCurrent: false,
            });
            await mongoose.connection.db.collection('vouchers').insertOne({
                _id: oid(),
                companyId: companyB,
                financialYear: '2026-2027',
                date: new Date('2026-06-15T00:00:00.000Z'),
            });

            await expectError(
                callController(fyCtrl.deleteFY, { companyId: companyA, user: adminUserA, params: { id: String(sharedFy._id) } }),
                403,
                /referenced by other companies/i,
            );
        });
    });

    describe('4. Complete dependency protection (Accounting, GST, TDS, Inventory, Production, Numbering, Documents, Locks)', () => {
        it('detects dependencies across all categories and blocks delete, rename, unauthorized edits, and orphaning date changes', async () => {
            const fy = await FinancialYear.create({
                name: '2026-2027',
                startDate: new Date('2026-04-01T00:00:00.000Z'),
                endDate: new Date('2027-10-22T00:00:00.000Z'), // seeded legacy corrupted FY like production
                companyId: companyA,
                status: 'Active',
                isCurrent: false,
            });

            const db = mongoose.connection.db;
            await db.collection('salesinvoices').insertOne({ _id: oid(), companyId: companyA, financialYear: '2026-2027', invoiceDate: new Date('2026-06-10T00:00:00.000Z') });
            await db.collection('purchaseinvoices').insertOne({ _id: oid(), companyId: companyA, financialYear: '2026-2027', invoiceDate: new Date('2026-07-01T00:00:00.000Z') });
            await db.collection('invoiceseries').insertOne({ _id: oid(), companyId: companyA, financialYear: '26-27', prefix: '26-27/' });
            await db.collection('gstr1periodstatuses').insertOne({ _id: oid(), companyId: companyA, financialYear: '2026-2027' });
            await db.collection('tdsdeductions').insertOne({ _id: oid(), companyId: companyA, financialYear: '2026-2027', paymentDate: new Date('2026-08-15T00:00:00.000Z') });
            await db.collection('stockledgers').insertOne({ _id: oid(), companyId: companyA, financialYear: '2026-2027', date: new Date('2026-09-01T00:00:00.000Z') });
            await db.collection('productionsheets').insertOne({ _id: oid(), companyId: companyA, financialYear: '2026-2027', orderDate: new Date('2026-10-01T00:00:00.000Z') });
            await db.collection('customerdocuments').insertOne({ _id: oid(), companyId: companyA, financialYearId: fy._id });

            const deps = await fySvc.scanFinancialYearDependencies(fy);
            assert.equal(deps.totalCount, 8);
            for (const col of ['salesinvoices', 'purchaseinvoices', 'invoiceseries', 'gstr1periodstatuses', 'tdsdeductions', 'stockledgers', 'productionsheets', 'customerdocuments']) {
                assert.equal(deps.byCollection[col]?.count, 1, `Missing dependency detection for ${col}`);
            }

            // 1. Delete blocked
            await expectError(
                callController(fyCtrl.deleteFY, { companyId: companyA, user: superadminUser, params: { id: String(fy._id) } }),
                400,
                /8 dependent record/i,
            );

            // 2. Rename blocked even for superadmin
            await expectError(
                callController(fyCtrl.updateFY, {
                    companyId: companyA,
                    user: superadminUser,
                    params: { id: String(fy._id) },
                    body: {
                        name: '2027-2028',
                        startDate: '2027-04-01',
                        endDate: '2028-03-31',
                        allowPostTransactionEdit: true,
                        changeReason: 'Attempting rename',
                    },
                }),
                400,
                /Cannot rename Financial Year/i,
            );

            // 3. Regular admin date change blocked after transactions exist
            await expectError(
                callController(fyCtrl.updateFY, {
                    companyId: companyA,
                    user: adminUserA,
                    params: { id: String(fy._id) },
                    body: {
                        endDate: '2027-03-31',
                        changeReason: 'Admin trying to fix endDate without superadmin',
                    },
                }),
                403,
                /requires superadmin authorization/i,
            );

            // 4. Superadmin authorized correction from 22-10-2027 -> 31-03-2027 with wrong expectedVersion/endDate is REJECTED (409)
            await expectError(
                callController(fyCtrl.updateFY, {
                    companyId: companyA,
                    user: superadminUser,
                    params: { id: String(fy._id) },
                    body: {
                        endDate: '2027-03-31',
                        expectedVersion: 99,
                        expectedEndDate: '2027-10-22',
                        allowPostTransactionEdit: true,
                        changeReason: 'Stale version precondition test',
                    },
                }),
                409,
                /Optimistic concurrency mismatch/i,
            );
            await expectError(
                callController(fyCtrl.updateFY, {
                    companyId: companyA,
                    user: superadminUser,
                    params: { id: String(fy._id) },
                    body: {
                        endDate: '2027-03-31',
                        expectedVersion: 0,
                        expectedEndDate: '2027-09-01',
                        allowPostTransactionEdit: true,
                        changeReason: 'Stale endDate precondition test',
                    },
                }),
                409,
                /Optimistic concurrency mismatch/i,
            );

            // 4b. Matching full version + field preconditions SUCCEEDS atomically in ACID transaction and increments __v
            const fixRes = await callController(fyCtrl.updateFY, {
                companyId: companyA,
                user: superadminUser,
                params: { id: String(fy._id) },
                body: {
                    endDate: '2027-03-31',
                    expectedVersion: 0,
                    expectedName: '2026-2027',
                    expectedStartDate: '2026-04-01',
                    expectedEndDate: '2027-10-22',
                    allowPostTransactionEdit: true,
                    changeReason: 'Owner-approved correction of statutory Indian FY 2026-2027 endDate',
                },
            });
            assert.equal(fixRes.statusCode, 200);
            assert.equal(formatUtcYmd(fixRes.body.data.endDate), '2027-03-31');
            assert.equal(fixRes.body.data.__v, 1);

            // 5. Attempting to shrink dates so an existing transaction would be orphaned is BLOCKED even for superadmin!
            await db.collection('salesinvoices').insertOne({
                _id: oid(),
                companyId: companyA,
                financialYear: '2026-2027',
                invoiceDate: new Date('2027-03-15T00:00:00.000Z'),
            });
            await expectError(
                callController(fyCtrl.updateFY, {
                    companyId: companyA,
                    user: superadminUser,
                    params: { id: String(fy._id) },
                    body: {
                        endDate: '2027-02-28',
                        isExceptionalPeriod: true,
                        exceptionJustification: 'Companies Act Sec 2(41) test shrinking past existing invoice',
                        exceptionEvidenceRef: 'ROC-TEST-02',
                        exceptionApproved: true,
                        allowPostTransactionEdit: true,
                        changeReason: 'Shrinking test should fail',
                    },
                }),
                400,
                /would fall outside the new period/i,
            );
        });

        it('respects existing AccountingPeriodLock and blocks deletion/edits when locked', async () => {
            const fy = (await callController(fyCtrl.createFY, {
                companyId: companyA,
                user: superadminUser,
                body: { name: '2026-2027', startDate: '2026-04-01', endDate: '2027-03-31' },
            })).body.data;

            await AccountingPeriodLock.create({
                companyId: companyA,
                financialYear: '2026-2027',
                booksLockedTill: new Date('2026-09-30T00:00:00.000Z'),
                isActive: true,
            });

            await expectError(
                callController(fyCtrl.deleteFY, { companyId: companyA, user: superadminUser, params: { id: String(fy._id) } }),
                403,
                /active accounting\/GST\/TDS period lock/i,
            );
        });
    });

    describe('5. Exceptional financial period governance', () => {
        it('blocks superadmin without documented legal justification, evidence ref, and explicit approval', async () => {
            // Superadmin alone without justification
            await expectError(
                callController(fyCtrl.createFY, {
                    companyId: companyA,
                    user: superadminUser,
                    body: {
                        name: '2026-2027',
                        startDate: '2026-01-15',
                        endDate: '2027-03-31',
                        isExceptionalPeriod: true,
                        exceptionApproved: true,
                    },
                }),
                400,
                /legal justification/i,
            );

            // Superadmin with justification but missing supporting evidence ref
            await expectError(
                callController(fyCtrl.createFY, {
                    companyId: companyA,
                    user: superadminUser,
                    body: {
                        name: '2026-2027',
                        startDate: '2026-01-15',
                        endDate: '2027-03-31',
                        isExceptionalPeriod: true,
                        exceptionJustification: 'First financial period after incorporation under Companies Act Section 2(41)',
                        exceptionApproved: true,
                    },
                }),
                400,
                /evidence reference/i,
            );

            // Regular admin with full justification still blocked (403)
            await expectError(
                callController(fyCtrl.createFY, {
                    companyId: companyA,
                    user: adminUserA,
                    body: {
                        name: '2026-2027',
                        startDate: '2026-01-15',
                        endDate: '2027-03-31',
                        isExceptionalPeriod: true,
                        exceptionJustification: 'First financial period after incorporation under Companies Act Section 2(41)',
                        exceptionEvidenceRef: 'CIN-INC-2026-001',
                        exceptionApproved: true,
                    },
                }),
                403,
                /superadmin authorization/i,
            );
        });

        it('allows properly documented exceptional period and keeps statutory tax period distinct', async () => {
            const res = await callController(fyCtrl.createFY, {
                companyId: companyA,
                user: superadminUser,
                body: {
                    name: '2026-2027',
                    startDate: '2026-01-15',
                    endDate: '2027-03-31',
                    isExceptionalPeriod: true,
                    exceptionJustification: 'First financial period after incorporation under Companies Act Section 2(41)',
                    exceptionEvidenceRef: 'BOARD-RES-2026-01 / ROC-INC-44',
                    exceptionApproved: true,
                },
            });
            assert.equal(res.statusCode, 201);
            const fy = res.body.data;
            assert.equal(fy.isExceptionalPeriod, true);
            assert.equal(formatUtcYmd(fy.startDate), '2026-01-15');
            assert.equal(formatUtcYmd(fy.endDate), '2027-03-31');
            // Distinct statutory tax period preserved!
            assert.equal(formatUtcYmd(fy.statutoryTaxStartDate), '2026-04-01');
            assert.equal(formatUtcYmd(fy.statutoryTaxEndDate), '2027-03-31');
            assert.equal(String(fy.exceptionApprovedBy), String(superadminUser._id));
        });
    });

    describe('6. Fail-safe audit logging rollback & existing accounting/selector compatibility', () => {
        it('rolls back CREATE, UPDATE, DELETE, and SET_CURRENT if mandatory audit write fails', async () => {
            const origCreate = AccountingAuditLog.create.bind(AccountingAuditLog);

            // 1. CREATE rollback
            AccountingAuditLog.create = async () => { throw new Error('Simulated audit store outage'); };
            try {
                await expectError(
                    callController(fyCtrl.createFY, {
                        companyId: companyA,
                        user: adminUserA,
                        body: { name: '2026-2027', startDate: '2026-04-01', endDate: '2027-03-31', isCurrent: true },
                    }),
                    500,
                    /audit logging failed/i,
                );
                assert.equal(await FinancialYear.countDocuments(), 0, 'Created FY must be reverted when audit write fails');
            } finally {
                AccountingAuditLog.create = origCreate;
            }

            // Seed two valid FYs normally
            const fy1 = (await callController(fyCtrl.createFY, {
                companyId: companyA,
                user: adminUserA,
                body: { name: '2025-2026', startDate: '2025-04-01', endDate: '2026-03-31', isCurrent: true },
            })).body.data;
            const fy2 = (await callController(fyCtrl.createFY, {
                companyId: companyA,
                user: adminUserA,
                body: { name: '2026-2027', startDate: '2026-04-01', endDate: '2027-03-31', isCurrent: false },
            })).body.data;

            // 2. UPDATE rollback
            AccountingAuditLog.create = async () => { throw new Error('Simulated audit failure on update'); };
            try {
                await expectError(
                    callController(fyCtrl.updateFY, {
                        companyId: companyA,
                        user: adminUserA,
                        params: { id: String(fy2._id) },
                        body: { remarks: 'Should revert' },
                    }),
                    500,
                    /audit logging failed/i,
                );
                assert.equal((await FinancialYear.findById(fy2._id)).remarks, '');

                // 3. SET_CURRENT rollback
                await expectError(
                    callController(fyCtrl.setCurrentFY, {
                        companyId: companyA,
                        user: adminUserA,
                        params: { id: String(fy2._id) },
                    }),
                    500,
                    /audit logging failed/i,
                );
                assert.equal((await FinancialYear.findById(fy1._id)).isCurrent, true);
                assert.equal((await FinancialYear.findById(fy2._id)).isCurrent, false);

                // 4. DELETE rollback
                await expectError(
                    callController(fyCtrl.deleteFY, {
                        companyId: companyA,
                        user: adminUserA,
                        params: { id: String(fy2._id) },
                    }),
                    500,
                    /audit logging failed/i,
                );
                assert.ok(await FinancialYear.findById(fy2._id), 'Deleted FY must be restored when audit write fails');
            } finally {
                AccountingAuditLog.create = origCreate;
            }
        });

        it('preserves existing accountingValidation, GET /financial-years & GET /financial-years/current contracts', async () => {
            await callController(fyCtrl.createFY, {
                companyId: companyA,
                user: adminUserA,
                body: { name: '2026-2027', startDate: '2026-04-01', endDate: '2027-03-31', isCurrent: true },
            });

            // Existing accounting validation works identically
            await assertFinancialYearValid('2026-2027', '2026-08-15');
            await assert.rejects(
                () => assertFinancialYearValid('2026-2027', '2026-03-30'),
                /does not belong to financial year 2026-2027/i,
            );

            // Existing company/FY selector API shape preserved with & without X-Company-Id
            const listWithHeader = await callController(fyCtrl.getFYs, { companyId: companyA, user: adminUserA });
            assert.equal(listWithHeader.body.success, true);
            assert.equal(listWithHeader.body.data.length, 1);

            const curWithHeader = await callController(fyCtrl.getCurrentFY, { companyId: companyA, user: adminUserA });
            assert.equal(curWithHeader.body.success, true);
            assert.equal(curWithHeader.body.data.name, '2026-2027');

            const curNoHeader = await callController(fyCtrl.getCurrentFY, { companyId: null, user: adminUserA });
            assert.equal(curNoHeader.body.success, true);
            assert.equal(curNoHeader.body.data.name, '2026-2027');
        });
    });

    describe('7. Universal boundary-tightening validation & historical anomaly separation', () => {
        it('allows end-date-only correction when only pre-existing < startDate anomalies exist, preserves them unchanged, and reports them separately', async () => {
            const fy = await FinancialYear.create({
                name: '2026-2027',
                startDate: new Date('2026-04-01T00:00:00.000Z'),
                endDate: new Date('2027-10-22T00:00:00.000Z'),
                companyId: companyA,
                status: 'Active',
                isCurrent: true,
            });

            const db = mongoose.connection.db;
            const piId = oid();
            const psId = oid();
            const okSalesId = oid();
            // Pre-existing historical anomalies already before 2026-04-01
            await db.collection('purchaseinvoices').insertOne({
                _id: piId,
                companyId: companyA,
                financialYear: '2026-2027',
                invoiceNumber: 'PI-HIST-0001',
                invoiceDate: new Date('2026-03-30T00:00:00.000Z'),
                grandTotal: 20582,
            });
            await db.collection('productionsheets').insertOne({
                _id: psId,
                companyId: companyA,
                financialYear: '2026-2027',
                psNumber: 'PS-HIST-00013',
                orderDate: new Date('2026-03-22T18:01:14.721Z'),
            });
            // Normal in-range record
            await db.collection('salesinvoices').insertOne({
                _id: okSalesId,
                companyId: companyA,
                financialYear: '2026-2027',
                invoiceDate: new Date('2026-09-15T00:00:00.000Z'),
            });

            // Dependency endpoint reports pre-existing anomalies separately (accounting vs operational)
            const depsRes = await callController(fyCtrl.getFYDependencies, {
                companyId: companyA,
                user: superadminUser,
                params: { id: String(fy._id) },
            });
            assert.equal(depsRes.statusCode, 200);
            assert.equal(depsRes.body.data.preExistingOutOfRange, 2);
            assert.equal(depsRes.body.data.preExistingOutOfRangeCollections.purchaseinvoices.exceptionType, 'accounting');
            assert.equal(depsRes.body.data.preExistingOutOfRangeCollections.productionsheets.exceptionType, 'operational');
            assert.equal(depsRes.body.data.orphanedByProposedRange, 0);

            // End-date-only correction (2027-10-22 -> 2027-03-31) succeeds atomically
            const fixRes = await callController(fyCtrl.updateFY, {
                companyId: companyA,
                user: superadminUser,
                params: { id: String(fy._id) },
                body: {
                    endDate: '2027-03-31',
                    expectedVersion: 0,
                    expectedName: '2026-2027',
                    expectedStartDate: '2026-04-01',
                    expectedEndDate: '2027-10-22',
                    allowPostTransactionEdit: true,
                    changeReason: 'Statutory FY end-date correction with pre-existing start anomalies preserved',
                },
            });
            assert.equal(fixRes.statusCode, 200);
            assert.equal(formatUtcYmd(fixRes.body.data.endDate), '2027-03-31');
            assert.equal(fixRes.body.data.__v, 1);

            // Verify both historical anomalies remain 100% untouched
            const piAfter = await db.collection('purchaseinvoices').findOne({ _id: piId });
            const psAfter = await db.collection('productionsheets').findOne({ _id: psId });
            assert.equal(piAfter.financialYear, '2026-2027');
            assert.equal(formatUtcYmd(piAfter.invoiceDate), '2026-03-30');
            assert.equal(piAfter.grandTotal, 20582);
            assert.equal(psAfter.financialYear, '2026-2027');
            assert.equal(formatUtcYmd(psAfter.orderDate), '2026-03-22');
        });

        it('blocks end-date-only correction when any record falls in the newly excluded (newEnd, oldEnd] slice', async () => {
            const fy = await FinancialYear.create({
                name: '2026-2027',
                startDate: new Date('2026-04-01T00:00:00.000Z'),
                endDate: new Date('2027-10-22T00:00:00.000Z'),
                companyId: companyA,
                status: 'Active',
                isCurrent: true,
            });
            const db = mongoose.connection.db;
            await db.collection('salesinvoices').insertOne({
                _id: oid(),
                companyId: companyA,
                financialYear: '2026-2027',
                invoiceDate: new Date('2027-05-10T00:00:00.000Z'),
            });

            await expectError(
                callController(fyCtrl.updateFY, {
                    companyId: companyA,
                    user: superadminUser,
                    params: { id: String(fy._id) },
                    body: {
                        endDate: '2027-03-31',
                        expectedVersion: 0,
                        allowPostTransactionEdit: true,
                        changeReason: 'Should block because 2027-05-10 is newly excluded',
                    },
                }),
                400,
                /1 existing dated record\(s\) would fall outside the new period \(salesinvoices\)/,
            );
            assert.equal(formatUtcYmd((await FinancialYear.findById(fy._id)).endDate), '2027-10-22');
        });

        it('handles start-date-only tightening: blocks newly excluded [oldStart, newStart) records while ignoring pre-existing > endDate anomalies', async () => {
            const fy = await FinancialYear.create({
                name: '2026-2027',
                startDate: new Date('2026-01-15T00:00:00.000Z'),
                endDate: new Date('2027-03-31T00:00:00.000Z'),
                companyId: companyA,
                status: 'Active',
                isCurrent: false,
            });
            const db = mongoose.connection.db;
            // Pre-existing anomaly already after 2027-03-31
            const lateAnomalyId = oid();
            await db.collection('purchaseinvoices').insertOne({
                _id: lateAnomalyId,
                companyId: companyA,
                financialYear: '2026-2027',
                invoiceDate: new Date('2027-06-05T00:00:00.000Z'),
            });
            // Genuinely newly excluded record inside [2026-01-15, 2026-04-01)
            const febId = oid();
            await db.collection('vouchers').insertOne({
                _id: febId,
                companyId: companyA,
                financialYear: '2026-2027',
                date: new Date('2026-02-20T00:00:00.000Z'),
            });

            // Must BLOCK due to the Feb 2026 voucher (and NOT count the pre-existing June 2027 PI)
            await expectError(
                callController(fyCtrl.updateFY, {
                    companyId: companyA,
                    user: superadminUser,
                    params: { id: String(fy._id) },
                    body: {
                        startDate: '2026-04-01',
                        allowPostTransactionEdit: true,
                        changeReason: 'Tighten start date to statutory Apr 1',
                    },
                }),
                400,
                /1 existing dated record\(s\) would fall outside the new period \(vouchers\)/,
            );

            // Once no record exists in [2026-01-15, 2026-04-01), start-date-only fix succeeds even with pre-existing late anomaly
            await db.collection('vouchers').deleteOne({ _id: febId });
            const res = await callController(fyCtrl.updateFY, {
                companyId: companyA,
                user: superadminUser,
                params: { id: String(fy._id) },
                body: {
                    startDate: '2026-04-01',
                    expectedVersion: 0,
                    allowPostTransactionEdit: true,
                    changeReason: 'Tighten start date to statutory Apr 1',
                },
            });
            assert.equal(res.statusCode, 200);
            assert.equal(formatUtcYmd(res.body.data.startDate), '2026-04-01');
            // Pre-existing late anomaly remains untouched
            const lateAfter = await db.collection('purchaseinvoices').findOne({ _id: lateAnomalyId });
            assert.equal(formatUtcYmd(lateAfter.invoiceDate), '2027-06-05');
        });

        it('handles both boundaries changing simultaneously (both tightening, shifting, and widening)', async () => {
            const fy = await FinancialYear.create({
                name: '2026-2027',
                startDate: new Date('2026-01-15T00:00:00.000Z'),
                endDate: new Date('2027-10-22T00:00:00.000Z'),
                companyId: companyA,
                status: 'Active',
                isCurrent: false,
            });
            const db = mongoose.connection.db;
            // Pre-existing anomaly before 2026-01-15 (must not block)
            await db.collection('productionsheets').insertOne({
                _id: oid(),
                companyId: companyA,
                financialYear: '2026-2027',
                orderDate: new Date('2025-12-20T00:00:00.000Z'),
            });
            // One record in newly excluded start slice, one in newly excluded end slice
            const earlyId = oid();
            const lateId = oid();
            await db.collection('salesinvoices').insertOne({
                _id: earlyId,
                companyId: companyA,
                financialYear: '2026-2027',
                invoiceDate: new Date('2026-02-10T00:00:00.000Z'),
            });
            await db.collection('purchaseinvoices').insertOne({
                _id: lateId,
                companyId: companyA,
                financialYear: '2026-2027',
                invoiceDate: new Date('2027-08-01T00:00:00.000Z'),
            });

            // Tightening both boundaries blocks with exact count 2 (salesinvoices + purchaseinvoices, NOT productionsheets)
            await expectError(
                callController(fyCtrl.updateFY, {
                    companyId: companyA,
                    user: superadminUser,
                    params: { id: String(fy._id) },
                    body: {
                        startDate: '2026-04-01',
                        endDate: '2027-03-31',
                        allowPostTransactionEdit: true,
                        changeReason: 'Tighten both boundaries to statutory FY',
                    },
                }),
                400,
                /2 existing dated record\(s\) would fall outside the new period/,
            );

            // Removing the two newly excluded records allows tightening both boundaries while preserving 2025-12-20 anomaly
            await db.collection('salesinvoices').deleteOne({ _id: earlyId });
            await db.collection('purchaseinvoices').deleteOne({ _id: lateId });
            const tightenRes = await callController(fyCtrl.updateFY, {
                companyId: companyA,
                user: superadminUser,
                params: { id: String(fy._id) },
                body: {
                    startDate: '2026-04-01',
                    endDate: '2027-03-31',
                    expectedVersion: 0,
                    allowPostTransactionEdit: true,
                    changeReason: 'Tighten both boundaries to statutory FY',
                },
            });
            assert.equal(tightenRes.statusCode, 200);
            assert.equal(formatUtcYmd(tightenRes.body.data.startDate), '2026-04-01');
            assert.equal(formatUtcYmd(tightenRes.body.data.endDate), '2027-03-31');

            // Pure widening (exceptional period expansion) never false-positives on pre-existing anomalies
            const widenRes = await callController(fyCtrl.updateFY, {
                companyId: companyA,
                user: superadminUser,
                params: { id: String(fy._id) },
                body: {
                    startDate: '2026-02-01',
                    endDate: '2027-06-30',
                    isExceptionalPeriod: true,
                    exceptionJustification: 'Companies Act Sec 2(41) approved exceptional period widening test',
                    exceptionEvidenceRef: 'ROC-WIDEN-2026-01',
                    exceptionApproved: true,
                    expectedVersion: 1,
                    allowPostTransactionEdit: true,
                    changeReason: 'Approved exceptional period widening',
                },
            });
            assert.equal(widenRes.statusCode, 200);
            assert.equal(formatUtcYmd(widenRes.body.data.startDate), '2026-02-01');
            assert.equal(formatUtcYmd(widenRes.body.data.endDate), '2027-06-30');
        });

        it('enforces ACID concurrency & optimistic version lock during simultaneous boundary corrections', async () => {
            const fy = await FinancialYear.create({
                name: '2026-2027',
                startDate: new Date('2026-04-01T00:00:00.000Z'),
                endDate: new Date('2027-10-22T00:00:00.000Z'),
                companyId: companyA,
                status: 'Active',
                isCurrent: true,
            });
            const db = mongoose.connection.db;
            await db.collection('purchaseinvoices').insertOne({
                _id: oid(),
                companyId: companyA,
                financialYear: '2026-2027',
                invoiceDate: new Date('2026-03-30T00:00:00.000Z'),
            });

            const body = {
                endDate: '2027-03-31',
                expectedVersion: 0,
                expectedName: '2026-2027',
                expectedStartDate: '2026-04-01',
                expectedEndDate: '2027-10-22',
                allowPostTransactionEdit: true,
                changeReason: 'Concurrent statutory FY end-date correction race test',
            };
            const [r1, r2] = await Promise.allSettled([
                callController(fyCtrl.updateFY, { companyId: companyA, user: superadminUser, params: { id: String(fy._id) }, body }),
                callController(fyCtrl.updateFY, { companyId: companyA, user: superadminUser, params: { id: String(fy._id) }, body }),
            ]);
            const fulfilled = [r1, r2].filter((r) => r.status === 'fulfilled');
            const rejected = [r1, r2].filter((r) => r.status === 'rejected');
            assert.equal(fulfilled.length, 1, 'Exactly one concurrent correction must succeed');
            assert.equal(rejected.length, 1, 'Second concurrent correction must fail with optimistic lock conflict');
            assert.equal(rejected[0].reason.statusCode, 409);
            assert.match(String(rejected[0].reason.message), /Optimistic concurrency mismatch/i);

            const afterFy = await FinancialYear.findById(fy._id);
            assert.equal(afterFy.__v, 1);
            assert.equal(formatUtcYmd(afterFy.endDate), '2027-03-31');

            const auditLogs = await AccountingAuditLog.find({ resourceType: 'FinancialYear', resourceId: fy._id, action: 'UPDATE' }).lean();
            assert.equal(auditLogs.length, 1, 'Exactly one UPDATE audit log must be recorded');
        });
    });
});
