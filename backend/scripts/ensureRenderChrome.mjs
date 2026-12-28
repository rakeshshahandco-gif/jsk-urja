// Render only: make sure Puppeteer's pinned Chrome exists in the project-local cache (see /.puppeteerrc.cjs).
// Runs on every `npm install` so a restored node_modules cache cannot leave the deploy without Chrome.
// Extraction does not use Puppeteer's built-in unzip: on Node 24 it stops silently after a few entries.
import { spawnSync } from 'child_process';
import fs from 'fs';
import path from 'path';

const onRender = Boolean(process.env.RENDER || process.env.RENDER_SERVICE_ID);
if (!onRender) process.exit(0);

const log = (msg) => console.log(`[render-chrome] ${msg}`);
const fail = (msg) => {
    console.error(`[render-chrome] ${msg}`);
    process.exit(1);
};

const { default: puppeteer } = await import('puppeteer');
const { install, resolveBuildId, detectBrowserPlatform, Browser } = await import('@puppeteer/browsers');
const { PUPPETEER_REVISIONS } = await import('puppeteer-core/internal/revisions.js');

const cacheDir = path.resolve(puppeteer.configuration.cacheDirectory);
const executable = puppeteer.executablePath();
const buildDir = path.dirname(path.dirname(executable));
const insideCache = (p) => {
    const rel = path.relative(cacheDir, p);
    return Boolean(rel) && !rel.startsWith('..') && !path.isAbsolute(rel);
};

function extractArchive(archive) {
    fs.mkdirSync(buildDir, { recursive: true });
    if (process.platform !== 'win32') {
        const res = spawnSync('unzip', ['-q', '-o', archive, '-d', buildDir], { stdio: 'inherit' });
        if (res.status === 0) return 'unzip';
        log('System unzip unavailable or failed; falling back to adm-zip.');
    }
    return import('adm-zip').then(({ default: AdmZip }) => {
        new AdmZip(archive).extractAllTo(buildDir, true, true);
        return 'adm-zip';
    });
}

if (!fs.existsSync(executable)) {
    if (fs.existsSync(buildDir) && insideCache(buildDir)) {
        log('Removing incomplete Chrome folder left by an earlier install.');
        fs.rmSync(buildDir, { recursive: true, force: true });
    }
    const platform = detectBrowserPlatform();
    if (!platform) fail(`Unsupported platform for Chrome: ${process.platform}/${process.arch}`);
    const buildId = await resolveBuildId(Browser.CHROME, platform, puppeteer.configuration.chrome?.version || PUPPETEER_REVISIONS.chrome);
    log(`Downloading Chrome ${buildId} (${platform}) into ${cacheDir}`);
    let archive;
    try {
        archive = await install({ browser: Browser.CHROME, buildId, platform, cacheDir, unpack: false, baseUrl: puppeteer.configuration.chrome?.downloadBaseUrl });
    } catch (error) {
        fail(`Chrome download failed: ${error?.message || error}`);
    }
    const method = await extractArchive(archive);
    if (process.platform !== 'win32') {
        for (const name of ['chrome', 'chrome_crashpad_handler', 'chrome_sandbox', 'chrome-wrapper']) {
            const file = path.join(path.dirname(executable), name);
            if (fs.existsSync(file)) fs.chmodSync(file, 0o755);
        }
    }
    if (insideCache(archive)) fs.rmSync(archive, { force: true });
    if (!fs.existsSync(executable)) fail(`Chrome is still missing after extraction (expected at ${executable}).`);
    log(`Chrome extracted with ${method}.`);
}

try {
    const browser = await puppeteer.launch({ headless: true, executablePath: executable, args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage'] });
    try {
        const page = await browser.newPage();
        await page.setContent('<p>PDF engine check</p>');
        await page.pdf({ format: 'A4' });
    } finally {
        await browser.close();
    }
    log(`Chrome ready for PDF generation: ${executable}`);
} catch (error) {
    console.warn(`[render-chrome] WARNING: Chrome is installed but could not generate a test PDF: ${String(error?.message || error).split('\n')[0]}`);
}
