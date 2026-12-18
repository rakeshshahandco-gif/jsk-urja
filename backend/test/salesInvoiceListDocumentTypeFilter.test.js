/**
 * Sales Invoice list Document Type filter (view-only) — create-series protection intact.
 * Run: node --test backend/test/salesInvoiceListDocumentTypeFilter.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const frontendSrc = path.join(__dirname, '../../src');
const backendSrc = path.join(__dirname, '../src');
const readFe = (rel) => fs.readFileSync(path.join(frontendSrc, rel), 'utf8');
const readBe = (rel) => fs.readFileSync(path.join(backendSrc, rel), 'utf8');

describe('Sales Invoice list Document Type filter (listing only)', () => {
    it('1. List page exposes All / Tax Invoice / Estimate document-type filter', () => {
        const list = readFe('features/sales/SalesInvoiceListPage.jsx');
        assert.match(list, /Document Type: All/);
        assert.match(list, /Document Type: Tax Invoice/);
        assert.match(list, /Document Type: Estimate/);
        assert.match(list, /documentTypeFilter/);
        assert.match(list, /estimateOnly: useEstimateOnly \? 'true' : undefined/);
        assert.match(list, /excludeEstimates: useExcludeEstimates \? 'true' : undefined/);
        assert.match(list, /excludeNoteDocs/);
    });

    it('2. Series dropdown helpers keep Credit Note out of Sales Invoice list series', () => {
        const list = readFe('features/sales/SalesInvoiceListPage.jsx');
        assert.match(list, /isSeparateModuleSeries/);
        assert.match(list, /isTaxInvoiceSeries/);
        assert.match(list, /dt === 'Credit Note'/);
        assert.doesNotMatch(list, /<option[^>]*>\s*Document Type: Credit Note/);
        assert.doesNotMatch(list, /value="credit_note"/);
    });

    it('3. Dedicated /sales/estimates path still forces estimateOnly; menu/sidebar expose Estimates', () => {
        const list = readFe('features/sales/SalesInvoiceListPage.jsx');
        assert.match(list, /listMode === 'estimate'/);
        assert.match(list, /isEstimateList \|\| documentTypeFilter === 'estimate'/);
        const app = readFe('App.jsx');
        assert.match(app, /PATHS\.SALES\.ESTIMATES[\s\S]*?listMode="estimate"/);

        const menu = readFe('config/menu.config.js');
        assert.match(menu, /id:\s*'sales-estimates'/);
        assert.match(menu, /permission:\s*'sales\.internal_sales\.view'/);

        const forms = readFe('config/forms.config.js');
        assert.match(forms, /id:\s*'estimate'[\s\S]*?title:\s*'Estimates'/);
        assert.match(forms, /permission:\s*'sales\.internal_sales\.view'/);

        const sidebar = readFe('components/layout/Sidebar/SidebarItem.jsx');
        assert.match(sidebar, /item\.id === 'sales'/);
    });

    it('4. Backend list supports estimateOnly, excludeEstimates, excludeNoteDocs', () => {
        const ctrl = readBe('controllers/salesInvoice.controller.js');
        assert.match(ctrl, /estimateOnly === 'true'/);
        assert.match(ctrl, /excludeEstimates === 'true'/);
        assert.match(ctrl, /excludeNoteDocs === 'true'/);
        assert.match(ctrl, /documentType: \{ \$in: \['Credit Note', 'Debit Note', 'Delivery Challan'\] \}/);
    });

    it('5. Tax Invoice CREATE form shows Estimate + Tax Invoice; hides Credit Note / Debit / Challan', () => {
        const form = readFe('features/sales/SalesInvoiceFormPage.jsx');
        assert.match(form, /isSeparateModuleSeriesDoc/);
        assert.match(form, /isInvoiceFormEligibleSeries/);
        assert.match(form, /dt === 'Credit Note'/);
        assert.match(
            form,
            /isEstimateForm[\s\S]*?all\.filter\(isEstimateSeriesDoc\)[\s\S]*?all\.filter\(isInvoiceFormEligibleSeries\)/,
        );
        assert.doesNotMatch(form, /<option value="Credit Note">Credit Note<\/option>/);
        assert.match(form, /creatingEstimate \? 'estimate' : 'tax_invoice'/);
        assert.match(form, /estimateOnly: creatingEstimate \? true : undefined/);
    });
});
