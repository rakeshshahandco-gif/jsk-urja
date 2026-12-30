/**
 * Common Chromium PDF resource manager.
 *
 * - One Chrome at a time, at most PDF_QUEUE_LIMIT waiting requests, then a friendly 429.
 * - Chrome is launched per job and closed afterwards; no idle Chrome is kept.
 * - The slot is released only after the job's Chrome process has actually exited, so a
 *   timed-out or hung Chrome can never overlap with the next one.
 */
import crypto from 'crypto';
import { execFile } from 'child_process';
import puppeteer from 'puppeteer';
import logger from './logger.js';
import { getBomPdfLaunchOptions } from './bomPdfLaunch.util.js';

const envMs = (name, fallback) => (Number(process.env[name]) > 0 ? Number(process.env[name]) : fallback);

export const PDF_BUSY_MESSAGE = 'Another PDF is being generated. Please try again in a moment.';
export const PDF_TIMEOUT_MESSAGE = 'PDF generation timed out. Please try again.';
export const PDF_QUEUE_LIMIT = 2;
export const PDF_JOB_TIMEOUT_MS = envMs('PDF_JOB_TIMEOUT_MS', 180000);
export const PDF_QUEUE_WAIT_MS = envMs('PDF_QUEUE_WAIT_MS', 120000);

const LAUNCH_TIMEOUT_MS = 30000;
const CLOSE_TIMEOUT_MS = 5000;
const KILL_RETRY_MS = 5000;
/** Puppeteer may keep a failed launch alive for 5s before killing it. */
const UNKNOWN_PROCESS_GRACE_MS = 7000;

let busy = false;
const waiting = [];

function pdfError(message, statusCode) {
    const err = new Error(message);
    err.statusCode = statusCode;
    return err;
}

/** Puppeteer 24 returns Uint8Array; Express would JSON-serialize that unless it is a Buffer. */
function normalizePdfResult(result) {
    if (!result || Buffer.isBuffer(result)) return result;
    if (result instanceof Uint8Array) return Buffer.from(result);
    if (result.buffer instanceof Uint8Array && !Buffer.isBuffer(result.buffer)) {
        return { ...result, buffer: Buffer.from(result.buffer) };
    }
    return result;
}

// ─── Slot queue ──────────────────────────────────────────────────────────────

function pump() {
    if (busy) return;
    const next = waiting.shift();
    if (!next) return;
    clearTimeout(next.waitTimer);
    busy = true;
    // run() settles the caller itself and resolves only when the slot may be reused.
    Promise.resolve()
        .then(() => next.run(next.resolve, next.reject))
        .catch((err) => next.reject(err))
        .finally(() => {
            busy = false;
            pump();
        });
}

function enqueue(run, waitMs = PDF_QUEUE_WAIT_MS) {
    if (busy && waiting.length >= PDF_QUEUE_LIMIT) {
        return Promise.reject(pdfError(PDF_BUSY_MESSAGE, 429));
    }
    return new Promise((resolve, reject) => {
        const entry = { run, resolve, reject, waitTimer: null };
        entry.waitTimer = setTimeout(() => {
            const i = waiting.indexOf(entry);
            if (i < 0) return;
            waiting.splice(i, 1);
            reject(pdfError(PDF_BUSY_MESSAGE, 429));
        }, waitMs);
        waiting.push(entry);
        pump();
    });
}

/** Serialize heavy PDF work: one active job and at most PDF_QUEUE_LIMIT waiters. */
export function runExclusivePdfJob(task, { queueWaitMs } = {}) {
    return enqueue(async (resolve, reject) => {
        try {
            resolve(await task());
        } catch (err) {
            reject(err);
        }
    }, queueWaitMs);
}

// ─── Chrome process lifetime ─────────────────────────────────────────────────

const isRunning = (proc) => !!proc && !!proc.pid && proc.exitCode === null && proc.signalCode === null;

/** Find this job's Chrome even when puppeteer.launch() has not returned (or failed). */
function findProcessByMarker(marker) {
    if (typeof process._getActiveHandles !== 'function') return null;
    return process._getActiveHandles()
        .find((h) => Array.isArray(h?.spawnargs) && h.spawnargs.includes(marker)) || null;
}

