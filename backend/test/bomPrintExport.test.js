/**
 * BOM print/PDF/Excel with/without amount — focused checks.
 * Run: node --test backend/test/bomPrintExport.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
    buildBomPrintHtml,
    paginateBomPrintItems,
    bomPrintHtmlContainsCostLeak,
} from '../src/templates/bomPrintHtml.js';
import {
    canViewBomCosting,
    resolveBomIncludeCost,
    stripBomCosting,
    preserveExistingBomCosting,
} from '../src/utils/bomCostingAccess.util.js';
import { resolveBomPdfExecutablePath } from '../src/utils/bomPdfLaunch.util.js';

const company = {
    companyName: 'JSK INNOVATIVE TECH. PVT. LTD.',
    address: 'Test Address',
    city: 'Surat',
    state: 'Gujarat',
    pincode: '395006',
    gstNumber: '24AAAAA0000A1Z5',
};

function makeBom(count, extras = {}) {
    return {
        bomNumber: 'BOM-TEST-001',
        version: 'V1',
        revisionDate: '2026-12-01',
        status: 'Approved',
        productionQuantity: 1,
        bomType: 'Production',
        sectionCount: extras.sectionCount || 1,
        finishedProductId: { itemName: 'JUMGT24N-DT-8', itemCode: 'JUMGT24N-DT-8', uom: 'NOS' },
        totalRawMaterialCost: 201.11,
        totalPointsLabourCost: 47.25,
        finalProductionCostPerUnit: 248.36,
        processes: { smtAssembly: true },
        remarks: extras.remarks || '',
        components: Array.from({ length: count }, (_, i) => ({
            itemCode: `I${String(i + 1).padStart(5, '0')}`,
            itemName: extras.long ? `LONG DESCRIPTION COMPONENT ${i + 1} WITH EXTRA DETAIL TEXT FOR WRAP` : `COMP ${i + 1}`,
            componentType: i % 2 ? 'SMD' : 'TH',
            quantity: 1,
            uom: 'NOS',
            rate: 1.25,
            totalCost: 1.25,
            points: 2,
            pointsLabourCost: 0.5,
            remarks: extras.long ? `D${100 + i},D${200 + i},D${300 + i},PCB-REF-${i + 1}` : `R${i + 1}`,
            sectionNo: extras.sectionCount > 1 ? ((i % extras.sectionCount) + 1) : 1,
            sectionName: extras.sectionCount > 1 ? `Board ${((i % extras.sectionCount) + 1)}` : 'Main BOM',
        })),
    };
}

describe('BOM print HTML formats', () => {
    it('with amount keeps stored costing values', () => {
        const html = buildBomPrintHtml(makeBom(3), company, { includeCost: true });
        assert.match(html, /COSTING BOM/);
        assert.match(html, /Material Cost/);
        assert.match(html, /201\.11/);
        assert.match(html, /248\.36/);
        assert.match(html, /1\.25/);
    });

    it('without amount omits monetary columns and summaries', () => {
        const html = buildBomPrintHtml(makeBom(3), company, { includeCost: false });
        assert.match(html, /PRODUCTION BOM/);
        assert.equal(bomPrintHtmlContainsCostLeak(html), false);
        assert.doesNotMatch(html, /201\.11/);
        assert.doesNotMatch(html, /248\.36/);
        assert.doesNotMatch(html, />1\.25</);
        assert.doesNotMatch(html, /<th>Rate<\/th>/);
        assert.doesNotMatch(html, /<th>Labour<\/th>/);
        assert.match(html, /Item Description/);
        assert.match(html, /Remarks \/ PCB Ref/);
    });

    it('paginates 46 items onto two pages for both formats', () => {
        const items = makeBom(46).components;
        assert.equal(paginateBomPrintItems(items, true).length, 2);
        assert.equal(paginateBomPrintItems(items, false).length, 2);
        const html = buildBomPrintHtml(makeBom(46), company, { includeCost: false });
        assert.match(html, /Page 1 of 2/);
        assert.match(html, /Page 2 of 2/);
    });

    it('repeats identity on later pages and keeps summary with last page', () => {
        const html = buildBomPrintHtml(makeBom(46), company, { includeCost: true });
        assert.equal((html.match(/BILL OF MATERIAL/g) || []).length, 2);
        assert.match(html, /Final Unit Cost/);
        assert.match(html, /Prepared By/);
    });

    it('handles 1, 10, 30 and 100 components plus long remarks', () => {
        for (const n of [1, 10, 30, 100]) {
            const pages = paginateBomPrintItems(makeBom(n).components, false);
            assert.ok(pages.length >= 1);
            assert.equal(pages.reduce((s, p) => s + p.length, 0), n);
        }
        const longPages = paginateBomPrintItems(makeBom(30, { long: true }).components, true);
        assert.ok(longPages.length >= 1);
        const multi = buildBomPrintHtml(makeBom(12, { sectionCount: 2 }), company, { includeCost: false });
        assert.match(multi, /Section 1/);
        assert.match(multi, /Section 2/);
    });
});

describe('BOM costing permission helpers', () => {
    it('allows admin/superadmin and explicit view_costing only', () => {
        assert.equal(canViewBomCosting({ roleName: 'superadmin' }), true);
        assert.equal(canViewBomCosting({ roleName: 'admin' }), true);
        assert.equal(canViewBomCosting({ roleName: 'staff', role: { permissions: { inventory: { bom: { view: true } } } } }), false);
        assert.equal(canViewBomCosting({
            roleName: 'staff',
            additionalPermissions: { inventory: { bom: { view_costing: true } } },
        }), true);
    });

    it('downgrades includeCost when the user cannot view costing', () => {
        const staff = { roleName: 'staff', role: { permissions: { inventory: { bom: { view: true, print: true } } } } };
        assert.equal(resolveBomIncludeCost(staff, 'true'), false);
        assert.equal(resolveBomIncludeCost({ roleName: 'admin' }, 'true'), true);
        assert.equal(resolveBomIncludeCost({ roleName: 'admin' }, 'false'), false);
    });

    it('strips costing fields and preserves stored rates on unauthorized save', () => {
        const stripped = stripBomCosting(makeBom(1));
        assert.equal(stripped.finalProductionCostPerUnit, undefined);
        assert.equal(stripped.components[0].rate, undefined);
        assert.equal(stripped.components[0].totalCost, undefined);
        const preserved = preserveExistingBomCosting(makeBom(1), {
            components: [{ itemId: 'abc', quantity: 4, rate: 0, totalCost: 0, pointsLabourCost: 0 }],
        });
        assert.equal(preserved.components[0].rate, 1.25);
        assert.equal(preserved.components[0].quantity, 4);
    });
});

describe('BOM PDF Chrome resolver', () => {
    it('finds a usable Chrome/Edge executable on this machine', () => {
        const exe = resolveBomPdfExecutablePath();
        assert.ok(exe, 'expected a Chrome executable path');
    });
});
