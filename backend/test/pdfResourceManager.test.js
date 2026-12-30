/**
 * PDF resource manager: queue, busy response, timeout, Chrome cleanup and recovery.
 * Run: node --test backend/test/pdfResourceManager.test.js
 */
import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
    runExclusivePdfJob,
    withPdfBrowser,
    PDF_BUSY_MESSAGE,
    PDF_TIMEOUT_MESSAGE,
    PDF_QUEUE_LIMIT,
    __pdfTestHooks as hooks,
} from '../src/utils/pdfResourceManager.js';
import { resolveBomPdfExecutablePath } from '../src/utils/bomPdfLaunch.util.js';

const srcDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '../src');
const delay = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

function pidAlive(pid) {
    try { process.kill(pid, 0); return true; } catch { return false; }
}
async function waitIdle(ms = 20000) {
    const end = Date.now() + ms;
    while (hooks.state().busy || hooks.state().waiting) {
        if (Date.now() > end) throw new Error('PDF slot never became idle');
        await delay(20);
    }
}
async function smallPdf(browser) {
    const page = await browser.newPage();
    await page.setContent('<html><body><p>ok</p></body></html>', { waitUntil: 'domcontentloaded' });
    return page.pdf({ format: 'A4' });
}

afterEach(async () => {
    hooks.setKillTree(null);
    await waitIdle();
});

describe('PDF queue', () => {
    it('runs only one job at a time, in order', async () => {
        let active = 0;
        let peak = 0;
        const results = await Promise.all([1, 2, 3].map((n) => runExclusivePdfJob(async () => {
            active += 1;
            peak = Math.max(peak, active);
            await delay(30);
            active -= 1;
            return n;
        })));
        assert.deepEqual(results, [1, 2, 3]);
        assert.equal(peak, 1);
    });

    it('allows exactly two waiters, then answers 429 busy', async () => {
        assert.equal(PDF_QUEUE_LIMIT, 2);
        let release;
        const gate = new Promise((resolve) => { release = resolve; });
        const jobs = [0, 1, 2].map(() => runExclusivePdfJob(() => gate));
        await assert.rejects(
            runExclusivePdfJob(async () => 'overflow'),
            (err) => err.statusCode === 429 && err.message === PDF_BUSY_MESSAGE,
        );
        release('done');
        assert.deepEqual(await Promise.all(jobs), ['done', 'done', 'done']);
    });

    it('a waiter that waits too long gets 429 and never runs', async () => {
        let release;
        const first = runExclusivePdfJob(() => new Promise((resolve) => { release = resolve; }));
        let ran = false;
        await assert.rejects(
            runExclusivePdfJob(async () => { ran = true; }, { queueWaitMs: 40 }),
            (err) => err.statusCode === 429,
        );
        release();
        await first;
        await delay(20);
        assert.equal(ran, false);
    });

    it('recovers after a failed job', async () => {
        await assert.rejects(runExclusivePdfJob(async () => { throw new Error('boom'); }), /boom/);
        assert.equal(await runExclusivePdfJob(async () => 'ok'), 'ok');
    });
});

describe('Chrome lifetime', { skip: !resolveBomPdfExecutablePath() && 'Chrome not available' }, () => {
    it('returns a Buffer and Chrome has exited before the slot frees', async () => {
        let pid;
        const pdf = await withPdfBrowser(async (browser) => {
            pid = browser.process().pid;
            return smallPdf(browser);
        });
        assert.ok(Buffer.isBuffer(pdf));
        assert.equal(pdf.subarray(0, 4).toString(), '%PDF');
        await waitIdle();
        assert.equal(pidAlive(pid), false);
    });

    it('timeout: 504, hung close is killed, next Chrome starts only after the old one exited', async () => {
        let oldPid;
        const slow = withPdfBrowser(async (browser) => {
            oldPid = browser.process().pid;
            browser.close = () => new Promise(() => {});
            await new Promise(() => {});
        }, { timeoutMs: 4000 });
        const next = withPdfBrowser(async (browser) => {
            assert.equal(pidAlive(oldPid), false, 'old Chrome still alive when next job started');
            return smallPdf(browser);
        });
        await assert.rejects(slow, (err) => err.statusCode === 504 && err.message === PDF_TIMEOUT_MESSAGE);
        assert.equal((await next).subarray(0, 4).toString(), '%PDF');
    });

    it('keeps the slot held while Chrome refuses to die', async () => {
        let proc;
        let allowKill = false;
        hooks.setKillTree((p) => { if (allowKill) hooks.defaultKillTree(p); });
        await assert.rejects(withPdfBrowser(async (browser) => {
            proc = browser.process();
            await new Promise(() => {});
        }, { timeoutMs: 4000 }), (err) => err.statusCode === 504);

        let started = false;
        const next = runExclusivePdfJob(async () => { started = true; });
        await delay(1500);
        assert.equal(pidAlive(proc.pid), true);
        assert.equal(started, false, 'slot was released while Chrome was still running');

        allowKill = true;
        await next;
        assert.equal(pidAlive(proc.pid), false);
    });

    it('timeout during launch leaves no Chrome behind', async () => {
        await assert.rejects(withPdfBrowser(smallPdf, { timeoutMs: 1 }), (err) => err.statusCode === 504);
        await waitIdle();
        const left = process._getActiveHandles()
            .filter((h) => (h?.spawnargs || []).some((a) => String(a).startsWith('--crm-pdf-job=')) && h.exitCode === null && h.signalCode === null);
        assert.equal(left.length, 0);
        assert.equal((await withPdfBrowser(smallPdf)).subarray(0, 4).toString(), '%PDF');
    });

    it('Chrome crash during a job rejects and the next job works', async () => {
        await assert.rejects(withPdfBrowser(async (browser) => {
            const page = await browser.newPage();
            hooks.defaultKillTree(browser.process());
            await page.evaluate(() => new Promise(() => {}));
        }));
        assert.equal((await withPdfBrowser(smallPdf)).subarray(0, 4).toString(), '%PDF');
    });
});

describe('PDF services use the shared manager', () => {
    const read = (f) => fs.readFileSync(path.join(srcDir, f), 'utf8');

    for (const f of ['services/pdf.service.js', 'services/report.service.js', 'services/stockReportExport.service.js']) {
        it(`${f} never launches Chrome directly`, () => {
            const src = read(f);
            assert.match(src, /withPdfBrowser\(/);
            assert.doesNotMatch(src, /puppeteer\.launch|from 'puppeteer'/);
        });
    }

    it('dashboard PDF failure still reaches the Excel fallback, busy and timeout do not', () => {
        const src = read('services/report.service.js');
        const fn = src.slice(src.indexOf('const generateDashboardListExport'));
        assert.match(fn, /return await withPdfBrowser\(/);
        assert.match(fn, /statusCode === 429 \|\| err\?\.statusCode === 504\) throw err/);
    });
});
