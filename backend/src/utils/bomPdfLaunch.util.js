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
        args: ['--no-sandbox', '--disable-setuid-sandbox'],
        ...(executablePath ? { executablePath } : {}),
    };
}
