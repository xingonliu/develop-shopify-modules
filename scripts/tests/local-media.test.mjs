import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { evaluate, withCdp } from '../quickview-runtime/lib/cdp.mjs';

// -- Constants
const quickview = fileURLToPath(new URL('../quickview-runtime/quickview.mjs', import.meta.url));
const fixtureHtml = `<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><title>Local media preview fixture</title>
<style>body{margin:20px;background:#fff}main{display:grid;grid-template-columns:repeat(3,1fr);gap:12px}
img,.background{width:100%;height:120px;object-fit:cover;background-size:cover}h1{font:24px sans-serif}
@media(max-width:500px){main{grid-template-columns:1fr}}</style><h1>Local media preview</h1><main>
<picture><source srcset="/original.svg"><img id="existing" alt="Original" src="/original.svg"></picture>
<div id="background" class="background" style="background-color:gray"></div><div id="empty"></div></main>`;
const originalSvg = '<svg xmlns="http://www.w3.org/2000/svg" width="240" height="120"><rect width="240" height="120" fill="gray"/></svg>';
const previewSvg = '<svg xmlns="http://www.w3.org/2000/svg" width="240" height="120"><rect width="240" height="120" fill="#155e75"/><circle cx="120" cy="60" r="38" fill="#fbbf24"/></svg>';

// -- Functions
async function command(dir, profile, args) {
  return await new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [quickview, ...args, '--profile', profile, '--json'], {
      windowsHide: true, env: { ...process.env, QUICKVIEW_HOME: dir }, stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '', stderr = '';
    child.stdout.on('data', chunk => { stdout += chunk; });
    child.stderr.on('data', chunk => { stderr += chunk; });
    child.on('error', reject);
    child.on('close', code => {
      try { resolve({ code, payload: JSON.parse(stdout || stderr) }); }
      catch { reject(new Error(stdout || stderr || 'No QuickView output')); }
    });
  });
}

async function pageHtml(dir, profile) {
  const state = JSON.parse(await readFile(path.join(dir, 'profiles', profile, 'state.json'), 'utf8'));
  const targets = await (await fetch(`http://127.0.0.1:${state.port}/json/list`)).json();
  const target = targets.find(item => item.id === state.targetId);
  return await withCdp(target.webSocketDebuggerUrl, client => evaluate(client,
    '({html:document.documentElement.outerHTML, previewActive:Boolean(window.__quickviewRestoreMedia)})'));
}

// -- Listeners
test('real browser preview captures local images, restores DOM, and never sends media to the server', { timeout: 60000 }, async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'quickview-media-test-'));
  const profile = 'local-media-test';
  const requests = [];
  const server = createServer((request, response) => {
    requests.push({ method: request.method, url: request.url });
    response.setHeader('Content-Type', request.url === '/original.svg' ? 'image/svg+xml' : 'text/html');
    response.end(request.url === '/original.svg' ? originalSvg : fixtureHtml);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${server.address().port}/preview`;
  const map = [
    { selector: '#existing', mode: 'image', file: 'preview.svg' },
    { selector: '#background', mode: 'background', file: 'preview.svg' },
    { selector: '#empty', mode: 'append-image', file: 'preview.svg', attributes: { alt: 'Preview' } },
  ];
  try {
    await writeFile(path.join(dir, 'preview.svg'), previewSvg);
    const mapPath = path.join(dir, 'media.json');
    await writeFile(mapPath, JSON.stringify(map));
    const baseline = await command(dir, profile, ['snap', url, path.join(dir, 'baseline.png'), '--width', '900', '--height', '400']);
    assert.equal(baseline.code, 0, JSON.stringify(baseline.payload));
    assert.equal(baseline.payload.image.width, 900);
    assert.equal(baseline.payload.image.height, 400);
    const before = await pageHtml(dir, profile);
    const preview = await command(dir, profile, ['snap', url, path.join(dir, 'preview.png'), '--width', '900', '--height', '400', '--reuse', '--media-map', mapPath]);
    assert.equal(preview.code, 0, JSON.stringify(preview.payload));
    assert.equal(preview.payload.screenshot.localMedia.files.length, 3);
    assert.equal(preview.payload.screenshot.localMedia.files[0].naturalWidth, 240);
    assert.deepEqual(await pageHtml(dir, profile), before);
    assert.notDeepEqual(await readFile(path.join(dir, 'preview.png')), await readFile(path.join(dir, 'baseline.png')));
    const mobile = await command(dir, profile, ['snap', url, path.join(dir, 'mobile.png'), '--width', '390', '--height', '600', '--mobile', '--media-map', mapPath]);
    assert.equal(mobile.code, 0, JSON.stringify(mobile.payload));
    assert.equal(mobile.payload.image.width, 390, JSON.stringify(mobile.payload));
    assert.deepEqual(await pageHtml(dir, profile), before);
    const badCapture = await command(dir, profile, ['snap', url, path.join(dir, 'invalid.png'), '--width', '900', '--height', '400', '--reuse', '--media-map', mapPath, '--selector', '#missing']);
    assert.equal(badCapture.code, 1);
    assert.deepEqual(await pageHtml(dir, profile), before);
    await assert.rejects(readFile(path.join(dir, 'invalid.png')), { code: 'ENOENT' });
    await writeFile(path.join(dir, 'broken.png'), 'not an image');
    await writeFile(mapPath, JSON.stringify([map[0], { ...map[1], file: 'broken.png' }]));
    const badImage = await command(dir, profile, ['snap', url, path.join(dir, 'invalid.png'), '--width', '900', '--height', '400', '--reuse', '--media-map', mapPath]);
    assert.equal(badImage.code, 1);
    assert.deepEqual(await pageHtml(dir, profile), before);
    await writeFile(mapPath, JSON.stringify([{ ...map[0], selector: '#missing' }]));
    const missing = await command(dir, profile, ['snap', url, path.join(dir, 'invalid.png'), '--width', '900', '--height', '400', '--reuse', '--media-map', mapPath]);
    assert.equal(missing.code, 1);
    assert.match(missing.payload.error, /exactly one element/);
    assert.deepEqual(await pageHtml(dir, profile), before);
    assert.ok(requests.every(request => request.method === 'GET' && ['/preview', '/original.svg', '/favicon.ico'].includes(request.url)));
    if (process.env.SHOPIFY_QA_OUTPUT_DIR) {
      const { mkdir, copyFile } = await import('node:fs/promises');
      await mkdir(process.env.SHOPIFY_QA_OUTPUT_DIR, { recursive: true });
      for (const filename of ['baseline.png', 'preview.png', 'mobile.png']) {
        await copyFile(path.join(dir, filename), path.join(process.env.SHOPIFY_QA_OUTPUT_DIR, filename));
      }
    }
  } finally {
    await command(dir, profile, ['close']);
    await new Promise(resolve => server.close(resolve));
    assert.equal(path.dirname(dir), os.tmpdir());
    assert.ok(path.basename(dir).startsWith('quickview-media-test-'));
    // Browser.close returns before Edge finishes releasing profile files on Windows.
    await rm(dir, { recursive: true, maxRetries: 5, retryDelay: 200 });
  }
});
