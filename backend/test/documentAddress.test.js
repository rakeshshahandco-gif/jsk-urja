/**
 * Customer Billing / Multiple Shipping address workflow (Customer Master -> Sales Order -> Sales Invoice).
 * Pure resolver tests + persistence on a throw-away LOCAL database (dropped at the end).
 * Run: node --test backend/test/documentAddress.test.js
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import mongoose from 'mongoose';
import { tenantSchemaPlugin } from '../src/plugins/tenantSchema.plugin.js';

mongoose.plugin(tenantSchemaPlugin);

const u = await import('../src/utils/documentAddress.util.js');
const { companyScopeAls } = await import('../src/utils/companyScopeContext.js');
const { SalesOrder } = await import('../src/models/salesOrder.model.js');
const { SalesInvoice } = await import('../src/models/salesInvoice.model.js');
const { default: Customer } = await import('../src/models/customer.model.js');
const { buildSalesOrderFlowHtml, soShipToDiffers } = await import('../src/templates/salesOrderPrintHtml.js');

const TEST_DB = `jsk-test-address-${Date.now()}`;
const TEST_URI = `mongodb://127.0.0.1:27017/${TEST_DB}`;
const oid = () => new mongoose.Types.ObjectId();
const companyId = oid();
const inCompany = (fn) => companyScopeAls.run({ companyId }, fn);

const PRIMARY = {
    company: 'ACME TRADERS', customerName: 'Ramesh', address: 'Gala 13, Ruby Estate', taluka: 'Vasai', city: 'Palghar',
    district: 'Palghar', state: 'Maharashtra', pincode: '401210', gstNumber: '27AAAAA0000A1Z5',
};
const SECONDARY = 'Plot 7, Factory Road, MIDC, Surat';

const mkCustomer = (over = {}) => ({ _id: oid(), customerCode: `C-${oid()}`, isDeleted: false, companyId, ...PRIMARY, ...over });

describe('Customer billing + multiple shipping address workflow', () => {
    before(async () => {
        assert.ok(TEST_URI.startsWith('mongodb://127.0.0.1:27017/jsk-test-'), 'tests must only target a throw-away local DB');
        await mongoose.connect(TEST_URI, { serverSelectionTimeoutMS: 10000 });
    });
    after(async () => {
        assert.ok(mongoose.connection.name.startsWith('jsk-test-address-'));
        await mongoose.connection.dropDatabase();
        await mongoose.disconnect();
    });

    // ------------------------------------------------------------------ Customer Master -> SO
    it('1. Primary + Secondary: SO Billing = Primary, SO Shipping = Secondary (default)', () => {
        const cust = mkCustomer({ additionalAddress: SECONDARY });
        const r = u.resolveSalesOrderAddresses({ body: { customerId: String(cust._id) }, customer: cust });
        assert.equal(r.billingAddress, 'Gala 13, Ruby Estate, Vasai, Palghar, Palghar - 401210');
        assert.equal(r.billingAddressSnapshot.state, 'Maharashtra');
        assert.equal(r.billingAddressSnapshot.stateCode, '27');
        assert.equal(r.billingAddressSnapshot.gstin, '27AAAAA0000A1Z5');
        assert.equal(r.shippingAddress, SECONDARY);
        assert.equal(r.shippingAddressSource, 'Secondary');
        assert.equal(r.shippingAddressSnapshot.label, 'Secondary / Factory Address');
    });

    it('2. No Secondary: Shipping defaults to Billing (same text as before this feature)', () => {
        const cust = mkCustomer();
        const r = u.resolveSalesOrderAddresses({ body: {}, customer: cust });
        assert.equal(r.shippingAddressSource, 'Billing');
        assert.equal(r.shippingAddress, r.billingAddress);
        assert.equal(r.shippingAddressSnapshot.state, 'Maharashtra');
        // blank / whitespace-only secondary counts as "no secondary"
        const r2 = u.resolveSalesOrderAddresses({ body: {}, customer: mkCustomer({ additionalAddress: '   ' }) });
        assert.equal(r2.shippingAddressSource, 'Billing');
    });

    it('priority: saved default shipping > legacy shipping > secondary > billing; options list everything', () => {
        const saved = [{ _id: oid(), label: 'Godown Pune', address: 'Godown 5, Hadapsar', city: 'Pune', state: 'Maharashtra', stateCode: '27', pincode: '411028', isDefaultShipping: true },
            { _id: oid(), label: 'Branch Delhi', address: 'Okhla', city: 'Delhi', state: 'Delhi', stateCode: '07', pincode: '110020' }];
        const cust = mkCustomer({ additionalAddress: SECONDARY, shippingAddresses: saved });
        const bundle = u.buildCustomerAddressBundle(cust);
        assert.equal(bundle.defaultShipping.snapshot.label, 'Godown Pune');
        assert.deepEqual(bundle.shippingOptions.map((o) => o.label), ['Godown Pune', 'Branch Delhi', 'Secondary / Factory Address', 'Billing Address']);
        // without a flagged default the Secondary address wins
        const noDef = u.buildCustomerAddressBundle(mkCustomer({ additionalAddress: SECONDARY, shippingAddresses: [{ ...saved[1] }] }));
        assert.equal(noDef.defaultShipping.source, 'Secondary');
    });

    it('3. One-time SO shipping address is stored on the SO only - Customer Master is never touched', async () => {
        const cust = mkCustomer({ additionalAddress: SECONDARY });
        await Customer.collection.insertOne(cust);
        const before = JSON.stringify(await Customer.collection.findOne({ _id: cust._id }));

        const oneTime = { label: 'One-Time Address', address: 'Site 9, Highway Km 12', city: 'Nashik', state: 'Maharashtra', stateCode: '27', pincode: '422001', contactPerson: 'Site Mgr', phone: '9999999999' };
        const customerDoc = await Customer.collection.findOne({ _id: cust._id });
        const addr = u.resolveSalesOrderAddresses({
            body: { customerId: String(cust._id), shippingAddressSnapshot: { ...oneTime, formatted: 'HACK' }, shippingAddressSource: 'OneTime' },
            customer: customerDoc,
        });
        assert.equal(addr.shippingAddressSource, 'OneTime');
        assert.equal(addr.shippingAddress, 'Site 9, Highway Km 12, Nashik - 422001', 'formatted is recomputed server-side');
        assert.equal(addr.billingAddress, 'Gala 13, Ruby Estate, Vasai, Palghar, Palghar - 401210');

        const so = await inCompany(() => SalesOrder.create({
            soNumber: `SO-${Date.now()}`, soDate: new Date(), customerName: 'ACME TRADERS', customerId: cust._id, items: [], ...addr,
        }));
        const stored = await SalesOrder.collection.findOne({ _id: so._id });
        assert.equal(stored.shippingAddressSnapshot.contactPerson, 'Site Mgr');
        assert.equal(stored.shippingAddressSource, 'OneTime');
        assert.equal(JSON.stringify(await Customer.collection.findOne({ _id: cust._id })), before, 'Customer Master byte-identical');
    });

    // ------------------------------------------------------------------ SO -> Invoice
    it('4/5/6. SO -> Invoice inherits shipping; invoice edit does not touch SO or Customer Master; master change does not alter old docs', async () => {
        const cust = mkCustomer({ additionalAddress: SECONDARY });
        await Customer.collection.insertOne(cust);
        const custDoc = await Customer.collection.findOne({ _id: cust._id });

        // user picks the Secondary address and confirms its Shipping State (required since the GST-safe release)
        const secSnap = { ...u.buildShippingOptions(custDoc).find((o) => o.key === 'secondary').snapshot, state: 'Gujarat', stateCode: '24' };
        const soAddr = u.resolveSalesOrderAddresses({ body: { customerId: String(cust._id), shippingAddressSnapshot: secSnap, shippingAddressSource: 'Secondary' }, customer: custDoc });
        const so = await inCompany(() => SalesOrder.create({
            soNumber: `SO-${Date.now()}-b`, soDate: new Date(), customerName: 'ACME TRADERS', customerId: cust._id, items: [], ...soAddr,
        }));
        const soLean = await SalesOrder.collection.findOne({ _id: so._id });

        // 4. conversion: client sends the SO snapshot unchanged
        const inv1 = u.resolveInvoiceAddresses({
            body: { customerId: String(cust._id), soId: String(so._id), shippingAddressSnapshot: soLean.shippingAddressSnapshot, shippingAddressSource: soLean.shippingAddressSource },
            customer: custDoc, so: soLean,
        });
        assert.equal(inv1.billingAddress, soLean.billingAddress);
        assert.equal(inv1.shippingAddress, SECONDARY);
        assert.equal(inv1.shippingAddressSource, 'Secondary');
        assert.deepEqual(inv1.billingAddressSnapshot, soLean.billingAddressSnapshot);

        // server-to-server conversion (no snapshot in body) inherits from the SO as well
        const inv1b = u.resolveInvoiceAddresses({ body: { soId: String(so._id), shippingAddress: soLean.shippingAddress }, customer: custDoc, so: soLean });
        assert.equal(inv1b.shippingAddress, SECONDARY);
        assert.deepEqual(inv1b.shippingAddressSnapshot, soLean.shippingAddressSnapshot);

        // 5. user changes the INVOICE shipping address
        const inv2 = u.resolveInvoiceAddresses({
            body: { soId: String(so._id), shippingAddressSnapshot: { label: 'Dispatch Pune', address: 'Warehouse 3', city: 'Pune', state: 'Maharashtra', stateCode: '27', pincode: '411001' }, shippingAddressSource: 'OneTime' },
            customer: custDoc, so: soLean,
        });
        assert.equal(inv2.shippingAddress, 'Warehouse 3, Pune - 411001');
        assert.equal(inv2.shippingCity, 'Pune');
        assert.equal(inv2.billingAddress, soLean.billingAddress, 'billing still the SO snapshot');
        const invDoc = await inCompany(() => SalesInvoice.create({
            invoiceNumber: `INV-${Date.now()}`, invoiceDate: new Date(), customerName: 'ACME TRADERS', customerId: cust._id, soId: so._id, items: [], ...inv2,
        }));
        assert.equal(JSON.stringify(await SalesOrder.collection.findOne({ _id: so._id })), JSON.stringify(soLean), 'Sales Order unchanged');
        assert.equal(JSON.stringify(await Customer.collection.findOne({ _id: cust._id })), JSON.stringify(custDoc), 'Customer Master unchanged');

        // 6. Customer Master later changes -> existing docs keep their snapshots
        await Customer.collection.updateOne({ _id: cust._id }, { $set: { address: 'NEW HQ TOWER', city: 'Mumbai', pincode: '400001', additionalAddress: 'NEW FACTORY' } });
        const so2 = await SalesOrder.collection.findOne({ _id: so._id });
        const inv = await SalesInvoice.collection.findOne({ _id: invDoc._id });
        assert.equal(so2.billingAddress, 'Gala 13, Ruby Estate, Vasai, Palghar, Palghar - 401210');
        assert.equal(so2.shippingAddress, SECONDARY);
        assert.equal(inv.billingAddressSnapshot.address, 'Gala 13, Ruby Estate');
        assert.equal(inv.shippingAddress, 'Warehouse 3, Pune - 411001');
        // ...but a NEW document picks up the new master data
        const fresh = u.resolveSalesOrderAddresses({ body: {}, customer: await Customer.collection.findOne({ _id: cust._id }) });
        assert.match(fresh.billingAddress, /NEW HQ TOWER/);
        assert.equal(fresh.shippingAddress, 'NEW FACTORY');
    });

    it('SO update: same customer keeps stored snapshots; shipping change only touches the SO; customer change re-defaults', () => {
        const cust = mkCustomer({ additionalAddress: SECONDARY });
        const secSnap = { ...u.buildShippingOptions(cust).find((o) => o.key === 'secondary').snapshot, state: 'Gujarat', stateCode: '24' };
        const created = u.resolveSalesOrderAddresses({ body: { shippingAddressSnapshot: secSnap, shippingAddressSource: 'Secondary' }, customer: cust });
        const existing = { customerId: cust._id, customerName: 'ACME TRADERS', ...created };

        // UI re-sends the whole form (strings + untouched snapshot) -> nothing changes
        const same = u.resolveSalesOrderAddresses({
            body: { customerId: String(cust._id), billingAddress: 'EDITED BY CLIENT', shippingAddress: created.shippingAddress, shippingAddressSnapshot: created.shippingAddressSnapshot, shippingAddressSource: 'Secondary' },
            customer: { ...cust, address: 'CHANGED IN MASTER' }, existing,
        });
        assert.equal(same.billingAddress, created.billingAddress, 'billing cannot be edited on the document / follows the stored snapshot');
        assert.equal(same.shippingAddress, SECONDARY);

        // user switches to Billing address
        const bill = u.buildShippingOptions(cust).find((o) => o.key === 'billing');
        const sw = u.resolveSalesOrderAddresses({ body: { customerId: String(cust._id), shippingAddressSnapshot: bill.snapshot, shippingAddressSource: 'Billing' }, customer: cust, existing });
        assert.equal(sw.shippingAddress, created.billingAddress);
        assert.equal(sw.shippingAddressSource, 'Billing');

        // different customer -> new billing + new default shipping
        const other = mkCustomer({ company: 'OTHER CO', address: 'Other St', city: 'Delhi', district: '', taluka: '', pincode: '110001', state: 'Delhi', gstNumber: '07BBBBB1111B1Z1' });
        const ch = u.resolveSalesOrderAddresses({ body: { customerId: String(other._id) }, customer: other, existing });
        assert.equal(ch.billingAddress, 'Other St, Delhi - 110001');
        assert.equal(ch.shippingAddressSource, 'Billing');
    });

    it('9. existing (legacy) records stay compatible: no snapshot fields -> synthesised from the stored strings, never from live master', () => {
        const legacySO = {
            customerId: oid(), customerName: 'OLD CUST', billingAddress: 'Old Bill Addr, Pune - 411001', shippingAddress: 'Old Ship Addr, Pune - 411001',
            customerState: 'Maharashtra', customerStateCode: '27', customerGstin: '27AAAAA0000A1Z5',
        };
        const liveMasterChanged = mkCustomer({ address: 'TOTALLY DIFFERENT NOW' });
        const inv = u.resolveInvoiceAddresses({ body: { soId: 'x' }, customer: liveMasterChanged, so: legacySO });
        assert.equal(inv.billingAddress, 'Old Bill Addr, Pune - 411001');
        assert.equal(inv.shippingAddress, 'Old Ship Addr, Pune - 411001');
        assert.equal(inv.billingAddressSnapshot.state, 'Maharashtra');
        // a customer with none of the new fields works too
        const bare = u.buildCustomerAddressBundle({ _id: oid(), company: 'BARE', address: 'X' });
        assert.equal(bare.defaultShipping.key, 'billing');
        // direct invoice (no SO) uses the same Customer Master defaults (previously the billing address came out empty)
        const direct = u.resolveInvoiceAddresses({ body: {}, customer: mkCustomer({ additionalAddress: SECONDARY }) });
        assert.match(direct.billingAddress, /Gala 13/);
        assert.equal(direct.shippingAddress, SECONDARY);
    });

    it('input hygiene: client-sent billing snapshot is ignored, unknown keys dropped, empty shipping -> billing', () => {
        const cust = mkCustomer();
        const r = u.resolveSalesOrderAddresses({
            body: { customerId: String(cust._id), billingAddressSnapshot: { address: 'EVIL', formatted: 'EVIL' }, shippingAddressSnapshot: { address: '   ', evil: 1 } },
            customer: cust,
        });
        assert.match(r.billingAddress, /Gala 13/);
        assert.equal(r.shippingAddressSource, 'Billing');
        const clean = u.sanitizeShippingSnapshot({ address: 'A', evil: 'x', formatted: 'Z', state: 'S'.repeat(500) });
        assert.equal(Object.hasOwn(clean, 'evil'), false);
        assert.equal(clean.formatted, 'A');
        assert.equal(clean.state.length, 100);
    });

    // ------------------------------------------------------------------ GST safety
    it('7. different-state shipping never changes GST fields: resolvers emit address fields only', () => {
        const cust = mkCustomer({ additionalAddress: SECONDARY });
        const so = u.resolveSalesOrderAddresses({
            body: { shippingAddressSnapshot: { address: 'Okhla', city: 'Delhi', state: 'Delhi', stateCode: '07', pincode: '110020' }, shippingAddressSource: 'OneTime' }, customer: cust,
        });
        const GST_KEYS = ['gstType', 'placeOfSupply', 'billingState', 'billingStateCode', 'customerState', 'customerStateCode', 'customerGstin',
            'totalCgst', 'totalSgst', 'totalIgst', 'grandTotal', 'gstApplicable', 'items'];
        for (const k of GST_KEYS) assert.equal(Object.hasOwn(so, k), false, `SO resolver must not emit ${k}`);
        const inv = u.resolveInvoiceAddresses({ body: { shippingAddressSnapshot: { address: 'Okhla', city: 'Delhi', state: 'Delhi', stateCode: '07', pincode: '110020' } }, customer: cust });
        for (const k of GST_KEYS) assert.equal(Object.hasOwn(inv, k), false, `invoice resolver must not emit ${k}`);
        assert.equal(inv.shippingState, 'Delhi');
        assert.equal(inv.shippingStateCode, '07');
        // billing (tax) side still reports the customer's own state
        assert.equal(inv.billingAddressSnapshot.state, 'Maharashtra');
    });

    it('wiring: controllers use ONLY the resolvers for address fields; no GST code in the address module; Customer is never written', () => {
        const root = path.resolve(import.meta.dirname, '..', 'src');
        const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');
        const so = read('controllers/salesOrder.controller.js');
        const si = read('controllers/salesInvoice.controller.js');
        assert.match(so, /resolveSalesOrderAddresses\(\{ body, customer: addrCustomer \}\)/);
        assert.match(so, /resolveSalesOrderAddresses\(\{ body, customer: addrCustomer, existing: so\.toObject\(\) \}\)/);
        assert.match(si, /resolveInvoiceAddresses\(\{ body, customer: addrCustomer, so: addrSo \}\)/);
        const util = read('utils/documentAddress.util.js') + read('controllers/documentAddress.controller.js');
        assert.doesNotMatch(util, /placeOfSupply|gstType|calcTotals|updateOne|findByIdAndUpdate|\.save\(|\.create\(/);
    });

    // ------------------------------------------------------------------ print / PDF
    it('8. Sales Order print: BILL TO = billing snapshot, SHIP TO = shipping snapshot (only when different)', () => {
        const base = {
            soNumber: 'SO/1', soDate: new Date(), customerName: 'ACME', gstApplicable: true, gstType: 'CGST / SGST', items: [],
            billingAddress: 'LIVE-STRING-BILL', shippingAddress: 'LIVE-STRING-SHIP',
            billingAddressSnapshot: { formatted: 'SNAP BILL ADDR, PUNE - 411001' },
            shippingAddressSnapshot: { formatted: 'SNAP SHIP ADDR, SURAT - 395010' },
        };
        const html = buildSalesOrderFlowHtml({ so: base, company: {}, user: {} });
        assert.match(html, /Ship To:/);
        assert.match(html, /SNAP SHIP ADDR, SURAT - 395010/);
        // existing Address row still prints the document billing string (unchanged layout)
        assert.equal(soShipToDiffers(base), true);
        const same = { ...base, shippingAddressSnapshot: base.billingAddressSnapshot, shippingAddress: base.billingAddress, billingAddress: base.billingAddress };
        assert.equal(soShipToDiffers(same), false);
        assert.doesNotMatch(buildSalesOrderFlowHtml({ so: same, company: {}, user: {} }), /Ship To:/);
    });

    it('8b. Tax Invoice / Estimate print paths read the document snapshots first', () => {
        const root = path.resolve(import.meta.dirname, '..', '..');
        const pdf = fs.readFileSync(path.join(root, 'backend/src/services/pdf.service.js'), 'utf8');
        assert.match(pdf, /inv\.billingAddressSnapshot\?\.formatted \|\| inv\.billingAddress/);
        assert.match(pdf, /inv\.shippingAddressSnapshot\?\.formatted \|\| inv\.shippingAddress/);
        const builtin = fs.readFileSync(path.join(root, 'src/features/sales/components/SalesInvoiceBuiltinPrint.jsx'), 'utf8');
        assert.match(builtin, /inv\.billingAddressSnapshot\?\.formatted \|\| inv\.billingAddress/);
        assert.match(builtin, /inv\.shippingAddressSnapshot\?\.formatted \|\| inv\.shippingAddress/);
    });
});
