/**
 * Tax Invoice create form — series dropdown: Estimate + Tax Invoice only.
 * Run: node --test backend/test/salesInvoiceFormSeriesFilter.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const formSrc = fs.readFileSync(
    path.join(__dirname, '../../src/features/sales/SalesInvoiceFormPage.jsx'),
    'utf8',
);

function isEstimateSeriesDoc(s) {
    return s?.isEstimate === true || s?.documentType === 'Estimate';
}
function isSeparateModuleSeriesDoc(s) {
    const dt = String(s?.documentType || '');
    return dt === 'Credit Note' || dt === 'Debit Note' || dt === 'Delivery Challan';
}
function isInvoiceFormEligibleSeries(s) {
    return !isSeparateModuleSeriesDoc(s);
}

const SAMPLE = [
    { _id: '1', seriesName: 'ESTIMATE', documentType: 'Estimate', isEstimate: true },
    { _id: '2', seriesName: 'JU/SALES', documentType: 'Tax Invoice', isEstimate: false },
    { _id: '3', seriesName: 'CREDIT NOTE', documentType: 'Credit Note', isEstimate: false },
    { _id: '4', seriesName: 'DEBIT NOTE', documentType: 'Debit Note', isEstimate: false },
    { _id: '5', seriesName: 'CHALLAN', documentType: 'Delivery Challan', isEstimate: false },
];

describe('Tax Invoice form series dropdown filter', () => {
    it('1. Dropdown eligibility includes ESTIMATE', () => {
        const list = SAMPLE.filter(isInvoiceFormEligibleSeries);
        assert.ok(list.some((s) => s.seriesName === 'ESTIMATE'));
    });

    it('2. Dropdown eligibility includes JU/SALES', () => {
        const list = SAMPLE.filter(isInvoiceFormEligibleSeries);
        assert.ok(list.some((s) => s.seriesName === 'JU/SALES'));
    });

    it('3. CREDIT NOTE is absent', () => {
        const list = SAMPLE.filter(isInvoiceFormEligibleSeries);
        assert.equal(list.some((s) => s.documentType === 'Credit Note'), false);
        assert.equal(list.some((s) => s.seriesName === 'CREDIT NOTE'), false);
    });

    it('4. Debit Note and Delivery Challan also absent', () => {
        const list = SAMPLE.filter(isInvoiceFormEligibleSeries);
        assert.equal(list.length, 2);
        assert.deepEqual(list.map((s) => s.seriesName).sort(), ['ESTIMATE', 'JU/SALES']);
    });

    it('5. Dedicated estimate form filter remains estimate-only', () => {
        const list = SAMPLE.filter(isEstimateSeriesDoc);
        assert.equal(list.length, 1);
        assert.equal(list[0].seriesName, 'ESTIMATE');
    });

    it('6. Form source wires eligible filter + intentional Estimate flags', () => {
        assert.match(formSrc, /all\.filter\(isInvoiceFormEligibleSeries\)/);
        assert.match(formSrc, /creatingEstimate \? 'estimate' : 'tax_invoice'/);
        assert.match(formSrc, /estimateOnly: creatingEstimate \? true : undefined/);
        assert.doesNotMatch(formSrc, /<option value="Credit Note">Credit Note<\/option>/);
    });

    it('7. Submit blocks separate-module series (Credit Note) on invoice form', () => {
        assert.match(
            formSrc,
            /isSeparateModuleSeriesDoc\(selectedSeries\)[\s\S]*?Credit Note uses its dedicated form/,
        );
    });
});