function defaultKillTree(proc) {
    if (!proc?.pid) return;
    if (process.platform === 'win32') {
        execFile('taskkill', ['/pid', String(proc.pid), '/T', '/F'], () => {
            if (isRunning(proc)) proc.kill('SIGKILL');
        });
        return;
    }
    try {
        process.kill(-proc.pid, 'SIGKILL'); // Puppeteer starts Chrome as its own process group.
    } catch {
        try { proc.kill('SIGKILL'); } catch { /* already gone */ }
    }
}

let killTree = defaultKillTree;

function waitForExit(proc, ms) {
    if (!isRunning(proc)) return Promise.resolve(true);
    return new Promise((resolve) => {
        const done = () => { clearTimeout(timer); resolve(true); };
        const timer = setTimeout(() => {
            proc.off('exit', done);
            resolve(!isRunning(proc));
        }, ms);
        proc.once('exit', done);
    });
}

/** Resolves only when the job's Chrome has exited. Never rejects. */
async function ensureChromeGone({ browser, marker, graceful }) {
    const proc = browser?.process?.() || findProcessByMarker(marker);

    if (browser && graceful) {
        let timer;
        await Promise.race([
            Promise.resolve().then(() => browser.close()).catch(() => {}),
            new Promise((resolve) => { timer = setTimeout(resolve, CLOSE_TIMEOUT_MS); }),
        ]);
        clearTimeout(timer);
    }

    if (!proc) {
        if (!browser && typeof process._getActiveHandles !== 'function') {
            await new Promise((resolve) => { setTimeout(resolve, UNKNOWN_PROCESS_GRACE_MS); });
        }
        return;
    }

    let attempts = 0;
    while (isRunning(proc)) {
        attempts += 1;
        if (attempts > 1) logger.error(`[PDF] Chrome pid ${proc.pid} still running after kill attempt ${attempts - 1}; PDF slot stays held`);
        killTree(proc);
        await waitForExit(proc, KILL_RETRY_MS);
    }
    // Sweep renderer/GPU helpers left in the same process group.
    if (process.platform !== 'win32') {
        try { process.kill(-proc.pid, 'SIGKILL'); } catch { /* group already empty */ }
    }
}

/**
 * Run work(browser) with an exclusive Chrome. The time limit covers launch and work.
 * The caller gets its result or error immediately; the slot frees once Chrome is gone.
 */
export function withPdfBrowser(work, { timeoutMs, queueWaitMs } = {}) {
    return enqueue(async (resolve, reject) => {
        const marker = `--crm-pdf-job=${crypto.randomUUID()}`;
        const options = getBomPdfLaunchOptions();
        let browser = null;
        let timer = null;
        let timedOut = false;

        const timeout = new Promise((_, rejectTimeout) => {
            timer = setTimeout(() => {
                timedOut = true;
                rejectTimeout(pdfError(PDF_TIMEOUT_MESSAGE, 504));
            }, timeoutMs || PDF_JOB_TIMEOUT_MS);
        });
        timeout.catch(() => {});

        const launch = Promise.resolve().then(() => puppeteer.launch({
            timeout: LAUNCH_TIMEOUT_MS,
            ...options,
            args: [...(options.args || []), marker],
        }));
        launch.catch(() => {});

        try {
            browser = await Promise.race([launch, timeout]);
            const job = Promise.resolve().then(() => work(browser));
            job.catch(() => {});
            resolve(normalizePdfResult(await Promise.race([job, timeout])));
        } catch (err) {
            if (timedOut) logger.warn('[PDF] Job timed out; closing Chrome');
            reject(err);
        } finally {
            clearTimeout(timer);
            if (!browser) {
                // Timed out or failed while launching: stop Chrome, then let launch() settle.
                await ensureChromeGone({ browser: null, marker, graceful: false });
                browser = await launch.catch(() => null);
            }
            await ensureChromeGone({ browser, marker, graceful: !timedOut });
        }
    }, queueWaitMs);
}

export const __pdfTestHooks = {
    findProcessByMarker,
    setKillTree: (fn) => { killTree = fn || defaultKillTree; },
    defaultKillTree,
    state: () => ({ busy, waiting: waiting.length }),
};
