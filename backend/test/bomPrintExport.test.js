/**
 * BOM print/PDF/Excel with/without amount — focused checks.
 * Run: node --test backend/test/bomPrintExport.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
    buildBomPrintHtml,
    paginateBomBlocks,
    bomPrintHtmlContainsCostLeak,
} from '../src/templates/bomPrintHtml.js';
import {
    normalizeBomSectionsForRead,
    resolveBomBoardSelection,
    filterBomForBoard,
    bomOutputFileName,
    sanitizeFileNamePart,
} from '../src/utils/bomSection.utils.js';
import {
    canViewBomCosting,
    resolveBomIncludeCost,
    stripBomCosting,
    preserveExistingBomCosting,
} from '../src/utils/bomCostingAccess.util.js';
import { resolveBomPdfExecutablePath, describeBomPdfFailure, getBomPdfLaunchOptions } from '../src/utils/bomPdfLaunch.util.js';
import { createRequire } from 'node:module';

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

    it('keeps the costing summary and signatures in the closing block', () => {
        const html = buildBomPrintHtml(makeBom(46), company, { includeCost: true });
        assert.match(html, /Final Unit Cost/);
        assert.match(html, /Prepared By/);
        assert.match(html, /Production Head/);
        assert.match(html, /Authorized By/);
        assert.match(html, /Page \{\{PAGE\}\} of \{\{PAGES\}\}/);
    });

    it('renders dynamic section headings from stored section names', () => {
        const multi = buildBomPrintHtml(normalizeBomSectionsForRead(makeBom(12, { sectionCount: 3 })), company, { includeCost: false });
        assert.match(multi, /data-kind="sec" data-sec="1" class="sec"><td colspan="8">SECTION 1 — /);
        assert.match(multi, /data-kind="sec" data-sec="2" class="sec"><td colspan="8">SECTION 2 — /);
        assert.match(multi, /data-kind="sec" data-sec="3" class="sec"><td colspan="8">SECTION 3 — /);
        assert.equal(bomPrintHtmlContainsCostLeak(multi), false);
    });
});

describe('BOM height-based pagination', () => {
    const layout = { firstAvail: 200, nextAvail: 240, contNoteH: 4, closeH: 40, contSecH: 6, tailRows: 3, continuedSections: true };
    const rows = (n, h = 5, sec = '1') => Array.from({ length: n }, () => ({ kind: 'row', sec, h }));
    const flat = (pages) => pages.flat().filter((x) => x.kind === 'row').map((x) => x.index);

    it('places every row exactly once, in order, for 1/10/25/40/46/60/100 rows', () => {
        for (const n of [1, 10, 25, 40, 46, 60, 100]) {
            const blocks = rows(n);
            const pages = paginateBomBlocks(blocks, layout);
            assert.deepEqual(flat(pages), blocks.map((_, i) => i), `rows=${n}`);
            assert.ok(pages.every((p) => p.some((x) => x.kind === 'row')), `no empty pages for ${n}`);
        }
    });

    it('never exceeds the available height on any page', () => {
        const blocks = [...rows(30, 5, '1'), ...rows(30, 9, '1')];
        const pages = paginateBomBlocks(blocks, layout);
        pages.forEach((p, i) => {
            const used = p.reduce((s, x) => s + (x.kind === 'cont' ? layout.contSecH : blocks[x.index].h), 0);
            const last = i === pages.length - 1;
            const cap = (i === 0 ? layout.firstAvail : layout.nextAvail) - (last ? layout.closeH : layout.contNoteH);
            assert.ok(used <= cap + 0.001, `page ${i + 1} used ${used} > ${cap}`);
        });
    });

    it('moves an orphan section heading to the next page with its first row', () => {
        const blocks = [...rows(39, 5, '1'), { kind: 'sec', sec: '2', h: 6 }, ...rows(10, 5, '2')];
        const pages = paginateBomBlocks(blocks, layout);
        pages.forEach((p) => {
            const lastItem = p[p.length - 1];
            assert.notEqual(lastItem.kind, 'sec');
        });
    });

    it('repeats the section heading when a section continues on the next page', () => {
        const blocks = [{ kind: 'sec', sec: '1', h: 6 }, ...rows(60, 5, '1')];
        const pages = paginateBomBlocks(blocks, layout);
        assert.ok(pages.length >= 2);
        assert.equal(pages[1][0].kind, 'cont');
        assert.equal(pages[1][0].sec, '1');
    });

    it('lets the next section continue on the same page when space remains', () => {
        const blocks = [{ kind: 'sec', sec: '1', h: 6 }, ...rows(5, 5, '1'), { kind: 'sec', sec: '2', h: 6 }, ...rows(5, 5, '2')];
        const pages = paginateBomBlocks(blocks, layout);
        assert.equal(pages.length, 1);
    });

    it('keeps the last rows with the closing block (no signature-only page)', () => {
        const blocks = rows(32);
        const pages = paginateBomBlocks(blocks, layout);
        const lastPageRows = pages[pages.length - 1].filter((x) => x.kind === 'row').length;
        assert.ok(lastPageRows >= 3, `last page has ${lastPageRows} rows`);
    });
});

describe('BOM board selection (output only)', () => {
    const bom = normalizeBomSectionsForRead({
        ...makeBom(9, { sectionCount: 3 }),
        sections: [
            { sectionNo: 1, sectionName: 'POWER SIDE' },
            { sectionNo: 2, sectionName: 'DAUGHTER BOARD' },
            { sectionNo: 3, sectionName: 'LED / DRIVER' },
        ],
    });

    it('defaults to all boards and lists every section dynamically', () => {
        const sel = resolveBomBoardSelection(bom, undefined);
        assert.equal(sel.mode, 'all');
        assert.equal(sel.boards.length, 3);
        assert.equal(sel.label, 'All Boards — Complete BOM');
        assert.equal(filterBomForBoard(bom, sel).components.length, 9);
    });

    it('filters a single board by sectionNo without touching the source BOM', () => {
        const sel = resolveBomBoardSelection(bom, '2');
        const scoped = filterBomForBoard(bom, sel);
        assert.equal(sel.label, '2. DAUGHTER BOARD');
        assert.ok(scoped.components.every((c) => c.sectionNo === 2));
        assert.equal(bom.components.length, 9);
    });

    it('rejects unknown boards and ignores board for single-section BOMs', () => {
        assert.throws(() => resolveBomBoardSelection(bom, '7'), /Unknown board/);
        assert.throws(() => resolveBomBoardSelection(bom, '1abc'), /Unknown board/);
        const single = resolveBomBoardSelection(normalizeBomSectionsForRead(makeBom(3)), '2');
        assert.equal(single.mode, 'all');
        assert.equal(single.label, 'Complete BOM');
    });

    it('builds sanitized dynamic filenames', () => {
        const all = resolveBomBoardSelection({ ...bom, bomNumber: 'JUDCTD20N-NEW' }, 'all');
        assert.equal(bomOutputFileName('JUDCTD20N-NEW', all, false, 'pdf'), 'JUDCTD20N-NEW-ALL-BOARDS-PRODUCTION.pdf');
        assert.equal(bomOutputFileName('JUDCTD20N-NEW', resolveBomBoardSelection(bom, '1'), false, 'pdf'), 'JUDCTD20N-NEW-POWER-SIDE-PRODUCTION.pdf');
        assert.equal(bomOutputFileName('JUDCTD20N-NEW', resolveBomBoardSelection(bom, '1'), true, 'pdf'), 'JUDCTD20N-NEW-POWER-SIDE-COSTING.pdf');
        assert.equal(bomOutputFileName('JUBLE20N_45V/500MA', resolveBomBoardSelection(bom, '3'), false, 'xlsx'), 'JUBLE20N_45V-500MA-LED-DRIVER-PRODUCTION.xlsx');
        assert.equal(sanitizeFileNamePart('a:b*c?"d<e>f|g'), 'A-B-C-D-E-F-G');
    });

    it('single-board costing shows board totals, not finished-product cost', () => {
        const sel = resolveBomBoardSelection(bom, '1');
        const html = buildBomPrintHtml(filterBomForBoard(bom, sel), company, { includeCost: true, selection: sel });
        assert.match(html, /Board Total Cost \(Material \+ Labour\)/);
        assert.doesNotMatch(html, /Final Unit Cost/);
        assert.match(html, /not the finished-product cost/);
    });

    it('all-boards costing shows board breakup, combined and final unit cost', () => {
        const sel = resolveBomBoardSelection(bom, 'all');
        const html = buildBomPrintHtml(bom, company, { includeCost: true, selection: sel });
        assert.match(html, /Combined \(All Boards\)/);
        assert.match(html, /Final Unit Cost \(Finished Product\)/);
    });

    it('production output for a single board stays free of financial data', () => {
        const sel = resolveBomBoardSelection(bom, '2');
        const html = buildBomPrintHtml(stripBomCosting(filterBomForBoard(bom, sel)), company, { includeCost: false, selection: sel });
        assert.equal(bomPrintHtmlContainsCostLeak(html), false);
        assert.doesNotMatch(html, />\s*(?:₹\s*)?(?:1\.25|0\.50)\s*</);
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

    it('explicit user deny overrides a role grant (frontend must follow costingAccess)', () => {
        const roleGrant = { permissions: { inventory: { bom: { view: true, view_costing: true } } } };
        assert.equal(canViewBomCosting({ roleName: 'staff', role: roleGrant }), true);
        assert.equal(canViewBomCosting({
            roleName: 'staff',
            role: roleGrant,
            additionalPermissions: { inventory: { bom: { view_costing: false } } },
        }), false);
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

    it('launch options keep sandbox flags and avoid /dev/shm exhaustion', () => {
        const { args } = getBomPdfLaunchOptions();
        for (const flag of ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage']) assert.ok(args.includes(flag), flag);
    });

    it('maps internal failures to safe messages without internal detail', () => {
        const cases = [
            ['Could not find Chrome (ver. 144.0.7559.96). This can occur if ... cache path is incorrectly configured (which is: /opt/render/.cache/puppeteer).', 503, /not installed on the server/],
            ['Failed to launch the browser process! /opt/x/chrome: error while loading shared libraries: libnss3.so', 503, /could not start/],
            ['Protocol error (Page.printToPDF): Target closed', 503, /stopped unexpectedly/],
            ['Waiting failed: 20000ms exceeded', 504, /took too long/],
            ['Production BOM output blocked: financial data detected in document', 500, /confidentiality check/],
            ['BOM PDF layout check failed (overflow=1, rows=27/28)', 500, /layout validation failed/],
            ['something unexpected at /srv/app/x.js:12', 500, /Unable to generate the BOM PDF/],
        ];
        for (const [msg, status, re] of cases) {
            const out = describeBomPdfFailure(new Error(msg));
            assert.equal(out.status, status, msg);
            assert.match(out.message, re);
            assert.doesNotMatch(out.message, /\/opt\/|\/srv\/|libnss|ver\. \d|overflow=|rows=/);
        }
    });
});

describe('Render Chrome provisioning config (/.puppeteerrc.cjs)', () => {
    const require = createRequire(import.meta.url);
    const rcPath = require.resolve('../../.puppeteerrc.cjs');
    const load = (env) => {
        const saved = { RENDER: process.env.RENDER, RENDER_SERVICE_ID: process.env.RENDER_SERVICE_ID };
        delete process.env.RENDER; delete process.env.RENDER_SERVICE_ID;
        Object.assign(process.env, env);
        delete require.cache[rcPath];
        try { return require(rcPath); } finally {
            for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
            delete require.cache[rcPath];
        }
    };

    it('is a no-op off Render (localhost keeps Puppeteer defaults)', () => {
        assert.deepEqual(load({}), {});
    });

    it('on Render caches Chrome inside the project and skips the unused headless shell', () => {
        const cfg = load({ RENDER: 'true' });
        assert.match(cfg.cacheDirectory.replace(/\\/g, '/'), /\/\.cache\/puppeteer$/);
        assert.ok(cfg.cacheDirectory.startsWith(rcPath.replace(/[\\/]\.puppeteerrc\.cjs$/, '')), 'cache must live inside the project');
        assert.equal(cfg['chrome-headless-shell'].skipDownload, true);
        assert.equal(cfg.chrome, undefined, 'full Chrome must still be downloaded');
    });
});
