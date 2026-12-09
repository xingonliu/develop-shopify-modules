import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { selectStoreManifest } from '../upload-resources/upload.mjs';

const script = fileURLToPath(new URL('../upload-resources/upload.mjs', import.meta.url));
const content = 'fixture-only; no network';
const hash = createHash('sha256').update(content).digest('hex');
const ready = { fileHash: hash, gid: 'gid://shopify/MediaImage/old', cdnUrl: 'https://cdn.example/old.png', status: 'READY' };

test('manifest binds caches to store and preserves legacy without trusting it', () => {
  const old = { 'a.png': ready };
  const first = selectStoreManifest(old, 'alpha.myshopify.com');
  assert.deepEqual(first.entries, {});
  assert.deepEqual(first.document.legacyUnverified, old);
  first.entries['a.png'] = ready;
  const second = selectStoreManifest(first.document, 'beta.myshopify.com');
  assert.deepEqual(second.entries, {});
  assert.deepEqual(second.document.stores['alpha.myshopify.com'].files['a.png'], ready);
});

async function fixture(scenario, seed, filenames = ['a.png']) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'shopify-upload-test-'));
  for (const filename of filenames) await writeFile(path.join(dir, filename), content);
  if (seed) await writeFile(path.join(dir, 'manifest.json'), JSON.stringify(seed));
  const mock = path.join(dir, 'mock.mjs');
  const calls = path.join(dir, 'calls.jsonl');
  await writeFile(mock, `import {appendFile} from 'node:fs/promises';
const scenario=${JSON.stringify(scenario)}; const calls=${JSON.stringify(calls)}; let creates=0;
const json=(data)=>new Response(JSON.stringify({data}),{status:200,headers:{'X-Shopify-API-Version':scenario==='version-mismatch'?'2027-01':'2026-10'}});
globalThis.fetch=async(url,options)=>{
 if(String(url).startsWith('https://staged.example/')) return new Response('',{status:200});
 if(!String(url).startsWith('https://beta.myshopify.com/admin/api/2026-10/')) throw Error('Network forbidden: unexpected URL');
 const {query,variables}=JSON.parse(options.body); await appendFile(calls,query.split('{')[0]+'\\n');
 if(query.includes('uploadPreflight')) return json({shop:{id:'fixture'}});
 if(query.includes('stagedUploadsCreate')) return json({stagedUploadsCreate:{userErrors:[],stagedTargets:variables.input.map((x)=>({url:'https://staged.example/'+x.filename,resourceUrl:'https://resource.example/'+x.filename,parameters:[]}))}});
 if(query.includes('mutation fileCreate')) { creates++; if(scenario==='second-create-lost'&&creates===2) throw Error('Response lost');
  return json({fileCreate:{userErrors:[],files:[{id:'gid://shopify/MediaImage/'+creates,fileStatus:scenario==='poll-fails'?'PROCESSING':'READY',image:scenario==='poll-fails'?null:{url:'https://cdn.example/new.png'}}]}}); }
 if(query.includes('query fileStatus')) { if(scenario==='poll-fails') throw Error('Polling connection failed'); return json({nodes:variables.ids.map(id=>({id,fileStatus:'READY',image:{url:'https://cdn.example/resumed.png'}}))}); }
 throw Error('Network forbidden: unexpected query');
};`);
  return { dir, mock, calls, filenames };
}

function run(f, extra = [], missingToken = false, selected = f.filenames) {
  const env = { ...process.env, SHOPIFY_ADMIN_API_VERSION: '2026-10', SHOPIFY_ADMIN_ACCESS_TOKEN: missingToken ? '' : 'fixture-token-not-real', SHOPIFY_STORE: '' };
  const result = spawnSync(process.execPath, ['--import', pathToFileURL(f.mock).href, script, '--dir', f.dir, '--store', 'beta', '--json', ...selected.flatMap(name => ['--only', name]), ...extra], { env, encoding: 'utf8', timeout: 15000 });
  assert.ifError(result.error);
  assert.ok(result.stdout.trim(), result.stderr || 'Missing JSON output');
  return { code: result.status, payload: JSON.parse(result.stdout) };
}

async function cleanup(f) {
  assert.equal(path.dirname(f.dir), os.tmpdir());
  assert.ok(path.basename(f.dir).startsWith('shopify-upload-test-'));
  await rm(f.dir, { recursive: true });
}

test('switching target stores uploads rather than reusing another store CDN', async () => {
  const f = await fixture('ready', { version: 2, stores: { 'alpha.myshopify.com': { files: { 'a.png': ready } } } });
  try {
    const result = run(f);
    assert.equal(result.code, 0);
    assert.equal(result.payload.files[0].action, 'uploaded');
    const manifest = JSON.parse(await readFile(path.join(f.dir, 'manifest.json'), 'utf8'));
    assert.equal(manifest.stores['alpha.myshopify.com'].files['a.png'].cdnUrl, ready.cdnUrl);
    assert.equal(manifest.stores['beta.myshopify.com'].files['a.png'].status, 'READY');
  } finally { await cleanup(f); }
});

