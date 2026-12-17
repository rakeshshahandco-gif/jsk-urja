/**
 * Sales Invoice "Receive / Settle" workflow — front door into the EXISTING Receipt Voucher engine.
 *
 * Runs ONLY on a throw-away database on LOCAL Mongo (127.0.0.1), dropped at the end.
 * Exercises the real createVoucher engine (numbering, ledger posting, bill-wise settlement, audit).
 * Run: node --test backend/test/salesInvoiceSettlement.test.js
 */
import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import { tenantSchemaPlugin } from '../src/plugins/tenantSchema.plugin.js';

mongoose.plugin(tenantSchemaPlugin); // same global plugin the app registers, BEFORE any model loads

const { companyScopeAls } = await import('../src/utils/companyScopeContext.js');
const svc = await import('../src/services/salesInvoiceSettlement.service.js');
const { SalesInvoice } = await import('../src/models/salesInvoice.model.js');
const { Voucher } = await import('../src/models/voucher.model.js');
const { LedgerEntry } = await import('../src/models/ledgerEntry.model.js');
const { AccountLedger } = await import('../src/models/accountLedger.model.js');
const { BillWiseAdjustment } = await import('../src/models/billWiseAdjustment.model.js');
const { AccountingAuditLog } = await import('../src/models/accountingAuditLog.model.js');
const { FinancialYear } = await import('../src/models/financialYear.model.js');
const { AccountGroup } = await import('../src/models/accountGroup.model.js');
const { VoucherType } = await import('../src/models/voucherType.model.js');
const { CashBankAccount } = await import('../src/models/cashBankAccount.model.js');

const TEST_DB = `jsk-test-settle-${Date.now()}`;
const TEST_URI = `mongodb://127.0.0.1:27017/${TEST_DB}`;
const oid = () => new mongoose.Types.ObjectId();
const companyA = oid();
const companyB = oid();
const inCompany = (companyId, fn) => companyScopeAls.run({ companyId }, fn);
const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const RECEIPT_DATE = '2026-07-16T10:00:00.000Z';

const customersCol = () => mongoose.connection.collection('customers');

const admin = { id: String(oid()), _id: oid(), name: 'Owner Admin', roleName: 'admin', role: { name: 'admin' } };
const staffReceiptOnly = {
    id: String(oid()), _id: oid(), name: 'Staff Rita', roleName: 'staff',
    role: { name: 'staff', permissions: { voucher_entry: { receipt_entry: { add: true } } } },
};
const staffNoPerm = { id: String(oid()), _id: oid(), name: 'Staff None', roleName: 'staff', role: { name: 'staff', permissions: {} } };
const staffWithDiscount = {
    id: String(oid()), _id: oid(), name: 'Staff Disc', roleName: 'staff',
    role: { name: 'staff', permissions: { sales: { sales_invoices: { receive_payment: true, settle_discount: true } } } },
};

let fx; // fixtures

const seedBase = async () => {
    for (const M of Object.values(mongoose.models)) { await M.createCollection().catch(() => {}); }
    for (const M of Object.values(mongoose.models)) { await M.init().catch(() => {}); } // finish index builds before transactions
    await mongoose.connection.collection('users').insertOne({ _id: new mongoose.Types.ObjectId(admin.id), name: 'Owner Admin', createdAt: new Date() });
    await FinancialYear.collection.insertOne({
        _id: oid(), name: '2026-2027', startDate: new Date('2026-04-01'), endDate: new Date('2027-03-31'),
        status: 'Active', isCurrent: true, createdAt: new Date(), updatedAt: new Date(),
    });
    await AccountGroup.collection.insertMany([
        { _id: oid(), name: 'Indirect Expenses', nature: 'Expenses', companyId: companyA, createdAt: new Date(), updatedAt: new Date() },
        { _id: oid(), name: 'Sundry Debtors', nature: 'Assets', companyId: companyA, createdAt: new Date(), updatedAt: new Date() },
    ]);
};

const mkLedger = (over = {}) => ({
    _id: oid(), name: 'L', type: 'General', groupName: 'X', underGroup: oid(), status: 'Active',
    companyId: companyA, openingBalance: 0, currentBalance: 0, drCr: 'Dr', createdAt: new Date(), updatedAt: new Date(), ...over,
});

/** Fresh isolated world for each test (company A), returns ids. */
const resetWorld = async () => {
    for (const M of [SalesInvoice, Voucher, LedgerEntry, AccountLedger, BillWiseAdjustment, AccountingAuditLog, VoucherType, CashBankAccount]) {
        await M.collection.deleteMany({});
    }
    await customersCol().deleteMany({});
    const custLedger = mkLedger({ name: 'ACME TRADERS', type: 'Customer', isCustomer: true, groupName: 'Sundry Debtors', currentBalance: 10000 });
    const bankLedger = mkLedger({ name: 'HDFC BANK', type: 'Bank', isBank: true, currentBalance: 50000 });
    const cashLedger = mkLedger({ name: 'CASH - JSK', type: 'Cash', isCashLedger: true, currentBalance: 1000 });
    await AccountLedger.collection.insertMany([custLedger, bankLedger, cashLedger]);
    const customer = {
        _id: oid(), customerCode: `C-${oid()}`, company: 'ACME TRADERS', customerName: 'ACME TRADERS', city: 'PUNE',
        gstNumber: '27AAAAA0000A1Z5', isDeleted: false, companyId: companyA, ledgerId: custLedger._id,
        createdAt: new Date(), updatedAt: new Date(),
    };
    await customersCol().insertOne(customer);
    const bankAcc = {
        _id: oid(), accountName: 'HDFC BANK', accountType: 'Bank', status: 'Active', ledgerId: bankLedger._id,
        currentBalance: 50000, companyId: companyA, createdAt: new Date(), updatedAt: new Date(),
    };
    const cashAcc = {
        _id: oid(), accountName: 'CASH - JSK', accountType: 'Cash', status: 'Active', ledgerId: cashLedger._id,
        currentBalance: 1000, companyId: companyA, createdAt: new Date(), updatedAt: new Date(),
    };
    await CashBankAccount.collection.insertMany([bankAcc, cashAcc]);
    const rvType = {
        _id: oid(), name: 'RECEIPT VOUCHER', nature: 'Receipt', prefix: '', nextNumber: 1, active: true,
        companyId: companyA, createdAt: new Date(), updatedAt: new Date(),
    };
    const jnType = {
        _id: oid(), name: 'JOURNAL', nature: 'Receipt', prefix: '', nextNumber: 1, active: true,
        companyId: companyA, createdAt: new Date(), updatedAt: new Date(),
    };
    await VoucherType.collection.insertMany([rvType, jnType]);
    fx = { custLedger, bankLedger, cashLedger, customer, bankAcc, cashAcc, rvType, jnType };
    return fx;
};

