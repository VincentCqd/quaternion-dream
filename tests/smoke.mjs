// Headless smoke test: serve the site, open it in Chromium, and confirm the
// page loads without errors and every WebGL2 shader compiles and links.
// Run with `npm run smoke` (after `npm ci` and `npx playwright install chromium`).
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png' };

const server = createServer(async (req, res) => {
    const path = normalize(decodeURIComponent(new URL(req.url, 'http://x').pathname)).replace(/^([/\\])+/, '');
    const file = join(root, path || 'index.html');
    if (!file.startsWith(root)) { res.writeHead(403).end(); return; }
    try {
        const body = await readFile(file);
        res.writeHead(200, { 'content-type': types[extname(file)] || 'application/octet-stream' }).end(body);
    } catch {
        res.writeHead(404).end();
    }
});
await new Promise(r => server.listen(0, '127.0.0.1', r));
const url = `http://127.0.0.1:${server.address().port}/`;

const browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH || undefined,
    // Software WebGL2 so the test runs on machines without a GPU, like CI runners.
    args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'],
});
const failures = [];
try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    page.on('pageerror', e => failures.push(`page error: ${e.message}`));
    const ignored = url => new URL(url).pathname === '/favicon.ico'; // the site has no favicon
    page.on('console', m => { if (m.type() === 'error' && !ignored(m.location().url || url)) failures.push(`console error: ${m.text()}`); });
    page.on('requestfailed', r => { if (!ignored(r.url())) failures.push(`request failed: ${r.url()}`); });
    page.on('response', r => { if (r.status() >= 400 && !ignored(r.url())) failures.push(`HTTP ${r.status()}: ${r.url()}`); });

    // Record every shader compile and program link before the app script runs.
    await page.addInitScript(() => {
        const log = window.__shaderLog = { compiled: 0, linked: 0, errors: [] };
        const P = WebGL2RenderingContext.prototype;
        const compile = P.compileShader, link = P.linkProgram;
        P.compileShader = function (s) {
            compile.call(this, s);
            if (this.isContextLost()) return;
            if (this.getShaderParameter(s, this.COMPILE_STATUS)) log.compiled++;
            else log.errors.push('compile: ' + this.getShaderInfoLog(s));
        };
        P.linkProgram = function (p) {
            link.call(this, p);
            if (this.isContextLost()) return;
            if (this.getProgramParameter(p, this.LINK_STATUS)) log.linked++;
            else log.errors.push('link: ' + this.getProgramInfoLog(p));
        };
    });

    await page.goto(url, { waitUntil: 'load' });
    const hasWebgl2 = await page.evaluate(() => !!document.createElement('canvas').getContext('webgl2'));
    if (!hasWebgl2) throw new Error('This Chromium has no WebGL2, so the test cannot check the shaders.');

    // app.js logs this line as its very last startup step, so seeing it means the whole script ran.
    await page.waitForFunction(() => document.getElementById('log').textContent.includes('AZERTY keymap loaded'), null, { timeout: 30000 })
        .catch(() => failures.push('app.js never finished starting up (its last startup log line never appeared)'));
    await page.waitForTimeout(1500); // let the first frames and the slice panels draw

    // The fractal view must show an actual image, not a single flat colour.
    const shot = (await page.locator('#gl').screenshot()).toString('base64');
    const spread = await page.evaluate(async b64 => {
        const img = new Image();
        img.src = 'data:image/png;base64,' + b64;
        await img.decode();
        const c = document.createElement('canvas');
        c.width = img.width; c.height = img.height;
        const ctx = c.getContext('2d');
        ctx.drawImage(img, 0, 0);
        const d = ctx.getImageData(0, 0, c.width, c.height).data;
        let min = 255, max = 0;
        for (let i = 0; i < d.length; i += 4) { const l = d[i] + d[i + 1] + d[i + 2]; if (l < min) min = l; if (l > max) max = l; }
        return max - min;
    }, shot);
    if (spread < 30) failures.push(`the fractal canvas looks blank (brightness spread ${spread})`);

    const shaders = await page.evaluate(() => window.__shaderLog);
    failures.push(...shaders.errors.map(e => `shader ${e}`));
    // At least the main program and the 2D slice program must have been built.
    if (shaders.linked < 2) failures.push(`expected at least 2 linked programs, got ${shaders.linked}`);
    console.log(`shaders compiled: ${shaders.compiled}, programs linked: ${shaders.linked}`);
    console.log(`status: ${await page.textContent('#status')}`);
} finally {
    await browser.close();
    server.close();
}

if (failures.length) {
    console.error('Smoke test FAILED:\n' + failures.map(f => '  - ' + f).join('\n'));
    process.exit(1);
}
console.log('Smoke test passed.');
