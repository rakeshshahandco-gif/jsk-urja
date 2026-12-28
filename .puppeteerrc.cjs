const { join } = require('path');

// Render keeps only the project directory between build and runtime, so Chrome must be cached inside it.
// Everywhere else (localhost) Puppeteer keeps its default behaviour.
const onRender = Boolean(process.env.RENDER || process.env.RENDER_SERVICE_ID);

module.exports = onRender
    ? {
        cacheDirectory: join(__dirname, '.cache', 'puppeteer'),
        'chrome-headless-shell': { skipDownload: true },
    }
    : {};