let invSeq = 0;
const mkInvoice = async (total = 1000, over = {}) => {
    invSeq += 1;
    const doc = {
        _id: oid(), invoiceNumber: `26-27/${String(invSeq).padStart(3, '0')}`, invoiceDate: new Date('2026-07-10T10:00:00.000Z'),
        customerId: fx.customer._id, customerName: 'ACME TRADERS', companyId: companyA, financialYear: '2026-2027',
        documentType: 'Tax Invoice', status: 'Confirmed', paymentStatus: 'Unpaid', paidAmount: 0, payments: [],
        grandTotal: total, roundedTotal: total, totalTaxableAmount: r2(total / 1.18), totalCgst: r2(total / 1.18 * 0.09),
        totalSgst: r2(total / 1.18 * 0.09), totalIgst: 0, totalTax: r2(total - total / 1.18), isDeleted: false,
        items: [{ itemName: 'LED PANEL', qty: 1, rate: r2(total / 1.18), taxableAmount: r2(total / 1.18), gstRate: 18 }],
        createdAt: new Date(), updatedAt: new Date(), ...over,
    };
    await SalesInvoice.collection.insertOne(doc);
    return doc;
};

const GST_FIELDS = ['grandTotal', 'roundedTotal', 'totalTaxableAmount', 'totalCgst', 'totalSgst', 'totalIgst', 'totalTax', 'items', 'invoiceNumber', 'invoiceDate', 'customerId'];
const pickGst = (inv) => {
    const o = JSON.parse(JSON.stringify(Object.fromEntries(GST_FIELDS.map((k) => [k, inv[k]]))));
    o.items = (o.items || []).map(({ companyId, ...rest }) => rest); // tenant plugin stamps companyId on subdocs at save (pre-existing behaviour)
    return o;
};

let reqSeq = 0;
const newReq = () => `req-${Date.now()}-${++reqSeq}`;
const settle = (inv, body = {}, user = admin, companyId = companyA) => inCompany(companyId, () => svc.postInvoiceSettlement({
    invoiceId: String(inv._id),
    body: {
        requestId: newReq(), date: RECEIPT_DATE, cashBankAccountId: String(fx.bankAcc._id),
        instrumentType: 'Bank Transfer', reference: 'UTR123456', ...body,
    },
    user, companyId, headers: {}, ip: '127.0.0.1',
}));
const summary = (inv, user = admin) => inCompany(companyA, () => svc.buildInvoiceSettlementSummary(String(inv._id), { user }));
const freshInv = (inv) => SalesInvoice.collection.findOne({ _id: inv._id });
const vouchersFor = () => Voucher.collection.find({}).toArray();
const ledgerBal = async (id) => (await AccountLedger.collection.findOne({ _id: id })).currentBalance;
const rejectsWith = async (promise, code, msgRx) => {
    await assert.rejects(promise, (e) => {
        if (code) assert.equal(e.code, code, `expected error code ${code}, got ${e.code}: ${e.message}`);
        if (msgRx) assert.match(e.message, msgRx);
        return true;
    });
};

