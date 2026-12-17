/**
 * GST-safe Bill To / Ship To corrections (GSTR-1 POS, e-invoice BuyerDtls, Secondary shipping state).
 * Throw-away LOCAL database, dropped at the end.   Run: node --test backend/test/gstSafeShipTo.test.js
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import mongoose from 'mongoose';
import ExcelJS from 'exceljs';
import { tenantSchemaPlugin } from '../src/plugins/tenantSchema.plugin.js';

mongoose.plugin(tenantSchemaPlugin);

const U = await import('../src/utils/documentAddress.util.js');
const { companyScopeAls } = await import('../src/utils/companyScopeContext.js');
const { SalesInvoice } = await import('../src/models/salesInvoice.model.js');
const { generateGSTR1Excel } = await import('../src/services/gstr1.service.js');
const { buildEInvoicePayload } = await import('../src/services/gstReport.service.js');
const { mapInvoiceForEInvoice } = await import('../src/controllers/eInvoice.controller.js');

const TEST_DB = `jsk-test-gstship-${Date.now()}`;
const companyId = new mongoose.Types.ObjectId();
const company = { gstin: '27ABCDE1234F1Z5', companyName: 'JSK URJA', address: 'Plot 1', city: 'Pune', pincode: '411001' };
const ST = { MH: ['Maharashtra', '27'], GJ: ['Gujarat', '24'], TN: ['Tamil Nadu', '33'], KA: ['Karnataka', '29'] };
const gst = (code, tail = 'A') => `${code}AAAAA0000${tail}1Z5`;

// tax type as the Sales Invoice form derives it (SalesInvoiceFormPage.jsx L286-291) - NOT changed by this release
const formGstType = (state, code) => {
    const s = (state || '').trim().toLowerCase();
    return s === 'maharashtra' || (code || '').trim() === '27' ? 'CGST / SGST' : ((s || code) ? 'IGST' : 'CGST / SGST');
};

const SCENARIOS = [
    { n: 1, bill: 'MH', reg: true, ship: 'MH' },
    { n: 2, bill: 'MH', reg: true, ship: 'GJ' },
    { n: 3, bill: 'GJ', reg: true, ship: 'MH' },
    { n: 4, bill: 'GJ', reg: true, ship: 'TN' },
    { n: 5, bill: 'MH', reg: true, ship: 'KA' },
    { n: 6, bill: 'MH', reg: false, ship: 'GJ' },
];

function buildInvoice(s) {
    const [bn, bc] = ST[s.bill];
    const [sn, sc] = ST[s.ship];
    const master = {
        _id: new mongoose.Types.ObjectId(), company: 'CUST', address: 'Main Rd', city: 'BillCity', district: 'D', state: bn, pincode: '400001',
        gstNumber: s.reg ? gst(bc) : '',
    };
    const addr = U.resolveInvoiceAddresses({
        body: { shippingAddressSnapshot: { label: 'One-Time Address', address: 'Dock 1', city: 'ShipCity', state: sn, stateCode: sc, pincode: '390001' }, shippingAddressSource: 'OneTime' },
        customer: master,
    });
    const gstType = formGstType(bn, '');
    const taxable = 1000;
    return {
        companyId, invoiceNumber: `T/${s.n}`, invoiceDate: new Date('2026-12-05'), customerName: 'CUST', customerId: master._id,
        customerGstin: master.gstNumber, customerRegistrationType: s.reg ? 'Registered' : 'Consumer', gstApplicable: true, status: 'Posted',
        billingState: bn, billingStateCode: '', gstType,
        placeOfSupply: s.reg ? `${bc}-${bn}` : '', // server fills POS from GSTIN; blank for unregistered without default POS
        ...addr,
        items: [{ itemName: 'LED Driver', hsnCode: '8504', qty: 10, rate: 100, gstRate: 18, taxableAmount: taxable,
            cgstAmount: gstType === 'IGST' ? 0 : 90, sgstAmount: gstType === 'IGST' ? 0 : 90, igstAmount: gstType === 'IGST' ? 180 : 0 }],
        totalTaxableAmount: taxable, totalCgst: gstType === 'IGST' ? 0 : 90, totalSgst: gstType === 'IGST' ? 0 : 90, totalIgst: gstType === 'IGST' ? 180 : 0,
        grandTotal: 1180, roundedTotal: 1180,
    };
}

async function gstr1Rows() {
    const buf = await companyScopeAls.run({ companyId }, () => generateGSTR1Excel({ dateFrom: '2026-12-01', dateTo: '2026-12-31' }));
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(buf);
    const out = { b2b: {}, b2cs: [] };
    wb.getWorksheet('b2b').eachRow((r, i) => { if (i > 1) out.b2b[r.getCell(3).value] = { pos: r.getCell(6).value, rate: r.getCell(11).value, taxable: r.getCell(12).value }; });
    wb.getWorksheet('b2cs').eachRow((r, i) => { if (i > 1) out.b2cs.push({ pos: r.getCell(2).value, rate: r.getCell(4).value, taxable: r.getCell(5).value }); });
    return out;
}

describe('GST-safe Bill To / Ship To corrections', () => {
    before(async () => {
        assert.ok(TEST_DB.startsWith('jsk-test-'));
        await mongoose.connect(`mongodb://127.0.0.1:27017/${TEST_DB}`, { serverSelectionTimeoutMS: 10000 });
        await SalesInvoice.collection.insertMany(SCENARIOS.map(buildInvoice));
    });
    after(async () => {
        assert.ok(mongoose.connection.name.startsWith('jsk-test-gstship-'));
        await mongoose.connection.dropDatabase();
        await mongoose.disconnect();
    });

    it('1/2/3/4/5/6. GSTR-1 Place of Supply is Bill To / stored POS only - never Ship To; amounts and tax type untouched', async () => {
        const rows = await gstr1Rows();
        assert.equal(rows.b2b['T/1'].pos, '27-Maharashtra');
        assert.equal(rows.b2b['T/2'].pos, '27-Maharashtra', 'Bill MH / Ship GJ');
        assert.equal(rows.b2b['T/3'].pos, '24-Gujarat', 'Bill GJ / Ship MH');
        assert.equal(rows.b2b['T/4'].pos, '24-Gujarat', 'Bill GJ / Ship TN');
        assert.equal(rows.b2b['T/5'].pos, '27-Maharashtra', 'Bill MH / Ship KA');
        // unregistered, blank POS: previously "24-Maharashtra" (code from Ship To, name from Bill To)
        assert.deepEqual(rows.b2cs.map((r) => r.pos), ['27-Maharashtra']);
        assert.ok(!JSON.stringify(rows).includes('24-Maharashtra'));
        // amounts untouched
        for (const k of ['T/1', 'T/2', 'T/3', 'T/4', 'T/5']) { assert.equal(rows.b2b[k].taxable, 1000); assert.equal(rows.b2b[k].rate, 18); }
        assert.equal(rows.b2cs[0].taxable, 1000);
        // tax type unchanged by Ship To
        assert.deepEqual(SCENARIOS.map((s) => buildInvoice(s).gstType), ['CGST / SGST', 'CGST / SGST', 'IGST', 'IGST', 'CGST / SGST', 'CGST / SGST']);
    });

    it('GSTR-1 source no longer references Ship To fields', () => {
        const src = fs.readFileSync(path.resolve(import.meta.dirname, '../src/services/gstr1.service.js'), 'utf8');
        assert.doesNotMatch(src, /shippingStateCode|shippingState\b/);
    });

    it('3/4/5/6. e-invoice BuyerDtls is Bill To only (address, city, pin, state) - no Ship To mixing; structure valid', async () => {
        for (const s of SCENARIOS) {
            const inv = buildInvoice(s);
            const mapped = mapInvoiceForEInvoice(inv);
            const p = await buildEInvoicePayload(mapped, company);
            const b = p.BuyerDtls;
            const [bn, bc] = ST[s.bill];
            const label = `scenario ${s.n}`;
            assert.ok(!/ShipCity|Dock 1/.test(JSON.stringify(b)), `${label}: no Ship To text in BuyerDtls`);
            assert.equal(b.Loc, 'BillCity', label);
            assert.equal(b.Addr1, inv.billingAddressSnapshot.formatted, label);
            assert.notEqual(b.Pin, 390001, `${label}: Ship To pincode must not be used`);
            assert.equal(b.Pin, 400001, label);
            assert.match(String(b.Stcd), /^\d{2}$/, `${label}: Stcd is a 2-digit code`);
            assert.match(String(b.Pos), /^\d{2}$/, label);
            if (s.reg) {
                assert.equal(b.Gstin, gst(bc), label);
                assert.equal(b.Stcd, bc, `${label}: Stcd follows buyer GSTIN / bill-to state`);
                assert.equal(b.Pos, bc, label);
            } else {
                assert.equal(b.Gstin, 'URP', label);
                assert.equal(b.Stcd, '27', label);
            }
            // structural fields required by the notified schema (BuyerDtls / SellerDtls / DocDtls / ValDtls / ItemList)
            for (const k of ['Gstin', 'LglNm', 'Pos', 'Addr1', 'Loc', 'Pin', 'Stcd']) assert.ok(b[k] !== undefined && b[k] !== '', `${label}: BuyerDtls.${k}`);
            for (const k of ['Version', 'TranDtls', 'DocDtls', 'SellerDtls', 'BuyerDtls', 'ValDtls', 'ItemList']) assert.ok(p[k], `${label}: ${k}`);
            assert.equal(typeof b.Pin, 'number');
            assert.equal(p.ValDtls.TotInvVal, 1180, 'invoice value untouched');
            assert.equal(p.ValDtls.AssVal, 1000);
            // ShipDtls is an OPTIONAL addition and is deliberately not emitted in this release
            assert.equal(p.ShipDtls, undefined);
        }
        // Ship To state is still retained separately on the invoice
        const kaInv = buildInvoice(SCENARIOS[4]);
        assert.equal(kaInv.shippingState, 'Karnataka');
        assert.equal(kaInv.shippingStateCode, '29');
        assert.equal(kaInv.billingAddressSnapshot.state, 'Maharashtra');
    });

    it('e-invoice for an unregistered buyer uses a 2-digit state code even when POS is "24-Gujarat"', async () => {
        const p = await buildEInvoicePayload(mapInvoiceForEInvoice({ customerGstin: '', placeOfSupply: '24-Gujarat', items: [], invoiceNumber: 'X' }), company);
        assert.equal(p.BuyerDtls.Stcd, '24');
        assert.equal(p.BuyerDtls.Pos, '24');
        const p2 = await buildEInvoicePayload(mapInvoiceForEInvoice({ customerGstin: '', placeOfSupply: '', billingAddressSnapshot: { stateCode: '33', city: 'Chennai', pincode: '600001', formatted: 'A' }, items: [], invoiceNumber: 'Y' }), company);
        assert.equal(p2.BuyerDtls.Stcd, '33');
        assert.equal(p2.BuyerDtls.Loc, 'Chennai');
        assert.equal(p2.BuyerDtls.Pin, 600001);
    });

    it('7. Secondary / Factory Ship To without state is rejected server-side; with state + code it is stored; default resolution unchanged', () => {
        const cust = { _id: new mongoose.Types.ObjectId(), company: 'C', address: 'A', state: 'Maharashtra', additionalAddress: 'Plot 7, Vapi' };
        const sec = U.buildShippingOptions(cust).find((o) => o.key === 'secondary');
        assert.equal(sec.snapshot.state, '', 'free text has no state; nothing is guessed');
        for (const fn of [
            () => U.resolveSalesOrderAddresses({ body: { shippingAddressSnapshot: sec.snapshot, shippingAddressSource: 'Secondary' }, customer: cust }),
            () => U.resolveInvoiceAddresses({ body: { shippingAddressSnapshot: sec.snapshot, shippingAddressSource: 'Secondary' }, customer: cust }),
        ]) assert.throws(fn, (e) => e.statusCode === 400 && /Shipping State is required/.test(e.message));
        const ok = { ...sec.snapshot, state: 'Gujarat', stateCode: '24' };
        const so = U.resolveSalesOrderAddresses({ body: { shippingAddressSnapshot: ok, shippingAddressSource: 'Secondary' }, customer: cust });
        assert.equal(so.shippingAddressSnapshot.state, 'Gujarat');
        assert.equal(so.shippingAddressSnapshot.stateCode, '24');
        const inv = U.resolveInvoiceAddresses({ body: { shippingAddressSnapshot: ok, shippingAddressSource: 'Secondary' }, customer: cust });
        assert.equal(inv.shippingState, 'Gujarat');
        assert.equal(inv.shippingStateCode, '24');
        // Customer Master object is not touched
        assert.equal(cust.state, 'Maharashtra');
        assert.equal(Object.hasOwn(cust, 'shippingState'), false);
        // other sources (Billing / OneTime / Saved) are not blocked by this rule
        assert.doesNotThrow(() => U.resolveSalesOrderAddresses({ body: { shippingAddressSnapshot: { address: 'X' }, shippingAddressSource: 'OneTime' }, customer: cust }));
        assert.doesNotThrow(() => U.resolveSalesOrderAddresses({ body: {}, customer: cust }));
    });

    it('7b. forms block save until the Secondary shipping state is selected; cross-state note is informational only', () => {
        const root = path.resolve(import.meta.dirname, '..', '..', 'src', 'features', 'sales');
        const panel = fs.readFileSync(path.join(root, 'components/DocumentAddressPanel.jsx'), 'utf8');
        assert.match(panel, /Bill To and Ship To are in different states\. GST treatment remains based on the current Place of Supply rule\. Please verify the transaction type before final invoice creation\./);
        assert.match(panel, /STATE_GST_CODES\[st\]/);
        assert.doesNotMatch(panel, /gstType|placeOfSupply/);
        const soForm = fs.readFileSync(path.join(root, 'SalesOrderFormPage.jsx'), 'utf8');
        const siForm = fs.readFileSync(path.join(root, 'SalesInvoiceFormPage.jsx'), 'utf8');
        assert.match(soForm, /shippingStateRequired\(form\.shippingAddressSource, form\.shippingAddressSnapshot\)\) return toast\.error\(SHIPPING_STATE_MESSAGE\)/);
        assert.match(siForm, /shippingStateRequired\(form\.shippingAddressSource, form\.shippingAddressSnapshot\)\) \{[\s\S]*?return toast\.error\(SHIPPING_STATE_MESSAGE\)/);
    });
});
