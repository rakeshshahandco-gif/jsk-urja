/**
 * Release protection check (read-only). See docs/release-protection/manifest.json.
 *   node backend/scripts/verifyReleaseProtection.mjs          source protections
 *   node backend/scripts/verifyReleaseProtection.mjs --dist   also every asset reference in dist/
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

export function checkProtections(root = REPO_ROOT) {
    const manifest = JSON.parse(fs.readFileSync(path.join(root, 'docs/release-protection/manifest.json'), 'utf8'));
    const problems = [];
    const read = (rel) => {
        const full = path.join(root, rel);
        return fs.existsSync(full) ? fs.readFileSync(full, 'utf8') : null;
    };
    for (const p of manifest.protections) {
        for (const f of p.files || []) {
            const text = read(f.path);
            if (text === null) {
                problems.push(`${p.id}: file missing: ${f.path}`);
                continue;
            }
            for (const needle of f.contains) {
                if (!text.includes(needle)) problems.push(`${p.id}: ${f.path} no longer contains: ${needle}`);
            }
        }
        for (const f of p.forbidden || []) {
            if ((read(f.path) || '').includes(f.text)) problems.push(`${p.id}: ${f.path} must not contain: ${f.text}`);
        }
        for (const t of p.tests || []) {
            if (read(t) === null) problems.push(`${p.id}: test missing: ${t}`);
        }
    }
    return { count: manifest.protections.length, problems };
}

/** Every asset named in dist HTML, JS and CSS must exist in dist. */
export function checkDist(root = REPO_ROOT) {
    const dist = path.join(root, 'dist');
    const problems = [];
    const assets = new Set(fs.readdirSync(path.join(dist, 'assets')));
    let references = 0;
    const need = (name, from) => {
        references += 1;
        if (!assets.has(name)) problems.push(`${from} references missing asset ${name}`);
    };
    const html = fs.readFileSync(path.join(dist, 'index.html'), 'utf8');
    for (const m of html.matchAll(/(?:src|href)="\/([^"?#]+)"/g)) {
        references += 1;
        if (!fs.existsSync(path.join(dist, m[1]))) problems.push(`index.html references missing ${m[1]}`);
    }
    for (const file of assets) {
        if (!/\.(js|css)$/.test(file)) continue;
        const text = fs.readFileSync(path.join(dist, 'assets', file), 'utf8');
        if (file.endsWith('.js')) {
            for (const m of text.matchAll(/["'`](?:\.\/|\/?assets\/)([\w.$-]+\.(?:js|css|png|jpe?g|svg|webp|gif|woff2?|ttf|wasm))["'`]/g)) need(m[1], file);
        } else {
            for (const m of text.matchAll(/url\(["']?(?:\.\/|\/assets\/)([\w.$-]+\.\w+)/g)) need(m[1], file);
        }
    }
    return { assets: assets.size, references, problems };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    const src = checkProtections();
    console.log(`Protections checked: ${src.count}, problems: ${src.problems.length}`);
    let problems = src.problems;
    if (process.argv.includes('--dist')) {
        const d = checkDist();
        console.log(`Dist assets: ${d.assets}, references: ${d.references}, missing: ${d.problems.length}`);
        problems = problems.concat(d.problems);
    }
    problems.forEach((p) => console.error('PROBLEM', p));
    process.exitCode = problems.length ? 1 : 0;
}