test('created GID survives polling failure and next run resumes without fileCreate', async () => {
  const f = await fixture('poll-fails');
  try {
    const result = run(f);
    assert.equal(result.code, 1);
    let manifest = JSON.parse(await readFile(path.join(f.dir, 'manifest.json'), 'utf8'));
    assert.equal(manifest.stores['beta.myshopify.com'].files['a.png'].status, 'PROCESSING');
    assert.ok(manifest.stores['beta.myshopify.com'].files['a.png'].gid);
    await writeFile(f.mock, (await readFile(f.mock, 'utf8')).replace('scenario="poll-fails"', 'scenario="ready"'));
    await writeFile(f.calls, '');
    const resumed = run(f);
    assert.equal(resumed.code, 0);
    assert.equal(resumed.payload.files[0].action, 'polled');
    assert.ok(!(await readFile(f.calls, 'utf8')).includes('mutation fileCreate'));
  } finally { await cleanup(f); }
});

test('earlier success survives later lost mutation response; unknown write is not replayed', async () => {
  const f = await fixture('second-create-lost', undefined, ['a.png', 'b.png']);
  try {
    assert.equal(run(f).code, 1);
    const manifest = JSON.parse(await readFile(path.join(f.dir, 'manifest.json'), 'utf8'));
    assert.equal(manifest.stores['beta.myshopify.com'].files['a.png'].status, 'READY');
    assert.equal(manifest.stores['beta.myshopify.com'].files['b.png'].status, 'UNKNOWN');
    await writeFile(f.calls, '');
    const retry = run(f);
    assert.equal(retry.code, 1);
    assert.equal(retry.payload.files.find(x=>x.name==='a.png').action, 'reused');
    assert.equal(await readFile(f.calls, 'utf8'), '');
  } finally { await cleanup(f); }
});

test('API version fallback stops before mutations', async () => {
  const f = await fixture('version-mismatch');
  try {
    const result = run(f);
    assert.equal(result.code, 1);
    assert.match(result.payload.files[0].error, /version mismatch/);
    assert.ok(!(await readFile(f.calls, 'utf8')).includes('mutation'));
  } finally { await cleanup(f); }
});

test('missing token preserves pending GID; token arguments are rejected without echoing the value', async () => {
  const f = await fixture('ready', { version: 2, stores: { 'beta.myshopify.com': { files: { 'a.png': { ...ready, status: 'PROCESSING' } } } } });
  try {
    const result = run(f, [], true);
    assert.equal(result.code, 0);
    assert.equal(result.payload.skippedMissingToken, true);
    assert.equal(result.payload.files[0].gid, ready.gid);
    const rejected = run(f, ['--token', 'never-echo-this']);
    assert.equal(rejected.code, 2);
    assert.ok(!JSON.stringify(rejected.payload).includes('never-echo-this'));
  } finally { await cleanup(f); }
});

test('dry-run selects exact files without requests or manifest changes, even with a token', async () => {
  const f = await fixture('ready', { version: 2, stores: { 'beta.myshopify.com': { files: { 'b.png': ready } } } }, ['a.png', 'b.png']);
  try {
    const before = await readFile(path.join(f.dir, 'manifest.json'), 'utf8');
    const result = run(f, ['--dry-run'], false, ['a.png']);
    assert.equal(result.code, 0);
    assert.equal(result.payload.dryRun, true);
    assert.deepEqual(result.payload.files.map(file => file.name), ['a.png']);
    assert.equal(result.payload.files[0].fileHash, hash);
    assert.equal(await readFile(path.join(f.dir, 'manifest.json'), 'utf8'), before);
    await assert.rejects(readFile(f.calls), { code: 'ENOENT' });
  } finally { await cleanup(f); }
});

test('upload only affects selected files and requires an explicit safe selection', async () => {
  const f = await fixture('ready', undefined, ['a.png', 'b.png']);
  try {
    const result = run(f, [], false, ['a.png']);
    assert.equal(result.code, 0);
    assert.deepEqual(result.payload.files.map(file => file.name), ['a.png']);
    const manifest = JSON.parse(await readFile(path.join(f.dir, 'manifest.json'), 'utf8'));
    assert.deepEqual(Object.keys(manifest.stores['beta.myshopify.com'].files), ['a.png']);
    for (const selected of [[], ['../a.png'], ['*.png'], ['a.png,b.png'], ['manifest.json']]) {
      assert.equal(run(f, ['--dry-run'], true, selected).code, 2);
    }
    const inline = run(f, ['--dry-run', '--only=a.png', '--only=b.png'], true, []);
    assert.equal(inline.code, 0);
    assert.equal(inline.payload.files.length, 2);
  } finally { await cleanup(f); }
});