describe('Sales Invoice Receive / Settle workflow', () => {
    before(async () => {
        assert.ok(TEST_URI.startsWith('mongodb://127.0.0.1:27017/jsk-test-'), 'tests must only target a throw-away local DB');
        await mongoose.connect(TEST_URI, { serverSelectionTimeoutMS: 10000 });
        await seedBase();
        // warm-up: first transactional writes on brand-new collections can hit transient "catalog change"
        // errors on a fresh DB; run one throw-away settlement so the real tests start on a settled catalog.
        await resetWorld();
        await inCompany(companyA, () => svc.setupSettlementLedgers({ user: admin }));
        const warm = await mkInvoice(100);
        for (let i = 0; i < 5; i += 1) {
            try { await settle(warm, { amountReceived: 1 }); break; } catch { await new Promise((r) => setTimeout(r, 300)); }
        }
    });
    after(async () => {
        assert.ok(mongoose.connection.name.startsWith('jsk-test-settle-'));
        await mongoose.connection.dropDatabase();
        await mongoose.disconnect();
    });
    beforeEach(async () => {
        await resetWorld();
        // settlement ledgers: created through the explicit admin setup (the only creation path)
        await inCompany(companyA, () => svc.setupSettlementLedgers({ user: admin }));
    });

    // ---------------------------------------------------------------- core accounting + status
    it('1. Invoice 1,000 + receipt 500 -> Partially Paid, outstanding 500; Dr Bank 500 / Cr Customer 500', async () => {
        const inv = await mkInvoice(1000);
        const r = await settle(inv, { amountReceived: 500 });
        assert.equal(r.paymentStatus, 'Partially Paid');
        assert.equal(r.balanceAfter, 500);
        const db = await freshInv(inv);
        assert.equal(db.paidAmount, 500);
        assert.equal(db.paymentStatus, 'Partially Paid');
        const entries = await LedgerEntry.collection.find({ voucherId: r.voucherId }).toArray();
        const sum = (led, type) => r2(entries.filter((e) => String(e.ledgerId) === String(led) && e.type === type).reduce((s, e) => s + e.amount, 0));
        assert.equal(sum(fx.bankLedger._id, 'Debit'), 500);
        assert.equal(sum(fx.custLedger._id, 'Credit'), 500);
        assert.equal(entries.length, 2);
        assert.equal(await ledgerBal(fx.custLedger._id), 9500);
        assert.equal(await ledgerBal(fx.bankLedger._id), 50500);
    });

    it('2. second receipt 500 -> Paid, outstanding 0, two separate vouchers', async () => {
        const inv = await mkInvoice(1000);
        const a = await settle(inv, { amountReceived: 500 });
        const b = await settle(inv, { amountReceived: 500 });
        assert.notEqual(a.voucherNo, b.voucherNo);
        const db = await freshInv(inv);
        assert.equal(db.paidAmount, 1000);
        assert.equal(db.paymentStatus, 'Paid');
        assert.equal(b.balanceAfter, 0);
        assert.equal((await vouchersFor()).length, 2);
    });

    it('3. Invoice 1,000: receipt 950 + write-off 50 -> Paid; Dr Bank 950, Dr Write-off 50, Cr Customer 1,000', async () => {
        const inv = await mkInvoice(1000);
        const r = await settle(inv, { amountReceived: 950, shortPayment: 50 });
        assert.equal(r.paymentStatus, 'Paid');
        const wo = await AccountLedger.collection.findOne({ systemCode: 'SHORT_PAYMENT_WRITEOFF' });
        assert.ok(wo, 'write-off ledger configured');
        const entries = await LedgerEntry.collection.find({ voucherId: r.voucherId }).toArray();
        const by = (led, type) => r2(entries.filter((e) => String(e.ledgerId) === String(led) && e.type === type).reduce((s, e) => s + e.amount, 0));
        assert.equal(by(fx.bankLedger._id, 'Debit'), 950);
        assert.equal(by(wo._id, 'Debit'), 50);
        assert.equal(by(fx.custLedger._id, 'Credit'), 1000);
        assert.equal(r2(entries.filter((e) => e.type === 'Debit').reduce((s, e) => s + e.amount, 0)), r2(entries.filter((e) => e.type === 'Credit').reduce((s, e) => s + e.amount, 0)), 'balanced');
        assert.equal(await ledgerBal(fx.custLedger._id), 9000, 'customer settled 1,000 in full');
        const db = await freshInv(inv);
        assert.equal(db.paidAmount, 1000);
        assert.equal(db.paymentStatus, 'Paid');
    });

    it('4. Invoice 1,000: receipt 950 + discount 50 -> Paid; Dr Discount Allowed 50', async () => {
        const inv = await mkInvoice(1000);
        const r = await settle(inv, { amountReceived: 950, discountAllowed: 50 });
        assert.equal(r.paymentStatus, 'Paid');
        const disc = await AccountLedger.collection.findOne({ systemCode: 'DISCOUNT_ALLOWED' });
        const entries = await LedgerEntry.collection.find({ voucherId: r.voucherId }).toArray();
        assert.equal(r2(entries.filter((e) => String(e.ledgerId) === String(disc._id) && e.type === 'Debit').reduce((s, e) => s + e.amount, 0)), 50);
        assert.equal(r2(entries.filter((e) => String(e.ledgerId) === String(fx.custLedger._id) && e.type === 'Credit').reduce((s, e) => s + e.amount, 0)), 1000);
        assert.equal((await freshInv(inv)).paymentStatus, 'Paid');
    });

    it('5. partial receipt + later short-payment settlement (450 received + 50 write-off) -> Paid', async () => {
        const inv = await mkInvoice(1000);
        await settle(inv, { amountReceived: 500 });
        const r = await settle(inv, { amountReceived: 450, shortPayment: 50 });
        assert.equal(r.paymentStatus, 'Paid');
        const s = await summary(inv);
        assert.equal(s.figures.outstanding, 0);
        assert.equal(s.figures.alreadyReceived, 950);
        assert.equal(s.figures.previousAdjustments, 50);
        assert.equal(s.figures.breakup.writeoff, 50);
    });

    it('5b. pure write-off with no money received (zero-bank adjustment voucher) settles the remaining short amount', async () => {
        const inv = await mkInvoice(1000);
        await settle(inv, { amountReceived: 950 });
        const bankBefore = await ledgerBal(fx.bankLedger._id);
        const r = await settle(inv, { amountReceived: 0, shortPayment: 50, cashBankAccountId: undefined, instrumentType: undefined });
        assert.equal(r.paymentStatus, 'Paid');
        assert.equal(await ledgerBal(fx.bankLedger._id), bankBefore, 'no bank movement for a pure write-off');
        const v = await Voucher.collection.findOne({ _id: r.voucherId });
        assert.equal(v.nature, 'Receipt');
        assert.equal(v.totalAmount, 0);
    });

    it('6. multiple receipts preserve full history (Date | Voucher | Type | Amount | Mode | Reference | User)', async () => {
        const inv = await mkInvoice(1000);
        await settle(inv, { amountReceived: 200, reference: 'UTR-A' });
        await settle(inv, { amountReceived: 300, reference: 'UTR-B', instrumentType: 'NEFT' });
        await settle(inv, { amountReceived: 400, discountAllowed: 40, shortPayment: 60, reference: 'UTR-C', remarks: 'customer short paid' });
        const s = await summary(inv);
        const types = s.history.map((h) => `${h.type}:${h.amount}`).sort();
        assert.deepEqual(types, [
            'Discount Allowed:40', 'Receipt:200', 'Receipt:300', 'Receipt:400', 'Short Payment / Write-off:60',
        ].sort(), 'every receipt / discount / write-off is its own history row');
        assert.equal(s.history.length, 5);
        const first = s.history[0];
        assert.ok(first.voucherNo.includes('RV'), 'voucher no recorded');
        assert.equal(first.reference, 'UTR-A');
        assert.equal(first.mode, 'Bank Transfer');
        assert.equal(first.user, 'Owner Admin');
        assert.ok(s.history.some((h) => h.reference === 'UTR-B' && h.mode === 'NEFT'));
        assert.equal(s.figures.outstanding, 0);
        assert.equal(s.figures.alreadyReceived, 900);
        assert.equal(s.figures.previousAdjustments, 100);
        // earlier receipts remain after later ones (never overwritten)
        assert.equal((await freshInv(inv)).payments.length >= 3, true);
    });

    // ---------------------------------------------------------------- validations
    it('7. over-settlement blocked (receipt+discount+write-off > outstanding); nothing posted', async () => {
        const inv = await mkInvoice(1000);
        await settle(inv, { amountReceived: 600 });
        const before = (await vouchersFor()).length;
        await rejectsWith(settle(inv, { amountReceived: 300, discountAllowed: 50, shortPayment: 51 }), 'SETTLE_OVER_SETTLEMENT');
        await rejectsWith(settle(inv, { amountReceived: 401 }), 'SETTLE_OVER_SETTLEMENT');
        assert.equal((await vouchersFor()).length, before);
        assert.equal((await freshInv(inv)).paidAmount, 600);
    });

    it('8. negative values blocked (amount, discount, write-off) and a zero request is blocked', async () => {
        const inv = await mkInvoice(1000);
        await rejectsWith(settle(inv, { amountReceived: -1 }), 'SETTLE_NEGATIVE_AMOUNT');
        await rejectsWith(settle(inv, { amountReceived: 100, discountAllowed: -5 }), 'SETTLE_NEGATIVE_AMOUNT');
        await rejectsWith(settle(inv, { amountReceived: 100, shortPayment: -5 }), 'SETTLE_NEGATIVE_AMOUNT');
        await rejectsWith(settle(inv, { amountReceived: 'abc' }), 'SETTLE_INVALID_AMOUNT');
        await rejectsWith(settle(inv, { amountReceived: 0 }), 'SETTLE_NOTHING_TO_POST');
        assert.equal((await vouchersFor()).length, 0);
    });

    it('9. Estimate settlement blocked (by documentType and by Estimate series)', async () => {
        const est = await mkInvoice(1000, { documentType: 'Estimate' });
        await rejectsWith(settle(est, { amountReceived: 100 }), 'SETTLE_ESTIMATE');
        const seriesCol = mongoose.connection.collection('invoiceseries');
        const sid = oid();
        await seriesCol.insertOne({ _id: sid, seriesName: 'ESTIMATE', isEstimate: true, documentType: 'Estimate', companyId: companyA });
        const est2 = await mkInvoice(1000, { seriesId: sid });
        await rejectsWith(settle(est2, { amountReceived: 100 }), 'SETTLE_ESTIMATE');
        const cn = await mkInvoice(1000, { documentType: 'Credit Note' });
        await rejectsWith(settle(cn, { amountReceived: 100 }), 'SETTLE_NOTE_DOCUMENT');
        assert.equal((await vouchersFor()).length, 0);
    });

    it('10. cancelled / deleted / already-paid invoices blocked', async () => {
        const c = await mkInvoice(1000, { status: 'Cancelled', paymentStatus: 'Cancelled' });
        const d = await mkInvoice(1000, { isDeleted: true });
        const p = await mkInvoice(1000, { paymentStatus: 'Paid', paidAmount: 1000 });
        await rejectsWith(settle(c, { amountReceived: 100 }), 'SETTLE_CANCELLED');
        await rejectsWith(settle(d, { amountReceived: 100 }), 'SETTLE_DELETED');
        await rejectsWith(settle(p, { amountReceived: 100 }), 'SETTLE_PAID');
        assert.equal((await vouchersFor()).length, 0);
        const s = await summary(c);
        assert.equal(s.eligibility.canSettle, false);
    });

    it('11. invalid customer ledger blocked (no ledger / inactive ledger) - no voucher, no ledger created', async () => {
        const inv = await mkInvoice(1000);
        const ledgersBefore = await AccountLedger.collection.countDocuments({});
        await customersCol().updateOne({ _id: fx.customer._id }, { $unset: { ledgerId: '' } });
        await AccountLedger.collection.updateOne({ _id: fx.custLedger._id }, { $set: { type: 'General', isCustomer: false } });
        await customersCol().updateOne({ _id: fx.customer._id }, { $set: { company: 'ZZZ UNRELATED', customerName: 'ZZZ UNRELATED', gstNumber: '' } });
        await rejectsWith(settle(inv, { amountReceived: 100 }), 'SETTLE_CUSTOMER_LEDGER_INVALID', /Ledger/i);
        await customersCol().updateOne({ _id: fx.customer._id }, { $set: { ledgerId: fx.custLedger._id } });
        await AccountLedger.collection.updateOne({ _id: fx.custLedger._id }, { $set: { type: 'Customer', isCustomer: true, status: 'Inactive' } });
        await rejectsWith(settle(inv, { amountReceived: 100 }), 'SETTLE_CUSTOMER_LEDGER_INVALID');
        assert.equal((await vouchersFor()).length, 0);
        assert.equal(await AccountLedger.collection.countDocuments({}), ledgersBefore, 'no ledger auto-created');
    });

    it('12. invalid Bank/Cash ledger blocked (missing account, unlinked, inactive account, inactive ledger)', async () => {
        const inv = await mkInvoice(1000);
        await rejectsWith(settle(inv, { amountReceived: 100, cashBankAccountId: undefined }), 'SETTLE_BANK_REQUIRED');
        await rejectsWith(settle(inv, { amountReceived: 100, cashBankAccountId: String(oid()) }), 'SETTLE_BANK_INVALID');
        await CashBankAccount.collection.updateOne({ _id: fx.bankAcc._id }, { $unset: { ledgerId: '' } });
        await rejectsWith(settle(inv, { amountReceived: 100 }), 'SETTLE_BANK_LEDGER_INVALID');
        await CashBankAccount.collection.updateOne({ _id: fx.bankAcc._id }, { $set: { ledgerId: fx.bankLedger._id, status: 'Inactive' } });
        await rejectsWith(settle(inv, { amountReceived: 100 }), 'SETTLE_BANK_INVALID');
        await CashBankAccount.collection.updateOne({ _id: fx.bankAcc._id }, { $set: { status: 'Active' } });
        await AccountLedger.collection.updateOne({ _id: fx.bankLedger._id }, { $set: { status: 'Inactive' } });
        await rejectsWith(settle(inv, { amountReceived: 100 }), 'SETTLE_BANK_LEDGER_INVALID');
        assert.equal((await vouchersFor()).length, 0);
    });

    it('12b. engine instrument rules still apply (Cash mode into a Bank account is rejected by the Receipt engine)', async () => {
        const inv = await mkInvoice(1000);
        await assert.rejects(settle(inv, { amountReceived: 100, instrumentType: 'Cash' }), /Cash instrument cannot be used when depositing into a Bank ledger/);
        assert.equal((await vouchersFor()).length, 0);
        assert.equal((await freshInv(inv)).paidAmount, 0, 'engine transaction rolled back completely');
    });

    it('12c. missing Discount / Write-off ledger -> stop, clear error + configuration path, nothing created', async () => {
        await AccountLedger.collection.deleteMany({ systemCode: { $in: ['DISCOUNT_ALLOWED', 'SHORT_PAYMENT_WRITEOFF'] } });
        const inv = await mkInvoice(1000);
        const countBefore = await AccountLedger.collection.countDocuments({});
        await assert.rejects(settle(inv, { amountReceived: 900, discountAllowed: 100 }), (e) => {
            assert.equal(e.code, 'SETTLE_DISCOUNT_LEDGER_MISSING');
            assert.equal(e.details.configPath, '/accounts/ledger-master');
            assert.equal(e.details.expectedName, 'Discount Allowed');
            return true;
        });
        await assert.rejects(settle(inv, { amountReceived: 900, shortPayment: 100 }), (e) => {
            assert.equal(e.code, 'SETTLE_WRITEOFF_LEDGER_MISSING');
            assert.match(e.details.expectedName, /Short Payment/);
            return true;
        });
        assert.equal(await AccountLedger.collection.countDocuments({}), countBefore, 'no ledger created silently');
        assert.equal((await vouchersFor()).length, 0);
        // a plain receipt does not need the adjustment ledgers
        const ok = await settle(inv, { amountReceived: 100 });
        assert.equal(ok.paymentStatus, 'Partially Paid');
    });

    it('12d. ledger setup is admin-only, creates only missing ledgers and never duplicates', async () => {
        await AccountLedger.collection.deleteMany({ systemCode: { $in: ['DISCOUNT_ALLOWED', 'SHORT_PAYMENT_WRITEOFF'] } });
        await assert.rejects(inCompany(companyA, () => svc.setupSettlementLedgers({ user: staffReceiptOnly })), /Only an Admin/);
        const one = await inCompany(companyA, () => svc.setupSettlementLedgers({ user: admin }));
        assert.equal(one.created.length, 2);
        const two = await inCompany(companyA, () => svc.setupSettlementLedgers({ user: admin }));
        assert.equal(two.created.length, 0);
        assert.equal(two.existing.length, 2);
        assert.equal(await AccountLedger.collection.countDocuments({ systemCode: 'DISCOUNT_ALLOWED' }), 1);
        assert.equal(await AccountLedger.collection.countDocuments({ systemCode: 'SHORT_PAYMENT_WRITEOFF' }), 1);
        // an existing ledger with a matching alias is reused (not duplicated)
        await AccountLedger.collection.deleteMany({ systemCode: 'DISCOUNT_ALLOWED' });
        await AccountLedger.collection.insertOne(mkLedger({ name: 'Sales Discount', systemCode: '' }));
        const three = await inCompany(companyA, () => svc.setupSettlementLedgers({ user: admin }));
        assert.equal(three.created.length, 0);
        assert.equal(await AccountLedger.collection.countDocuments({ name: /discount/i }), 1);
    });

    it('13. double-click / duplicate request: same requestId posts exactly ONE voucher; parallel clicks are serialised', async () => {
        const inv = await mkInvoice(1000);
        const requestId = newReq();
        const [a, b, c] = await Promise.all([
            settle(inv, { amountReceived: 500, requestId }),
            settle(inv, { amountReceived: 500, requestId }),
            settle(inv, { amountReceived: 500, requestId }),
        ]);
        assert.equal((await vouchersFor()).length, 1, 'one voucher only');
        assert.equal((await freshInv(inv)).paidAmount, 500, 'paid once');
        assert.equal([a, b, c].filter((x) => x.replayed).length, 2);
        assert.equal(a.voucherNo, b.voucherNo);
        assert.equal(await AccountingAuditLog.collection.countDocuments({ moduleSource: 'SALES_INVOICE_SETTLEMENT' }), 1);
        // different requestId, over the outstanding -> blocked even if two tabs race
        const [x, y] = await Promise.allSettled([
            settle(inv, { amountReceived: 500 }),
            settle(inv, { amountReceived: 500 }),
        ]);
        assert.equal([x, y].filter((p) => p.status === 'fulfilled').length, 1, 'only one of two racing full-balance requests succeeds');
        assert.equal((await freshInv(inv)).paidAmount, 1000);
    });

    it('13b. requestId is mandatory', async () => {
        const inv = await mkInvoice(1000);
        await rejectsWith(settle(inv, { amountReceived: 100, requestId: '' }), 'SETTLE_REQUEST_ID_REQUIRED');
    });

    // ---------------------------------------------------------------- voucher/audit/GST
    it('14/15. correct Receipt Voucher created through the existing engine (numbering, nature, bill-wise row, balanced ledger)', async () => {
        const inv = await mkInvoice(1000);
        const r = await settle(inv, { amountReceived: 950, shortPayment: 50, remarks: 'short paid by customer' });
        const v = await Voucher.collection.findOne({ _id: r.voucherId });
        assert.equal(v.nature, 'Receipt');
        assert.equal(v.voucherTypeName, 'RECEIPT VOUCHER');
        assert.match(v.voucherNo, /^26-27\/RV\/0001$/);
        assert.equal(String(v.cashBankAccountId), String(fx.bankAcc._id));
        assert.equal(v.instrumentType, 'Bank Transfer');
        assert.equal(v.instrumentNo, 'UTR123456');
        assert.equal(v.totalAmount, 950);
        assert.equal(String(v.partyId), String(fx.custLedger._id));
        const bw = await BillWiseAdjustment.collection.find({ paymentVoucherId: v._id }).toArray();
        assert.equal(bw.length, 2, 'receipt row + write-off row');
        assert.equal(r2(bw.reduce((s, x) => s + x.adjustedAmount, 0)), 1000);
        assert.ok(bw.every((x) => String(x.billDocumentId) === String(inv._id) && x.isReversed === false));
        // next receipt continues the same series (no duplicate number)
        const r2nd = await settle(await mkInvoice(500), { amountReceived: 100 });
        assert.equal(r2nd.voucherNo, '26-27/RV/0002');
    });

    it('12e. Journal-named Receipt series is never used by default', async () => {
        await VoucherType.collection.updateOne({ _id: fx.rvType._id }, { $set: { name: 'ZZZ RECEIPT' } });
        const inv = await mkInvoice(1000);
        const r = await settle(inv, { amountReceived: 100 });
        const v = await Voucher.collection.findOne({ _id: r.voucherId });
        assert.notEqual(v.voucherTypeName, 'JOURNAL');
        await rejectsWith(settle(inv, { amountReceived: 100, voucherTypeId: String(fx.jnType._id) }), 'SETTLE_BAD_VOUCHER_TYPE');
    });

    it('audit: every settlement writes an append-only SALES_INVOICE_SETTLEMENT audit row with all required fields', async () => {
        const inv = await mkInvoice(1000);
        const requestId = newReq();
        const r = await settle(inv, { amountReceived: 700, discountAllowed: 20, shortPayment: 30, reference: 'UTR-AUD', requestId, remarks: 'audit test' });
        const rows = await AccountingAuditLog.collection.find({ moduleSource: 'SALES_INVOICE_SETTLEMENT' }).toArray();
        assert.equal(rows.length, 1);
        const n = rows[0].newValue;
        assert.equal(n.source, 'SALES_INVOICE_SETTLEMENT');
        assert.equal(n.requestId, requestId);
        assert.equal(n.invoiceNumber, inv.invoiceNumber);
        assert.equal(n.customerName, 'ACME TRADERS');
        assert.equal(n.originalOutstanding, 1000);
        assert.equal(n.amountReceived, 700);
        assert.equal(n.discount, 20);
        assert.equal(n.writeOff, 30);
        assert.equal(n.balanceAfter, 250);
        assert.equal(n.voucherNo, r.voucherNo);
        assert.equal(n.bankCashLedgerName, 'HDFC BANK');
        assert.equal(n.userName, 'Owner Admin');
        assert.equal(n.reference, 'UTR-AUD');
        assert.ok(n.at);
        assert.equal(String(rows[0].resourceId), String(inv._id));
    });

    it('16. invoice status recalculates automatically (pure rule + engine result); never manually settable', async () => {
        assert.equal(svc.computeSettlementStatus(1000, 0), 'Unpaid');
        assert.equal(svc.computeSettlementStatus(1000, 0.004), 'Unpaid');
        assert.equal(svc.computeSettlementStatus(1000, 500), 'Partially Paid');
        assert.equal(svc.computeSettlementStatus(1000, 999.995), 'Paid');
        assert.equal(svc.computeSettlementStatus(1000, 1000), 'Paid');
        const inv = await mkInvoice(1000);
        const r = await settle(inv, { amountReceived: 100, paymentStatus: 'Paid', paidAmount: 1000 }); // manual override attempts are ignored
        assert.equal(r.paymentStatus, 'Partially Paid');
        assert.equal((await freshInv(inv)).paidAmount, 100);
    });

    it('credit-note allocations count in outstanding / history (settlement summary reconciles with paidAmount)', async () => {
        const inv = await mkInvoice(1000);
        await settle(inv, { amountReceived: 400 });
        // simulate a CN allocation row + paid bump exactly as creditNoteAllocation does (bill-wise row, applyBillPaymentDelta)
        await SalesInvoice.collection.updateOne({ _id: inv._id }, { $set: { paidAmount: 500 } });
        await BillWiseAdjustment.collection.insertOne({
            _id: oid(), companyId: companyA, financialYear: '2026-2027', ledgerId: fx.custLedger._id, billDocumentId: inv._id,
            billDocumentType: 'SalesInvoice', billNo: inv.invoiceNumber, paymentVoucherId: oid(), paymentVoucherType: 'Credit Note',
            paymentNo: 'CN-1', paymentNature: 'Credit Note', adjustmentType: 'Against Bill', settlementSourceType: 'CreditDebitNote',
            settlementSourceNumber: 'CN/26-27/1', adjustedAmount: 100, voucherItemIndex: 0, voucherAdjustmentSubId: oid(),
            isReversed: false, adjustmentDate: new Date('2026-07-17T10:00:00.000Z'), createdAt: new Date(), updatedAt: new Date(),
        });
        const s = await summary(inv);
        assert.equal(s.figures.breakup.creditNote, 100);
        assert.equal(s.figures.alreadyReceived, 400);
        assert.equal(s.figures.previousAdjustments, 100);
        assert.equal(s.figures.outstanding, 500);
        assert.ok(s.history.some((h) => h.type === 'Credit Note Adjustment' && h.reference === 'CN/26-27/1'));
        const r = await settle(inv, { amountReceived: 500 });
        assert.equal(r.paymentStatus, 'Paid');
    });

    it('22. GST / taxable value / totals of the original Tax Invoice are unchanged by receipt, discount and write-off', async () => {
        const inv = await mkInvoice(1180);
        const before = pickGst(await freshInv(inv));
        await settle(inv, { amountReceived: 1000, discountAllowed: 100, shortPayment: 80 });
        const after = await freshInv(inv);
        assert.deepEqual(pickGst(after), before, 'GST/taxable/total/items/number untouched');
        assert.equal(after.paymentStatus, 'Paid');
        // no GST ledger movement either
        const gstLedgers = await AccountLedger.collection.find({ name: /CGST|SGST|IGST/i }).toArray();
        assert.equal(gstLedgers.length, 0);
        assert.equal(await LedgerEntry.collection.countDocuments({ ledgerName: /GST/i }), 0);
    });

    // ---------------------------------------------------------------- permissions
    it('permissions: receipt-capable staff can receive; discount / write-off need their own permission; admin can do all', async () => {
        const inv = await mkInvoice(1000);
        const ok = await settle(inv, { amountReceived: 100 }, staffReceiptOnly);
        assert.equal(ok.paymentStatus, 'Partially Paid');
        await assert.rejects(settle(inv, { amountReceived: 100, discountAllowed: 10 }, staffReceiptOnly), /settle_discount/);
        await assert.rejects(settle(inv, { amountReceived: 100, shortPayment: 10 }, staffReceiptOnly), /writeoff/);
        await assert.rejects(settle(inv, { amountReceived: 100 }, staffNoPerm), /receive_payment/);
        const withDisc = await settle(inv, { amountReceived: 100, discountAllowed: 10 }, staffWithDiscount);
        assert.equal(withDisc.paymentStatus, 'Partially Paid');
        await assert.rejects(settle(inv, { amountReceived: 100, shortPayment: 10 }, staffWithDiscount), /writeoff/);
        const all = await settle(inv, { amountReceived: 100, discountAllowed: 10, shortPayment: 10 }, admin);
        assert.equal(all.paymentStatus, 'Partially Paid');
        const perms = svc.getSettlementPermissions(staffReceiptOnly);
        assert.deepEqual([perms.canReceive, perms.canDiscount, perms.canWriteoff], [true, false, false]);
        assert.equal(await Voucher.collection.countDocuments({}), 3, 'denied attempts posted nothing');
    });

    it('opening the summary posts nothing (read-only)', async () => {
        const inv = await mkInvoice(1000);
        const v0 = (await vouchersFor()).length;
        const s = await summary(inv);
        assert.equal(s.eligibility.canSettle, true);
        assert.equal(s.figures.outstanding, 1000);
        assert.equal(s.cashBankAccounts.length, 2);
        assert.equal(s.ledgers.discountAllowed.configured, true);
        assert.equal((await vouchersFor()).length, v0);
        assert.equal((await freshInv(inv)).paidAmount, 0);
    });

    it('company isolation: another company cannot settle this invoice', async () => {
        const inv = await mkInvoice(1000);
        await assert.rejects(settle(inv, { amountReceived: 100 }, admin, companyB), /not found/i);
        assert.equal((await freshInv(inv)).paidAmount, 0);
    });

    // ---------------------------------------------------------------- advance receipt date
    describe('advance receipt date (receipt before / on / after invoice date)', () => {
        const INV_DATE = new Date('2026-12-15T10:00:00.000Z');
        const mkDec15 = (total = 1000, over = {}) => mkInvoice(total, { invoiceDate: INV_DATE, ...over });
        const vDay = (v) => new Date(v.date).toISOString().slice(0, 10);

        it('A1. invoice 15-Dec-2026, receipt 10-Dec-2026 (advance) -> allowed; voucher dated 10-Dec; invoice date untouched', async () => {
            const inv = await mkDec15(1000);
            const r = await settle(inv, { amountReceived: 400, date: '2026-12-10', financialYear: '2026-2027' });
            assert.equal(r.paymentStatus, 'Partially Paid');
            const v = await Voucher.collection.findOne({ _id: new mongoose.Types.ObjectId(String(r.voucherId)) });
            assert.equal(vDay(v), '2026-12-10', 'voucher date = receipt date');
            assert.equal(v.financialYear, '2026-2027');
            assert.match(v.narration, /Advance receipt dated 2026-12-10, before invoice date 2026-12-15/);
            const entries = await LedgerEntry.collection.find({ voucherId: v._id }).toArray();
            assert.ok(entries.length >= 2);
            for (const e of entries) assert.equal(new Date(e.date).toISOString().slice(0, 10), '2026-12-10', 'ledger posting dated on receipt date');
            const after = await freshInv(inv);
            assert.equal(new Date(after.invoiceDate).toISOString(), INV_DATE.toISOString(), 'invoice date never back-dated/changed');
            assert.equal(after.payments[0].paymentDate.toISOString().slice(0, 10), '2026-12-10');
        });

        it('A2. receipt dated same as invoice date (15-Dec) -> allowed, no advance note', async () => {
            const inv = await mkDec15(1000);
            const r = await settle(inv, { amountReceived: 500, date: '2026-12-15', financialYear: '2026-27' });
            assert.equal(r.paymentStatus, 'Partially Paid');
            const v = await Voucher.collection.findOne({ _id: new mongoose.Types.ObjectId(String(r.voucherId)) });
            assert.equal(vDay(v), '2026-12-15');
            assert.doesNotMatch(v.narration, /Advance receipt/);
        });

        it('A3. receipt dated after invoice date (20-Dec) -> allowed', async () => {
            const inv = await mkDec15(1000);
            const r = await settle(inv, { amountReceived: 500, date: '2026-12-20', financialYear: '2026-2027' });
            assert.equal(r.paymentStatus, 'Partially Paid');
            const v = await Voucher.collection.findOne({ _id: new mongoose.Types.ObjectId(String(r.voucherId)) });
            assert.equal(vDay(v), '2026-12-20');
        });

        it('A4. date outside the selected / active financial year is blocked; nothing is posted', async () => {
            const inv = await mkDec15(1000);
            const v0 = await Voucher.collection.countDocuments({});
            // before the FY start and after the FY end of the selected FY 2026-2027
            await rejectsWith(settle(inv, { amountReceived: 100, date: '2026-03-31', financialYear: '2026-2027' }), 'SETTLE_DATE_OUTSIDE_FY');
            await rejectsWith(settle(inv, { amountReceived: 100, date: '2027-04-01', financialYear: '2026-27' }), 'SETTLE_DATE_OUTSIDE_FY');
            // no FY supplied by an API caller: the engine still refuses an FY that is not defined in the FY master
            await assert.rejects(settle(inv, { amountReceived: 100, date: '2024-06-10' }), /not defined in master|financial year/i);
            // invalid date text
            await rejectsWith(settle(inv, { amountReceived: 100, date: 'not-a-date' }), 'SETTLE_BAD_DATE');
            assert.equal(await Voucher.collection.countDocuments({}), v0);
            assert.equal((await freshInv(inv)).paidAmount, 0);
        });

        it('A5. existing accounting period lock is preserved (locked dates blocked, later dates allowed)', async () => {
            const { upsertPeriodLock } = await import('../src/services/accounting/periodLock.service.js');
            const { AccountingPeriodLock } = await import('../src/models/accountingPeriodLock.model.js');
            const inv = await mkDec15(1000);
            try {
                await inCompany(companyA, () => upsertPeriodLock({ financialYear: '2026-2027', booksLockedTill: new Date('2026-12-12T00:00:00.000Z') }, admin.id));
                const v0 = await Voucher.collection.countDocuments({});
                await assert.rejects(settle(inv, { amountReceived: 100, date: '2026-12-10', financialYear: '2026-2027' }), /locked/i);
                assert.equal(await Voucher.collection.countDocuments({}), v0, 'locked-period attempt posted nothing');
                const ok = await settle(inv, { amountReceived: 100, date: '2026-12-15', financialYear: '2026-2027' });
                assert.equal(ok.paymentStatus, 'Partially Paid');
            } finally {
                await AccountingPeriodLock.collection.deleteMany({});
            }
        });

        it('A6/A7. advance receipt settles the invoice correctly, keeps history dated by receipt date and a full audit trail', async () => {
            const inv = await mkDec15(1000);
            await settle(inv, { amountReceived: 600, date: '2026-12-10', financialYear: '2026-2027' });
            const r2nd = await settle(inv, { amountReceived: 350, shortPayment: 50, date: '2026-12-18', financialYear: '2026-2027' });
            assert.equal(r2nd.paymentStatus, 'Paid');
            const after = await freshInv(inv);
            assert.equal(after.paidAmount, 1000);
            assert.equal(after.paymentStatus, 'Paid');

            const s = await summary(inv);
            assert.equal(s.figures.outstanding, 0);
            const receipts = s.history.filter((h) => h.type === 'Receipt');
            assert.deepEqual(receipts.map((h) => new Date(h.date).toISOString().slice(0, 10)), ['2026-12-10', '2026-12-18'], 'history shows the receipt dates, ordered');
            assert.ok(receipts.every((h) => h.settledOn), 'allocation date retained separately');

            const audits = await AccountingAuditLog.collection.find({ moduleSource: 'SALES_INVOICE_SETTLEMENT' }).sort({ createdAt: 1 }).toArray();
            assert.equal(audits.length, 2);
            assert.equal(audits[0].newValue.receiptDate, '2026-12-10');
            assert.equal(audits[0].newValue.voucherDate, '2026-12-10');
            assert.equal(audits[0].newValue.invoiceDate, '2026-12-15');
            assert.equal(audits[0].newValue.isAdvanceReceipt, true);
            assert.equal(audits[0].newValue.settlementDate, new Date().toISOString().slice(0, 10));
            assert.equal(audits[1].newValue.isAdvanceReceipt, false);
        });

        it('A8. GST / taxable value / invoice date are unchanged by an advance-dated receipt', async () => {
            const inv = await mkDec15(1180);
            const before = pickGst(await freshInv(inv));
            await settle(inv, { amountReceived: 1180, date: '2026-12-01', financialYear: '2026-2027' });
            const after = await freshInv(inv);
            assert.deepEqual(pickGst(after), before);
            assert.equal(after.paymentStatus, 'Paid');
        });
    });
});
