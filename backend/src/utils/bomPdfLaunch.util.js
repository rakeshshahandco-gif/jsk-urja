import fs from 'fs';
import puppeteer from 'puppeteer';

function existing(filePath) {
    const p = String(filePath || '').trim();
    return p && fs.existsSync(p) ? p : '';
}

/** Resolve a Chrome/Chromium binary for BOM PDF only. */
export function resolveBomPdfExecutablePath() {
    const fromEnv = existing(process.env.PUPPETEER_EXECUTABLE_PATH || process.env.CHROME_PATH);
    if (fromEnv) return fromEnv;

    let bundled = '';
    try {
        bundled = existing(typeof puppeteer.executablePath === 'function' ? puppeteer.executablePath() : '');
    } catch {
        bundled = '';
    }
    if (bundled) return bundled;

    const localApp = process.env.LOCALAPPDATA || '';
    const candidates = [
        'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
        'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
        localApp ? `${localApp}\\Google\\Chrome\\Application\\chrome.exe` : '',
        'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
        '/usr/bin/google-chrome',
        '/usr/bin/chromium-browser',
        '/usr/bin/chromium',
    ];
    return candidates.map(existing).find(Boolean) || '';
}

export function getBomPdfLaunchOptions() {
    const executablePath = resolveBomPdfExecutablePath();
    return {
        headless: true,
        args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage'],
        ...(executablePath ? { executablePath } : {}),
    };
}

/** Map an internal BOM PDF failure to a safe HTTP status and user-facing message (no stack, paths or data). */
export function describeBomPdfFailure(error) {
    const text = String(error?.message || error || '');
    if (/Could not find (Chrome|Chromium|expected browser)|Browser was not found|executablePath.*(not exist|not found)/i.test(text)) {
        return { status: 503, message: 'PDF engine (Chrome) is not installed on the server. Please ask the administrator to redeploy the backend with a clean build cache.' };
    }
    if (/Failed to launch the browser process|spawn .*ENOENT|error while loading shared libraries/i.test(text)) {
        return { status: 503, message: 'PDF engine (Chrome) could not start on the server. Please contact the administrator.' };
    }
    if (/Target closed|Protocol error|browser has disconnected|Session closed|crashed/i.test(text)) {
        return { status: 503, message: 'PDF engine stopped unexpectedly (the server may be low on memory). Please try again in a moment.' };
    }
    if (/timed? ?out|exceeded/i.test(text)) {
        return { status: 504, message: 'BOM PDF generation took too long. Please try again.' };
    }
    if (/financial data detected/i.test(text)) {
        return { status: 500, message: 'Production BOM output was blocked by the costing confidentiality check. Please contact the administrator.' };
    }
    if (/layout check failed/i.test(text)) {
        return { status: 500, message: 'BOM PDF layout validation failed. Please contact the administrator.' };
    }
    return { status: 500, message: 'Unable to generate the BOM PDF. Please try again or contact the administrator.' };
}
