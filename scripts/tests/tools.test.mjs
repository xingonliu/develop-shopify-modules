import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { buildPlan, cliEnvironment, filterCheckReport, normalizeFiles, parseArgs, runTool } from '../shopify-tools/tools.mjs';

test('push has exact repeated only flags, no publish; pull has no unsupported json', () => {
  const options = { store: 'demo', theme: '123', path: '.', only: ['sections/a.liquid', 'assets/a.css'] };
  const push = buildPlan('theme-push', options);
  assert.equal(push.args.filter((x) => x === '--only').length, 2);
  assert.ok(push.args.includes('--nodelete'));
  assert.ok(push.args.includes('--json'));
  assert.ok(!push.args.includes('--publish'));
  assert.ok(!push.args.includes('--allow-live'));
  assert.ok(!buildPlan('theme-pull', options).args.includes('--json'));
  assert.throws(() => buildPlan('theme-push', { ...options, only: [] }), /requires --only/);
});

test('exact file scope rejects traversal, globs and comma lists', () => {
  for (const file of ['../x', 'sections/../x', 'sections/*.liquid', 'sections/a,assets/b', 'C:/x', 'sections/']) {
    assert.throws(() => normalizeFiles([file]));
  }
  assert.deepEqual(normalizeFiles(['sections\\a.liquid']), ['sections/a.liquid']);
});

test('parser and tool allowlist reject secret arguments and unrelated mutation flags', () => {
  const parsed = parseArgs(['theme-check', '--path', '.', '--only=a.liquid', '--dry-run']);
  assert.equal(parsed.options['dry-run'], true);
  assert.throws(() => buildPlan('theme-list', { store: 'demo', token: 'not-a-real-secret' }), /Unsupported/);
  assert.throws(() => buildPlan('theme-push', { store: 'demo', theme: '123', path: '.', only: ['assets/a.css'], publish: true }));
  assert.throws(() => buildPlan('help', { command: 'theme push; exit' }));
  assert.throws(() => buildPlan('theme-list', { store: 'https://demo.myshopify.com.evil.test' }));
});

test('inherited flags cannot add publish or autocorrect; credentials remain environment-only', () => {
  assert.deepEqual(cliEnvironment({ PATH: 'x', SHOPIFY_FLAG_PUBLISH: '1', SHOPIFY_FLAG_AUTO_CORRECT: '1', SHOPIFY_CLI_THEME_TOKEN: 'fixture' }),
    { PATH: 'x', SHOPIFY_CLI_THEME_TOKEN: 'fixture' });
});

test('theme-check filters diagnostics while preserving dependency-aware command', () => {
  const plan = buildPlan('theme-check', { path: '.', only: ['sections/a.liquid'] });
  assert.ok(!plan.args.includes('--only'));
  assert.ok(plan.args.includes('--output'));
  const report = filterCheckReport([
    { path: path.resolve('sections/a.liquid'), offenses: [] },
    { path: path.resolve('sections/old.liquid'), offenses: [{ severity: 'error' }] },
  ], process.cwd(), ['sections/a.liquid']);
  assert.equal(report.scopePassed, true);
  assert.equal(report.omittedFileCount, 1);
  assert.equal(filterCheckReport([{ path: 'sections/a.liquid', offenses: [{ severity: 'warning' }] }], process.cwd(), [], 'warning').scopePassed, false);
});

test('dry-run never starts CLI or needs a real theme path', async () => {
  const result = await runTool('theme-verify', { store: 'demo', theme: '123', path: '/does-not-exist', only: ['assets/a.css'], 'dry-run': true });
  assert.equal(result.exitCode, 0);
  assert.ok(result.payload.args.includes('<new-external-temp-directory>'));
});

