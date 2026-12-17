/**
 * Authoritative customer -> ledger resolver (shared by Ledger Linking Utility and Receipt Entry).
 *
 * Incident: "Accounting Ledger for PARTH LIGHT HOUSE NX not found" in Receipt Entry while the Ledger Linking
 * Utility reported "All customers are already linked correctly".
 *   - Old customer 699b..7040 (deleted) owns ledger 69c2..9b7f (ledger.referenceId = old customer).
 *   - New customer 6a86..3e03 (active, "PARTH LIGHT HOUSE  NX", double space) has ledgerId = that same ledger.
 *   - Utility: ledgerId set => "linked".  Receipt Entry: referenceId lookup + loose name match => not found.
 *
 * Runs ONLY on a throw-away database on LOCAL Mongo (127.0.0.1), dropped at the end.
 * Run: node --test backend/test/customerLedgerResolver.test.js
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import { tenantSchemaPlugin } from '../src/plugins/tenantSchema.plugin.js';

// Register the same global tenant plugin the app registers (config/db.js) BEFORE any model loads.
mongoose.plugin(tenantSchemaPlugin);

const { companyScopeAls } = await import('../src/utils/companyScopeContext.js');
const { AccountLedger } = await import('../src/models/accountLedger.model.js');
const { LedgerEntry } = await import('../src/models/ledgerEntry.model.js').catch(() => ({ LedgerEntry: null }));
const { SalesInvoice } = await import('../src/models/salesInvoice.model.js');
const { resolveCustomerLedger } = await import('../src/utils/ledgerLinking.utils.js');
const { applyBillPaymentDelta } = await import('../src/services/accounting/billWiseSettlement.service.js');
const { postAccountingEntry } = await import('../src/services/accounting/accountingPostingEngine.service.js');

const TEST_DB = `jsk-test-ledgerresolve-${Date.now()}`;
const TEST_URI = `mongodb://127.0.0.1:27017/${TEST_DB}`;
const oid = () => new mongoose.Types.ObjectId();
const companyA = oid();
const companyB = oid();
const GSTIN = '27AITPP7406L2ZG';

const inCompany = (companyId, fn) => companyScopeAls.run({ companyId }, fn);

const customersCol = () => mongoose.connection.collection('customers');
const ledgersCol = () => AccountLedger.collection;

const mkLedger = (over = {}) => ({
    _id: oid(), name: 'LEDGER', type: 'Customer', groupName: 'Sundry Debtors', underGroup: oid(),
    isCustomer: true, status: 'Active', companyId: companyA, openingBalance: 0, currentBalance: 3847, drCr: 'Dr',
    createdAt: new Date(), updatedAt: new Date(), ...over,
});
const mkCustomer = (over = {}) => ({
    _id: oid(), customerCode: `C-${new mongoose.Types.ObjectId()}`, company: 'X', customerName: '', city: '', gstNumber: '', isDeleted: false, companyId: companyA,
    createdAt: new Date(), updatedAt: new Date(), ...over,
});

/** The OLD Receipt Entry resolution (frontend, no state.ledgerId): referenceId match, else loose cleaned-name match. */
const oldReceiptEntryResolve = (ledgers, customerId, customerName) => {
    const byRef = ledgers.find((l) => String(l.referenceId) === String(customerId) && l.referenceModel === 'Customer');
    if (byRef) return byRef;
    const cc = String(customerName).split('(')[0].trim().toLowerCase();
    return ledgers.find((l) => {
        const cl = String(l.name || '').split('(')[0].trim().toLowerCase();
        return cl === cc || cl.startsWith(cc) || cc.startsWith(cl || '');
    }) || null;
};

