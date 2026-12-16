/**
 * Receipt/voucher numbering vs legacy global UNIQUE index vouchers.voucherNo_1.
 *
 * Production incident: RECEIPT VOUCHER series next number "26-27/RV/0042" was already held by the
 * JOURNAL (nature=Receipt) series (same generated "RV" prefix). Series-scoped checks passed, the insert
 * hit the legacy unique voucherNo_1 index -> "Duplicate entry ... voucherNo".
 *
 * Runs ONLY against a throw-away database on LOCAL Mongo (127.0.0.1), dropped at the end.
 * Run: node --test backend/test/voucherNumberingLegacyUnique.test.js
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import { Voucher } from '../src/models/voucher.model.js';
import { VoucherType } from '../src/models/voucherType.model.js';
import { SalesInvoice } from '../src/models/salesInvoice.model.js';
import {
    getNextVoucherNo,
    hasGlobalVoucherNoUniqueIndex,
    resetVoucherNoIndexCache,
} from '../src/utils/voucherUtils.js';
import { applyBillPaymentDelta } from '../src/services/accounting/billWiseSettlement.service.js';

const TEST_DB = `jsk-test-voucherno-${Date.now()}`;
const TEST_URI = `mongodb://127.0.0.1:27017/${TEST_DB}`;
const FY_DATE = new Date('2026-07-16T00:00:00.000Z'); // FY 2026-2027 -> "26-27"
const FY_PREV_DATE = new Date('2026-01-10T00:00:00.000Z'); // FY 2025-2026 -> "25-26"
const FY = '2026-2027';

const oid = () => new mongoose.Types.ObjectId();
const companyA = oid();
const companyB = oid();

let rvType; // RECEIPT VOUCHER (nature Receipt, empty prefix -> RV)
let jnType; // JOURNAL (nature Receipt, empty prefix -> RV)  <- shares prefix with rvType
let rvTypeB; // company B RECEIPT VOUCHER

const insertVoucherDoc = (doc, session) =>
    Voucher.collection.insertOne(
        { status: 'Confirmed', financialYear: FY, createdAt: new Date(), updatedAt: new Date(), ...doc },
        { session: session || undefined },
    );

const setLegacyGlobalUniqueIndex = async (enabled) => {
    const col = Voucher.collection;
    await col.deleteMany({}); // throw-away DB: clear first so the unique index can always be (re)built
    try { await col.dropIndex('voucherNo_1'); } catch { /* none */ }
    await col.createIndex({ voucherNo: 1 }, { name: 'voucherNo_1', unique: !!enabled });
    resetVoucherNoIndexCache();
};

const resetData = async ({ rvNext = 42, jnNext = 96 } = {}) => {
    await Voucher.collection.deleteMany({});
    await VoucherType.collection.deleteMany({});
    const mk = (name, companyId, nextNumber) => ({
        _id: oid(), name, nature: 'Receipt', prefix: '', nextNumber, companyId, createdAt: new Date(), updatedAt: new Date(),
    });
    rvType = mk('RECEIPT VOUCHER', companyA, rvNext);
    jnType = mk('JOURNAL', companyA, jnNext);
    rvTypeB = mk('RECEIPT VOUCHER', companyB, 1);
    await VoucherType.collection.insertMany([rvType, jnType, rvTypeB]);
};

const pad = (n) => String(n).padStart(4, '0');
const seed = async (type, from, to, extra = {}) => {
    for (let n = from; n <= to; n += 1) {
        await insertVoucherDoc({ voucherNo: `26-27/RV/${pad(n)}`, voucherType: type._id, nature: 'Receipt', companyId: companyA, ...extra });
    }
};

const withTxn = async (fn, maxTries = 60) => {
    let lastErr;
    for (let i = 0; i < maxTries; i += 1) {
        const session = await mongoose.startSession();
        session.startTransaction();
        try {
            const out = await fn(session);
            await session.commitTransaction();
            return out;
        } catch (e) {
            lastErr = e;
            try { await session.abortTransaction(); } catch { /* ignore */ }
            const transient = e.code === 112 || e.codeName === 'WriteConflict'
                || (typeof e.hasErrorLabel === 'function' && e.hasErrorLabel('TransientTransactionError'));
            if (!(e.code === 11000 || transient)) throw e;
            await new Promise((r) => setTimeout(r, 5 + Math.floor(Math.random() * 25))); // jittered back-off
        } finally {
            session.endSession();
        }
    }
    throw lastErr;
};