test('push executes argv safely, reads back into external temp, compares and cleans only its own temp', async () => {
  const temp = await mkdtemp(path.join(os.tmpdir(), 'shopify-tools-test-'));
  const previous = process.env.SHOPIFY_CLI_JS;
  try {
    const theme = path.join(temp, 'theme with spaces & punctuation');
    await mkdir(path.join(theme, 'assets'), { recursive: true });
    await writeFile(path.join(theme, 'assets/a.css'), 'a { color: red; }');
    const mock = path.join(temp, 'cli.mjs');
    const calls = path.join(temp, 'calls.jsonl');
    await writeFile(mock, `import {appendFile, readFile, mkdir, writeFile} from 'node:fs/promises';
import path from 'node:path';
const args=process.argv.slice(2); const root=${JSON.stringify(theme)}; const calls=${JSON.stringify(calls)};
await appendFile(calls, JSON.stringify(args)+'\\n');
if(args[1]==='push') console.log(JSON.stringify({theme:{id:123}}));
else if(args[1]==='pull') { const target=args[args.indexOf('--path')+1]; await mkdir(path.join(target,'assets'),{recursive:true}); await writeFile(path.join(target,'assets/a.css'),await readFile(path.join(root,'assets/a.css'))); console.log('pulled'); }
else throw Error('Unexpected command');`);
    process.env.SHOPIFY_CLI_JS = mock;
    const result = await runTool('theme-push', { store: 'demo', theme: '123', path: theme, only: ['assets/a.css'] });
    assert.equal(result.exitCode, 0);
    assert.equal(result.payload.verification.hashes[0].status, 'MATCH');
    assert.equal(result.payload.verification.tempDirectory, null);
    const log = (await readFile(calls, 'utf8')).trim().split('\n').map(JSON.parse);
    assert.equal(log.length, 2);
    assert.ok(log[0].includes(theme));
    assert.notEqual(log[1][log[1].indexOf('--path') + 1], theme);
    assert.equal(await readFile(path.join(theme, 'assets/a.css'), 'utf8'), 'a { color: red; }');

    // A successful pull with different bytes must fail and preserve readback evidence.
    await writeFile(mock, (await readFile(mock, 'utf8')).replace("await readFile(path.join(root,'assets/a.css'))", "'different remote bytes'"));
    const mismatch = await runTool('theme-verify', { store: 'demo', theme: '123', path: theme, only: ['assets/a.css'] });
    assert.equal(mismatch.exitCode, 1);
    assert.equal(mismatch.payload.verification.hashes[0].status, 'DIFF');
    const evidence = mismatch.payload.verification.tempDirectory;
    assert.equal(path.dirname(evidence).toLowerCase(), path.dirname(log[1][log[1].indexOf('--path') + 1]).toLowerCase());
    assert.ok(path.basename(evidence).startsWith('shopify-theme-verify-'));
    assert.equal(await readFile(path.join(evidence, 'assets/a.css'), 'utf8'), 'different remote bytes');
    await rm(evidence, { recursive: true });
  } finally {
    if (previous === undefined) delete process.env.SHOPIFY_CLI_JS; else process.env.SHOPIFY_CLI_JS = previous;
    assert.equal(path.dirname(temp), os.tmpdir());
    await rm(temp, { recursive: true });
  }
});

test('theme-check runtime exceptions cannot be hidden by output filtering', async () => {
  const temp = await mkdtemp(path.join(os.tmpdir(), 'shopify-tools-check-'));
  const previous = process.env.SHOPIFY_CLI_JS;
  try {
    await mkdir(path.join(temp, 'sections'));
    await writeFile(path.join(temp, 'sections/good.liquid'), '<p>Fixture</p>');
    const mock = path.join(temp, 'cli.mjs');
    await writeFile(mock, `console.log(JSON.stringify([{path:'sections/old.liquid',offenses:[{severity:'error'}]}])); console.error('Error: runtime failure'); process.exitCode=1;`);
    process.env.SHOPIFY_CLI_JS = mock;
    const result = await runTool('theme-check', { path: temp, only: ['sections/good.liquid'] });
    assert.equal(result.exitCode, 1);
    assert.equal(result.payload.executionFailed, true);
  } finally {
    if (previous === undefined) delete process.env.SHOPIFY_CLI_JS; else process.env.SHOPIFY_CLI_JS = previous;
    assert.equal(path.dirname(temp), os.tmpdir());
    await rm(temp, { recursive: true });
  }
});