describe('Customer ledger resolver (Ledger Linking Utility == Receipt Entry)', () => {
    before(async () => {
        assert.ok(TEST_URI.startsWith('mongodb://127.0.0.1:27017/jsk-test-'), 'tests must only target a throw-away local DB');
        await mongoose.connect(TEST_URI, { serverSelectionTimeoutMS: 10000 });
    });
    after(async () => {
        assert.ok(mongoose.connection.name.startsWith('jsk-test-ledgerresolve-'));
        await mongoose.connection.dropDatabase();
        await mongoose.disconnect();
    });

    const seedParth = async () => {
        await customersCol().deleteMany({});
        await ledgersCol().deleteMany({});
        const oldCust = mkCustomer({ company: 'PARTH LIGHT HOUSE NX', city: 'MUMBAI', gstNumber: GSTIN, isDeleted: true });
        const ledger = mkLedger({ name: 'PARTH LIGHT HOUSE NX', gstin: GSTIN, referenceId: oldCust._id, referenceModel: 'Customer' });
        oldCust.ledgerId = ledger._id;
        const newCust = mkCustomer({ company: 'PARTH LIGHT HOUSE  NX', city: 'NAVI  MUMBAI', gstNumber: GSTIN, ledgerId: ledger._id });
        await customersCol().insertMany([oldCust, newCust]);
        await ledgersCol().insertOne(ledger);
        return { oldCust, newCust, ledger };
    };

    it('1. PARTH: stored ledgerId (owned by a deleted duplicate customer) resolves to that exact ledger - nothing created', async () => {
        const { newCust, ledger } = await seedParth();
        const r = await inCompany(companyA, () => resolveCustomerLedger(newCust));
        assert.equal(String(r.ledger._id), String(ledger._id));
        assert.equal(r.source, 'stored-ledgerId');
        assert.equal(r.ownership, 'deleted-customer');
        assert.equal(await ledgersCol().countDocuments({}), 1, 'no duplicate ledger created');
        assert.equal(await customersCol().countDocuments({}), 2, 'no duplicate customer created');
    });

    it('2. root cause reproduced: the OLD Receipt Entry lookup cannot find that ledger, the utility counts it as linked', async () => {
        const { newCust } = await seedParth();
        const all = await ledgersCol().find({}).toArray();
        assert.equal(oldReceiptEntryResolve(all, newCust._id, newCust.company), null, 'old Receipt Entry: referenceId points at deleted customer + double-space name defeats name match');
        assert.ok(newCust.ledgerId, 'utility: ledgerId is set => counted as linked');
        const r = await inCompany(companyA, () => resolveCustomerLedger(newCust));
        assert.ok(r.ledger, 'new shared resolver: found');
    });

    it('3. utility and Receipt Entry now agree: "linked" iff the shared resolver returns the stored ledger', async () => {
        const { newCust } = await seedParth();
        const r = await inCompany(companyA, () => resolveCustomerLedger(newCust));
        assert.equal(r.source === 'stored-ledgerId', true, 'preview counts as already linked');
        assert.ok(r.ledger, 'Receipt Entry gets the same ledger');
    });

    it('4. healthy customer: ledger back-references the customer -> ownership self', async () => {
        await customersCol().deleteMany({}); await ledgersCol().deleteMany({});
        const c = mkCustomer({ company: 'ACME LTD' });
        const l = mkLedger({ name: 'ACME LTD', referenceId: c._id, referenceModel: 'Customer' });
        c.ledgerId = l._id;
        await customersCol().insertOne(c); await ledgersCol().insertOne(l);
        const r = await inCompany(companyA, () => resolveCustomerLedger(c));
        assert.equal(r.source, 'stored-ledgerId'); assert.equal(r.ownership, 'self');
    });

    it('5. stale ledgerId (document missing) -> falls back to existing GSTIN/normalized-name ledger, read-only', async () => {
        await customersCol().deleteMany({}); await ledgersCol().deleteMany({});
        const real = mkLedger({ name: 'PARTH LIGHT HOUSE NX', gstin: GSTIN });
        const c = mkCustomer({ company: 'PARTH LIGHT HOUSE  NX', gstNumber: GSTIN, ledgerId: oid() });
        await customersCol().insertOne(c); await ledgersCol().insertOne(real);
        const r = await inCompany(companyA, () => resolveCustomerLedger(c));
        assert.equal(String(r.ledger._id), String(real._id));
        assert.equal(r.source, 'gstin-or-name-match');
        assert.equal(r.staleReason, 'stored-ledger-not-found-in-company');
        assert.equal(await ledgersCol().countDocuments({}), 1, 'resolver is read-only (no ledger created)');
        const after = await customersCol().findOne({ _id: c._id });
        assert.equal(String(after.ledgerId), String(c.ledgerId), 'customer master untouched');
    });

    it('6. stored ledger Inactive or non-Customer type is rejected; no match -> found=false and still nothing created', async () => {
        await customersCol().deleteMany({}); await ledgersCol().deleteMany({});
        const inactive = mkLedger({ name: 'DORMANT CO', status: 'Inactive' });
        const supplierLedger = mkLedger({ name: 'SUPPLIER CO', type: 'Supplier', isCustomer: false, referenceModel: 'Supplier' });
        const c1 = mkCustomer({ company: 'ZZZ UNIQUE ONE', ledgerId: inactive._id });
        const c2 = mkCustomer({ company: 'ZZZ UNIQUE TWO', ledgerId: supplierLedger._id });
        await customersCol().insertMany([c1, c2]); await ledgersCol().insertMany([inactive, supplierLedger]);
        const r1 = await inCompany(companyA, () => resolveCustomerLedger(c1));
        const r2 = await inCompany(companyA, () => resolveCustomerLedger(c2));
        assert.equal(r1.ledger, null); assert.equal(r1.staleReason, 'stored-ledger-inactive');
        assert.equal(r2.ledger, null); assert.equal(r2.staleReason, 'stored-ledger-not-customer-type');
        assert.equal(await ledgersCol().countDocuments({}), 2, 'nothing created');
    });

    it('7. company isolation: a ledger of another company is never resolved', async () => {
        const { newCust } = await seedParth(); // ledger belongs to company A
        const asB = await inCompany(companyB, () => resolveCustomerLedger(newCust));
        assert.equal(asB.ledger, null, 'company B cannot resolve company A ledger');
        const asA = await inCompany(companyA, () => resolveCustomerLedger(newCust));
        assert.ok(asA.ledger);
    });

    it('8. PARTH invoice 26-27/083: Rs 2,549 receipt credits the resolved ledger, balance 0, status Paid', async () => {
        const { newCust, ledger } = await seedParth();
        const resolved = await inCompany(companyA, () => resolveCustomerLedger(newCust));
        const invoiceId = oid();
        await SalesInvoice.collection.insertOne({
            _id: invoiceId, companyId: companyA, invoiceNumber: '26-27/083', customerName: 'PARTH LIGHT HOUSE  NX', customerId: newCust._id,
            grandTotal: 2548.8, roundedTotal: 2549, paidAmount: 0, paymentStatus: 'Unpaid', status: 'Confirmed',
            financialYear: '2026-2027', invoiceDate: new Date('2026-08-20'), payments: [], isDeleted: false,
            createdAt: new Date(), updatedAt: new Date(),
        });
        const adj = { refId: invoiceId, refModel: 'SalesInvoice', adjustmentType: 'Against Bill', amount: 2549, refNumber: '26-27/083' };

        const session = await mongoose.startSession();
        try {
            await session.withTransaction(async () => {
                await inCompany(companyA, async () => {
                    await postAccountingEntry({
                        voucherId: oid(), voucherNo: '26-27/RV/9999', date: new Date('2026-12-16'),
                        ledgerId: resolved.ledger._id, amount: 2549, type: 'Credit', narration: 'Receipt', financialYear: '2026-2027',
                    }, session);
                    await applyBillPaymentDelta(adj, 'Receipt', '26-27/RV/9999', new Date('2026-12-16'), session, false);
                });
            });
        } finally { await session.endSession(); }

        const l = await ledgersCol().findOne({ _id: ledger._id });
        assert.equal(Math.round(l.currentBalance * 100) / 100, 3847 - 2549, 'customer ledger credited by 2549 (3847 -> 1298)');
        const inv = await SalesInvoice.collection.findOne({ _id: invoiceId });
        assert.equal(inv.paidAmount, 2549);
        assert.equal(inv.paymentStatus, 'Paid');
        assert.equal(Math.round((inv.roundedTotal - inv.paidAmount) * 100) / 100, 0, 'invoice balance 0');
        assert.equal(await ledgersCol().countDocuments({}), 1, 'no duplicate ledger');
        assert.equal(await customersCol().countDocuments({}), 2, 'no duplicate customer');
    });
});
