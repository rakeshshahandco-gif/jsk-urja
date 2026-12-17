/**
 * (1) Printed State line = one state/code PAIR from ONE source.  (2) GSTR-1 Excel read-side Place of Supply fallback.
 * Throw-away LOCAL database for the GSTR-1 part (dropped at the end).
 * Run: node --test backend/test/printStatePairGstr1Pos.test.js
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import mongoose from 'mongoose';
import ExcelJS from 'exceljs';
import { tenantSchemaPlugin } from '../src/plugins/tenantSchema.plugin.js';

mongoose.plugin(tenantSchemaPlugin);

const B = await import('../src/utils/documentAddress.util.js');
const F = await import(pathToFileURL(path.resolve(import.meta.dirname, '../../src/features/sales/print/statePair.js')).href);
const { companyScopeAls } = await import('../src/utils/companyScopeContext.js');
const { SalesInvoice } = await import('../src/models/salesInvoice.model.js');
const { generateGSTR1Excel } = await import('../src/services/gstr1.service.js');

const root = path.resolve(import.meta.dirname, '..', '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');

const bill = (i) => [B.formatStatePair(B.billToStatePair(i)), F.formatStatePair(F.billToStatePair(i))];
const ship = (i) => [B.formatStatePair(B.shipToStatePair(i)), F.formatStatePair(F.shipToStatePair(i))];
const both = (pair, expected, msg) => { assert.equal(pair[0], expected, `backend: ${msg}`); assert.equal(pair[1], expected, `frontend: ${msg}`); };

describe('Print / PDF state + state-code pairing', () => {
    it('1. Bill To Gujarat + 24 -> "Gujarat (24)"', () => {
        both(bill({ billingState: 'Gujarat', billingStateCode: '24' }), 'Gujarat (24)', 'scalar pair');
        both(bill({ billingAddressSnapshot: { state: 'Gujarat', stateCode: '24' }, billingState: 'X', billingStateCode: '99' }), 'Gujarat (24)', 'snapshot wins');
    });

    it('2. Bill To Maharashtra + blank code -> "Maharashtra", never "()"', () => {
        both(bill({ billingState: 'Maharashtra', billingStateCode: '' }), 'Maharashtra', 'blank code');
        both(bill({ billingState: 'Maharashtra' }), 'Maharashtra', 'undefined code');
        // snapshot has the state but no code: do NOT borrow the scalar code from another source
        both(bill({ billingAddressSnapshot: { state: 'Maharashtra', stateCode: '' }, billingState: 'Maharashtra', billingStateCode: '27' }), 'Maharashtra', 'snapshot is the pair');
    });

    it('3. Ship To Gujarat + blank code -> "Gujarat" only, NOT "Gujarat (27)"', () => {
        const inv = { billingState: 'Maharashtra', billingStateCode: '27', shippingState: 'Gujarat', shippingStateCode: '' };
        both(ship(inv), 'Gujarat', 'scalar ship pair');
        both(ship({ ...inv, shippingAddressSnapshot: { state: 'Gujarat', stateCode: '' } }), 'Gujarat', 'snapshot ship pair');
    });

    it('4. Ship To Maharashtra + 27 -> "Maharashtra (27)"', () => {
        both(ship({ billingState: 'Gujarat', billingStateCode: '24', shippingAddressSnapshot: { state: 'Maharashtra', stateCode: '27' } }), 'Maharashtra (27)', 'snapshot');
        both(ship({ billingState: 'Gujarat', billingStateCode: '24', shippingState: 'Maharashtra', shippingStateCode: '27' }), 'Maharashtra (27)', 'scalar');
    });

    it('5. state and code are never taken from different sources (matrix)', () => {
        const cases = [
            { inv: { billingState: 'Gujarat', billingStateCode: '24', shippingState: 'Tamil Nadu', shippingStateCode: '' }, ship: 'Tamil Nadu', bill: 'Gujarat (24)' },
            { inv: { billingState: 'Gujarat', billingStateCode: '24', shippingState: '', shippingStateCode: '33' }, ship: '33', bill: 'Gujarat (24)' }, // code-only pair is printed alone, never joined to the Bill To name
            { inv: { billingState: 'Gujarat', billingStateCode: '24' }, ship: 'Gujarat (24)', bill: 'Gujarat (24)' }, // no ship data -> whole Bill To pair
            { inv: { billingAddressSnapshot: { state: 'Delhi', stateCode: '07' }, shippingAddressSnapshot: { state: 'Karnataka', stateCode: '' }, billingState: 'Delhi', billingStateCode: '', shippingState: 'Karnataka', shippingStateCode: '29' }, ship: 'Karnataka', bill: 'Delhi (07)' },
            { inv: {}, ship: '', bill: '' },
        ];
        for (const c of cases) {
            both(ship(c.inv), c.ship, `ship ${JSON.stringify(c.inv)}`);
            both(bill(c.inv), c.bill, `bill ${JSON.stringify(c.inv)}`);
            for (const out of [ship(c.inv)[0], bill(c.inv)[0]]) assert.doesNotMatch(out, /\(\s*\)/);
        }
    });

    it('PDF + on-screen print use the pair helpers; old mixed expressions are gone; no layout/CSS touched in those lines', () => {
        const pdf = read('backend/src/services/pdf.service.js');
        const ui = read('src/features/sales/components/SalesInvoiceBuiltinPrint.jsx');
        assert.match(pdf, /<div><strong>State:<\/strong> \$\{formatStatePair\(billToStatePair\(inv\)\)\}<\/div>/);
        assert.match(pdf, /<div><strong>State:<\/strong> \$\{formatStatePair\(shipToStatePair\(inv\)\)\}<\/div>/);
        assert.match(ui, /<div><strong>State:<\/strong> \{formatStatePair\(billToStatePair\(inv\)\)\}<\/div>/);
        assert.match(ui, /<div><strong>State:<\/strong> \{formatStatePair\(shipToStatePair\(inv\)\)\}<\/div>/);
        for (const src of [pdf, ui]) {
            assert.doesNotMatch(src, /shippingState \|\| (inv\.)?billingState/);
            assert.doesNotMatch(src, /\(\$\{inv\.billingStateCode\}\)|\(\{inv\.billingStateCode\}\)/);
        }
    });
});

describe('WYSIWYG print preview uses the same pair helper', () => {
    it('PrintFormatWysiwygEditor Bill To / Ship To State lines reuse statePair.js (no duplicated logic, no mixed expressions)', () => {
        const ed = read('src/features/settings/components/PrintFormatWysiwygEditor.jsx');
        assert.match(ed, /import \{ billToStatePair, shipToStatePair, formatStatePair \} from '@\/features\/sales\/print\/statePair';/);
        assert.match(ed, /State: \{formatStatePair\(billToStatePair\(doc\)\)\}/);
        assert.match(ed, /State: \{formatStatePair\(shipToStatePair\(doc\)\)\}/);
        assert.doesNotMatch(ed, /doc\.shippingState \|\| doc\.billingState/);
        assert.doesNotMatch(ed, /\(\{doc\.billingStateCode\}\)/);
        assert.doesNotMatch(ed, /const (billToStatePair|shipToStatePair|formatStatePair)/);
        // the helper itself: Gujarat+24 / Gujarat+blank (Bill To code 27 must NOT leak into Ship To)
        const doc = { billingState: 'Maharashtra', billingStateCode: '27', shippingState: 'Gujarat', shippingStateCode: '24' };
        assert.equal(F.formatStatePair(F.shipToStatePair(doc)), 'Gujarat (24)');
        assert.equal(F.formatStatePair(F.shipToStatePair({ ...doc, shippingStateCode: '' })), 'Gujarat');
    });
});

describe('GSTR-1 Excel read-side Place of Supply fallback', () => {
    const TEST_DB = `jsk-test-gstr1pos-${Date.now()}`;
    const companyId = new mongoose.Types.ObjectId();
    let seq = 0;
    const mk = (over) => {
        seq += 1;
        const igst = over.gstType === 'IGST';
        return {
            companyId, invoiceNumber: `P/${seq}`, invoiceDate: new Date('2026-12-05'), customerName: over.customerName || 'CUST', customerGstin: '',
            customerRegistrationType: 'Consumer', gstApplicable: true, status: 'Posted', placeOfSupply: '', billingStateCode: '',
            items: [{ itemName: 'LED Driver', hsnCode: '8504', qty: 10, rate: 100, gstRate: 18, taxableAmount: 1000,
                cgstAmount: igst ? 0 : 90, sgstAmount: igst ? 0 : 90, igstAmount: igst ? 180 : 0 }],
            totalTaxableAmount: 1000, totalCgst: igst ? 0 : 90, totalSgst: igst ? 0 : 90, totalIgst: igst ? 180 : 0, grandTotal: 1180, roundedTotal: 1180,
            ...over,
        };
    };
    const docs = [
        mk({ invoiceNumber: 'U-GJ', billingState: 'GUJARAT ', gstType: 'IGST' }),          // upper-case + trailing space
        mk({ invoiceNumber: 'U-DL', billingState: 'Delhi', gstType: 'IGST' }),
        mk({ invoiceNumber: 'U-TG', billingState: '  telangana', gstType: 'IGST' }),
        mk({ invoiceNumber: 'U-MH', billingState: 'Maharashtra', gstType: 'CGST / SGST' }),
        mk({ invoiceNumber: 'U-XX', billingState: 'Atlantis', gstType: 'IGST' }),          // unknown -> legacy 27 fallback
        mk({ invoiceNumber: 'U-JK', billingState: 'Jammu & Kashmir', gstType: 'IGST' }),
        mk({ invoiceNumber: 'R-GJ', billingState: 'Gujarat', gstType: 'IGST', customerGstin: '24AAAAA0000A1Z5', customerRegistrationType: 'Registered' }), // GSTIN wins
        mk({ invoiceNumber: 'S-POS', billingState: 'Delhi', gstType: 'IGST', placeOfSupply: '07-Delhi' }),                                           // stored POS wins
    ];
    let before1;

    before(async () => {
        await mongoose.connect(`mongodb://127.0.0.1:27017/${TEST_DB}`, { serverSelectionTimeoutMS: 10000 });
        await SalesInvoice.collection.insertMany(docs.map((d) => ({ ...d, _id: new mongoose.Types.ObjectId() })));
        before1 = JSON.stringify(await SalesInvoice.collection.find({}).sort({ invoiceNumber: 1 }).toArray());
    });
    after(async () => {
        assert.ok(mongoose.connection.name.startsWith('jsk-test-gstr1pos-'));
        await mongoose.connection.dropDatabase();
        await mongoose.disconnect();
    });

    it('6-11. unregistered blank-POS invoices derive the POS code from the Bill To state NAME; nothing else changes', async () => {
        const buf = await companyScopeAls.run({ companyId }, () => generateGSTR1Excel({ dateFrom: '2026-12-01', dateTo: '2026-12-31' }));
        const wb = new ExcelJS.Workbook();
        await wb.xlsx.load(buf);
        const b2cs = [];
        wb.getWorksheet('b2cs').eachRow((r, i) => { if (i > 1) b2cs.push({ pos: r.getCell(2).value, rate: r.getCell(4).value, taxable: r.getCell(5).value }); });
        const b2b = {};
        wb.getWorksheet('b2b').eachRow((r, i) => { if (i > 1) b2b[r.getCell(3).value] = { pos: r.getCell(6).value, taxable: r.getCell(12).value }; });

        const byPos = Object.fromEntries(b2cs.map((r) => [r.pos, r]));
        assert.ok(byPos['24-Gujarat'], '6. Gujarat -> 24-Gujarat (case + whitespace insensitive)');
        assert.ok(byPos['07-Delhi'], '7. Delhi -> 07-Delhi (stored POS invoice S-POS is aggregated under the same key)');
        assert.ok(byPos['36-Telangana'], '8. Telangana -> 36-Telangana');
        assert.ok(byPos['27-Maharashtra'], '9. Maharashtra stays 27-Maharashtra');
        assert.ok(byPos['27-Atlantis'], '10. unmapped state keeps the legacy fallback (27-<name>)');
        assert.ok(byPos['01-Jammu and Kashmir'], '& normalised to "and"');
        assert.ok(!Object.keys(byPos).some((k) => /^27-(Gujarat|GUJARAT|Delhi|Telangana|telangana)/i.test(k)), 'no more 27-Gujarat / 27-Delhi / 27-Telangana');
        assert.equal(b2b['R-GJ'].pos, '24-Gujarat', 'registered customer still uses GSTIN prefix');
        // 11. values untouched: every group keeps the taxable value, rate stays 18
        assert.equal(byPos['24-Gujarat'].taxable, 1000);
        assert.equal(byPos['07-Delhi'].taxable, 2000);
        assert.equal(byPos['36-Telangana'].taxable, 1000);
        assert.equal(byPos['27-Maharashtra'].taxable, 1000);
        for (const r of b2cs) assert.equal(r.rate, 18);
        // read-side only: stored invoices (POS, gstType, amounts) are byte-identical afterwards
        assert.equal(JSON.stringify(await SalesInvoice.collection.find({}).sort({ invoiceNumber: 1 }).toArray()), before1);
    });
});