const allocateAndSave = (type, date, companyId) =>
    withTxn(async (session) => {
        const voucherNo = await getNextVoucherNo(type._id, date, session);
        await insertVoucherDoc({ voucherNo, voucherType: type._id, nature: 'Receipt', companyId }, session);
        return voucherNo;
    });

describe('Voucher numbering with legacy global unique voucherNo index', () => {
    before(async () => {
        assert.ok(TEST_URI.startsWith('mongodb://127.0.0.1:27017/jsk-test-'), 'tests must only target a throw-away local DB');
        await mongoose.connect(TEST_URI, { serverSelectionTimeoutMS: 10000 });
        await Voucher.createCollection().catch(() => {});
        await VoucherType.createCollection().catch(() => {});
        await Voucher.syncIndexes(); // compound unique {financialYear, voucherType, voucherNo}
    });

    after(async () => {
        assert.ok(mongoose.connection.name.startsWith('jsk-test-voucherno-'));
        await mongoose.connection.dropDatabase();
        await mongoose.disconnect();
    });

    it('1. prod-like: RECEIPT counter 42 while JOURNAL holds 0042..0095 -> skips to 0096, existing vouchers untouched', async () => {
        await setLegacyGlobalUniqueIndex(true);
        assert.equal(await hasGlobalVoucherNoUniqueIndex(), true);
        await resetData({ rvNext: 42, jnNext: 96 });
        await seed(rvType, 1, 41);
        await seed(jnType, 42, 95);
        const before = (await Voucher.collection.find({}).project({ voucherNo: 1, voucherType: 1 }).toArray())
            .map((v) => `${v.voucherNo}|${v.voucherType}`).sort();

        // The OLD behaviour: series-scoped check passes but insert violates the legacy unique index
        await assert.rejects(
            insertVoucherDoc({ voucherNo: '26-27/RV/0042', voucherType: rvType._id, nature: 'Receipt', companyId: companyA }),
            (e) => e.code === 11000 && Object.keys(e.keyValue || {})[0] === 'voucherNo',
            'legacy index reproduces: Duplicate entry ... "voucherNo"',
        );

        const no = await allocateAndSave(rvType, FY_DATE, companyA);
        assert.equal(no, '26-27/RV/0096');

        const afterDocs = (await Voucher.collection.find({}).project({ voucherNo: 1, voucherType: 1 }).toArray())
            .map((v) => `${v.voucherNo}|${v.voucherType}`).sort();
        assert.equal(afterDocs.length, before.length + 1, 'exactly one voucher added');
        for (const row of before) assert.ok(afterDocs.includes(row), `existing voucher unchanged: ${row}`);
        assert.equal(new Set(afterDocs.map((r) => r.split('|')[0])).size, afterDocs.length, 'no duplicate voucherNo');

        const t = await VoucherType.collection.findOne({ _id: rvType._id });
        assert.equal(t.nextNumber, 97, 'counter advanced past issued number');
    });

    it('2. small clash (two taken numbers) resolves to the next free number; cancelled vouchers still block', async () => {
        await setLegacyGlobalUniqueIndex(true);
        await resetData({ rvNext: 42, jnNext: 96 });
        await seed(rvType, 1, 41);
        await seed(jnType, 42, 42);
        await seed(jnType, 43, 43, { status: 'Cancelled' });
        const no = await allocateAndSave(rvType, FY_DATE, companyA);
        assert.equal(no, '26-27/RV/0044');
    });

    it('3. no clash -> normal sequential number (no unnecessary skipping)', async () => {
        await setLegacyGlobalUniqueIndex(true);
        await resetData({ rvNext: 42, jnNext: 96 });
        await seed(rvType, 1, 41);
        const a = await allocateAndSave(rvType, FY_DATE, companyA);
        const b = await allocateAndSave(rvType, FY_DATE, companyA);
        assert.deepEqual([a, b], ['26-27/RV/0042', '26-27/RV/0043']);
    });

    it('4. without the legacy index the existing series rules are unchanged (other series may hold same number)', async () => {
        await setLegacyGlobalUniqueIndex(false);
        assert.equal(await hasGlobalVoucherNoUniqueIndex(), false);
        await resetData({ rvNext: 42, jnNext: 96 });
        await seed(jnType, 42, 42);
        const no = await allocateAndSave(rvType, FY_DATE, companyA);
        assert.equal(no, '26-27/RV/0042', 'compound unique index (FY+series) allows same number in another series');
        // still protected inside its own series
        await seed(rvType, 43, 43);
        const next = await allocateAndSave(rvType, FY_DATE, companyA);
        assert.equal(next, '26-27/RV/0044');
    });

    it('5. FY isolation: a number held in FY 26-27 does not affect FY 25-26 numbering', async () => {
        await setLegacyGlobalUniqueIndex(true);
        await resetData({ rvNext: 5, jnNext: 96 });
        await seed(jnType, 5, 5); // 26-27/RV/0005 held
        const prev = await getNextVoucherNo(rvType._id, FY_PREV_DATE, null);
        assert.equal(prev, '25-26/RV/0005', 'prior-FY prefix is independent');
    });

    it('6. company/series isolation without the legacy index: company B can use its own series', async () => {
        await setLegacyGlobalUniqueIndex(false);
        await resetData({ rvNext: 1, jnNext: 96 });
        await seed(rvType, 1, 3); // company A has 0001..0003
        const bNo = await allocateAndSave(rvTypeB, FY_DATE, companyB);
        assert.equal(bNo, '26-27/RV/0001');
        const aNo = await allocateAndSave(rvType, FY_DATE, companyA);
        assert.equal(aNo, '26-27/RV/0004');
    });

    it('7. concurrency: 16 simultaneous saves over two series sharing one prefix never share a number', async () => {
        await setLegacyGlobalUniqueIndex(true);
        await resetData({ rvNext: 42, jnNext: 42 }); // both series start at the same number
        const jobs = [];
        for (let i = 0; i < 8; i += 1) {
            jobs.push(allocateAndSave(rvType, FY_DATE, companyA));
            jobs.push(allocateAndSave(jnType, FY_DATE, companyA));
        }
        const numbers = await Promise.all(jobs);
        assert.equal(numbers.length, 16);
        assert.equal(new Set(numbers).size, 16, `all unique: ${numbers.sort().join(',')}`);
        const count = await Voucher.collection.countDocuments({});
        assert.equal(count, 16, 'no duplicate / orphan voucher rows');
    });

    it('8. failed save leaves no voucher behind and does not burn the number (transaction rollback)', async () => {
        await setLegacyGlobalUniqueIndex(true);
        await resetData({ rvNext: 42, jnNext: 96 });
        await assert.rejects(
            withTxn(async (session) => {
                await getNextVoucherNo(rvType._id, FY_DATE, session);
                throw new Error('simulated downstream failure');
            }),
            /simulated downstream failure/,
        );
        assert.equal(await Voucher.collection.countDocuments({}), 0);
        const t = await VoucherType.collection.findOne({ _id: rvType._id });
        assert.equal(t.nextNumber, 42, 'counter rolled back with the aborted transaction');
    });

    it('9. settlement: invoice 26-27/061 (7670, paid 6962) + receipt 708 -> balance 0 and status Paid', async () => {
        const invoiceId = oid();
        await SalesInvoice.collection.insertOne({
            _id: invoiceId, companyId: companyA, invoiceNumber: '26-27/061', customerName: 'Test Customer', customerId: oid(),
            grandTotal: 7670, roundedTotal: 7670,
            paidAmount: 6962, paymentStatus: 'Partially Paid', status: 'Confirmed', financialYear: FY,
            invoiceDate: FY_DATE, payments: [], isDeleted: false, createdAt: new Date(), updatedAt: new Date(),
        });
        const adj = { refId: invoiceId, refModel: 'SalesInvoice', adjustmentType: 'Against Bill', amount: 708, refNumber: '26-27/061' };

        await withTxn(async (session) => {
            await applyBillPaymentDelta(adj, 'Receipt', '26-27/RV/0096', FY_DATE, session, false);
        });
        let inv = await SalesInvoice.collection.findOne({ _id: invoiceId });
        assert.equal(inv.paidAmount, 7670);
        assert.equal(inv.paymentStatus, 'Paid');
        assert.equal(Math.round((inv.grandTotal - inv.paidAmount) * 100) / 100, 0, 'outstanding is 0');

        // reversing returns to Partially Paid (status always derived from receipts, never manual)
        await withTxn(async (session) => {
            await applyBillPaymentDelta(adj, 'Receipt', '26-27/RV/0096', FY_DATE, session, true);
        });
        inv = await SalesInvoice.collection.findOne({ _id: invoiceId });
        assert.equal(inv.paidAmount, 6962);
        assert.equal(inv.paymentStatus, 'Partially Paid');
    });
});
