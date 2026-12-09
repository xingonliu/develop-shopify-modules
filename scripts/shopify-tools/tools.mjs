#!/usr/bin/env node
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, realpath, rm, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export const catalog = [
  { name: 'version', command: 'shopify version', effect: 'local read' },
  { name: 'commands', command: 'shopify commands --json', effect: 'local read' },
  { name: 'help', command: 'shopify <command> --help', effect: 'local read', required: ['command'] },
  { name: 'theme-list', command: 'shopify theme list --json', effect: 'remote read', required: ['store'] },
  { name: 'theme-info', command: 'shopify theme info --json', effect: 'remote read', required: ['store'] },
  { name: 'theme-check', command: 'shopify theme check --output json', effect: 'local check; --only filters reporting, not execution', required: ['path'] },
  { name: 'theme-dev', command: 'shopify theme dev --nodelete', effect: 'remote upload and continuous sync; foreground server', required: ['store', 'path'] },
  { name: 'theme-push', command: 'shopify theme push --nodelete --json + pull + SHA-256', effect: 'remote overwrite of exact files, then readback verification', required: ['store', 'theme', 'path', 'only'] },
  { name: 'theme-pull', command: 'shopify theme pull --nodelete', effect: 'local overwrite of exact files', required: ['store', 'theme', 'path', 'only'] },
  { name: 'theme-verify', command: 'shopify theme pull to owned temporary directory + SHA-256', effect: 'remote read and temporary local files', required: ['store', 'theme', 'path', 'only'] },
  { name: 'theme-open', command: 'shopify theme open', effect: 'remote read; opens browser', required: ['store', 'theme'] },
  { name: 'theme-package', command: 'shopify theme package', effect: 'local ZIP file', required: ['path'] },
  { name: 'theme-console', command: 'shopify theme console', effect: 'interactive Liquid REPL using store data', required: ['store'] },
];

const optionsByTool = {
  version: [], commands: [], help: ['command'],
  'theme-list': ['store', 'path', 'role', 'auth-alias'],
  'theme-info': ['store', 'path', 'theme', 'auth-alias'],
  'theme-check': ['path', 'only', 'config', 'fail-level'],
  'theme-dev': ['store', 'path', 'theme', 'only', 'port', 'live-reload', 'allow-live', 'auth-alias'],
  'theme-push': ['store', 'path', 'theme', 'only', 'allow-live', 'auth-alias'],
  'theme-pull': ['store', 'path', 'theme', 'only', 'auth-alias'],
  'theme-verify': ['store', 'path', 'theme', 'only', 'auth-alias'],
  'theme-open': ['store', 'path', 'theme', 'editor', 'auth-alias'],
  'theme-package': ['path'],
  'theme-console': ['store', 'path', 'url', 'auth-alias'],
};
const booleanOptions = new Set(['dry-run', 'allow-live', 'editor']);

function usageError(message) { return Object.assign(new Error(message), { exitCode: 2 }); }

export function parseArgs(argv) {
  const [tool = 'list', ...rest] = argv;
  const options = {};
  for (let i = 0; i < rest.length; i++) {
    const match = /^--([a-z-]+)(?:=(.*))?$/.exec(rest[i]);
    if (!match) throw usageError('Expected a named --option.');
    const [, name, inline] = match;
    if (booleanOptions.has(name)) {
      if (inline !== undefined) throw usageError(`--${name} does not accept a value.`);
      options[name] = true;
    } else {
      const value = inline ?? rest[++i];
      if (!value || value.startsWith('--')) throw usageError(`--${name} requires a value.`);
      if (name === 'only') (options.only ??= []).push(value);
      else {
        if (Object.hasOwn(options, name)) throw usageError(`Duplicate --${name}.`);
        options[name] = value;
      }
    }
  }
  return { tool, options };
}

export function normalizeFiles(files = []) {
  return [...new Set(files.map((file) => {
    const normalized = file.replaceAll('\\', '/');
    if (!/^(assets|blocks|config|layout|locales|sections|snippets|templates)\//.test(normalized)
      || normalized.split('/').some((part) => !part || part === '.' || part === '..')
      || /[\x00-\x1f:*?\[\]{},"<>|]/.test(normalized)) {
      throw usageError(`--only requires an exact theme-relative file, without glob/comma/traversal: ${file}`);
    }
    return normalized;
  }))];
}

export function buildPlan(tool, options) {
  const entry = catalog.find((item) => item.name === tool);
  if (!entry) throw usageError(`Unknown tool: ${tool}. Use list.`);
  for (const key of Object.keys(options)) {
    if (key !== 'dry-run' && !optionsByTool[tool].includes(key)) throw usageError(`Unsupported option for ${tool}: --${key}`);
  }
  for (const key of entry.required ?? []) {
    if (!options[key] || (Array.isArray(options[key]) && !options[key].length)) throw usageError(`${tool} requires --${key}.`);
  }
  const normalized = { ...options, only: normalizeFiles(options.only) };
  if (options.path) normalized.path = path.resolve(options.path);
  if (options.store) {
    const handle = options.store.toLowerCase().replace(/^https:\/\//, '').replace(/\/$/, '').replace(/\.myshopify\.com$/, '');
    if (!/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(handle)) throw usageError('Use a store handle or its myshopify.com domain.');
    normalized.store = `${handle}.myshopify.com`;
  }
  if (options.theme && !/^\d+$/.test(options.theme)) throw usageError('--theme must be an explicit numeric theme ID.');
  if (options.port && (!/^\d+$/.test(options.port) || +options.port < 1 || +options.port > 65535)) throw usageError('Invalid --port.');
  if (options.role && !['live', 'unpublished', 'development'].includes(options.role)) throw usageError('Invalid --role.');
  if (options['live-reload'] && !['hot-reload', 'full-page', 'off'].includes(options['live-reload'])) throw usageError('Invalid --live-reload.');
  if (options['fail-level'] && !['error', 'warning', 'info'].includes(options['fail-level'])) throw usageError('Use --fail-level error, warning or info.');
  if (options.url && (!options.url.startsWith('/') || options.url.startsWith('//'))) throw usageError('--url must be a store-relative route.');

  let args;
  if (tool === 'version') args = ['version'];
  else if (tool === 'commands') args = ['commands', '--json'];
  else if (tool === 'help') {
    if (!/^[a-z][a-z0-9-]*(?: [a-z][a-z0-9-]*)*$/.test(options.command)) throw usageError('Invalid help command.');
    args = [...options.command.split(' '), '--help'];
  } else {
    args = ['theme', tool === 'theme-verify' ? 'pull' : tool.slice(6), '--no-color', '--no-input'];
    for (const key of ['store', 'theme', 'path', 'auth-alias']) if (normalized[key]) args.push(`--${key}`, normalized[key]);
    if (['theme-list', 'theme-info', 'theme-push'].includes(tool)) args.push('--json');
    if (['theme-push', 'theme-pull', 'theme-verify', 'theme-dev'].includes(tool)) {
      args.push('--nodelete');
      for (const file of normalized.only) args.push('--only', file);
    }
    if (tool === 'theme-check') args.push('--output', 'json', '--fail-level', options['fail-level'] || 'error');
    if (tool === 'theme-dev') args.push('--host', '127.0.0.1', '--port', options.port || '9292');
    for (const key of ['role', 'config', 'live-reload', 'url']) if (options[key]) args.push(`--${key}`, options[key]);
    for (const key of ['allow-live', 'editor']) if (options[key]) args.push(`--${key}`);
  }
  return { tool, effect: entry.effect, executable: 'shopify', args, options: normalized,
    verification: tool === 'theme-push' || tool === 'theme-verify' ? 'Pull exact files into a new external temporary directory; compare SHA-256; remove owned directory only on success.' : undefined };
}

export function cliEnvironment(source = process.env) {
  // Explicit tool arguments determine scope; inherited flags must not enable publish/autocorrect/live.
  return Object.fromEntries(Object.entries(source).filter(([key]) => !/^SHOPIFY_FLAG_/i.test(key)));
}

export function resolveCli(env = process.env) {
  if (env.SHOPIFY_CLI_JS) {
    const entry = path.resolve(env.SHOPIFY_CLI_JS);
    if (!existsSync(entry)) throw usageError('SHOPIFY_CLI_JS does not exist.');
    return { executable: process.execPath, prefix: [entry] };
  }
  if (process.platform !== 'win32') return { executable: 'shopify', prefix: [] };
  const pathValue = Object.entries(env).find(([key]) => key.toLowerCase() === 'path')?.[1] || '';
  for (const dir of pathValue.split(path.delimiter).filter(Boolean)) {
    if (existsSync(path.join(dir, 'shopify.exe'))) return { executable: path.join(dir, 'shopify.exe'), prefix: [] };
    // Bypass cmd.exe interpolation by invoking the installed npm CLI entry with Node.
    if (existsSync(path.join(dir, 'shopify.cmd')) || existsSync(path.join(dir, 'shopify.ps1'))) {
      const entry = path.join(dir, 'node_modules', '@shopify', 'cli', 'bin', 'run.js');
      if (existsSync(entry)) return { executable: process.execPath, prefix: [entry] };
    }
  }
  throw usageError('Shopify CLI not found. Install it or set SHOPIFY_CLI_JS to its bin/run.js.');
}

function execute(args, { interactive = false, env = process.env } = {}) {
  const cli = resolveCli(env);
  return new Promise((resolve, reject) => {
    const child = spawn(cli.executable, [...cli.prefix, ...args], {
      shell: false, windowsHide: true, env: cliEnvironment(env), stdio: interactive ? 'inherit' : ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '', stderr = '';
    if (!interactive) {
      child.stdout.on('data', (chunk) => { stdout += chunk; });
      child.stderr.on('data', (chunk) => { stderr += chunk; });
    }
    child.on('error', reject);
    child.on('close', (code, signal) => resolve({ exitCode: code ?? 1, signal, stdout, stderr }));
  });
}

function inside(root, target) {
  const relative = path.relative(root, target);
  return relative === '' || (!path.isAbsolute(relative) && relative !== '..' && !relative.startsWith(`..${path.sep}`));
}

async function validatePaths(plan) {
  if (!plan.options.path) return;
  const root = await realpath(plan.options.path);
  if (!(await stat(root)).isDirectory()) throw usageError('--path must be a directory.');
  for (const file of plan.options.only) {
    let candidate = path.join(root, file);
    // Pull targets may not exist; resolve the closest existing ancestor to reject symlink escapes.
    while (!existsSync(candidate)) candidate = path.dirname(candidate);
    if (!inside(root, await realpath(candidate))) throw usageError(`File escapes theme root: ${file}`);
    if (plan.tool !== 'theme-pull' && !(await stat(path.join(root, file))).isFile()) throw usageError(`Not a file: ${file}`);
  }
}

export function filterCheckReport(rows, root, files, failLevel = 'error') {
  if (!Array.isArray(rows)) throw new Error('Unexpected Theme Check JSON shape.');
  const wanted = new Set(files.map((file) => path.resolve(root, file).toLowerCase()));
  const selected = rows.filter((row) => !wanted.size || wanted.has(path.resolve(root, row.path).toLowerCase()));
  const severity = { error: 0, warning: 1, info: 2, suggestion: 2, style: 2 };
  const failed = selected.some((row) => (row.offenses ?? []).some((offense) => {
    const rank = typeof offense.severity === 'number' ? offense.severity : severity[String(offense.severity).toLowerCase()];
    if (rank === undefined) throw new Error('Unknown Theme Check offense severity.');
    return rank <= severity[failLevel];
  }));
  return { scopePassed: !failed, diagnostics: selected, omittedFileCount: rows.length - selected.length };
}

async function hashFile(file) { return createHash('sha256').update(await readFile(file)).digest('hex'); }

async function verify(plan, before) {
  const base = await realpath(os.tmpdir());
  const root = await realpath(plan.options.path);
  if (inside(root, base)) throw usageError('OS temporary directory is inside the theme; choose an external TMP/TEMP.');
  const temp = await mkdtemp(path.join(base, 'shopify-theme-verify-'));
  const pull = buildPlan('theme-pull', { store: plan.options.store, theme: plan.options.theme, path: temp, only: plan.options.only,
    ...(plan.options['auth-alias'] ? { 'auth-alias': plan.options['auth-alias'] } : {}) });
  const result = await execute(pull.args);
  if (result.exitCode !== 0) return { ok: false, tempDirectory: temp, pull: result, hashes: [] };
  const hashes = [];
  for (const file of plan.options.only) {
    const localHash = await hashFile(path.join(root, file));
    let remoteHash = null;
    try { remoteHash = await hashFile(path.join(temp, file)); } catch (error) { if (error.code !== 'ENOENT') throw error; }
    hashes.push({ file, status: before[file] !== localHash ? 'LOCAL_CHANGED' : localHash === remoteHash ? 'MATCH' : remoteHash ? 'DIFF' : 'MISSING', localHash, remoteHash });
  }
  const ok = hashes.every((item) => item.status === 'MATCH');
  if (ok) {
    const resolved = await realpath(temp);
    if (path.dirname(resolved) !== base || !path.basename(resolved).startsWith('shopify-theme-verify-') || inside(root, resolved)) throw new Error('Unsafe verification cleanup path.');
    await rm(resolved, { recursive: true });
  }
  return { ok, tempDirectory: ok ? null : temp, hashes };
}

export async function runTool(tool, options) {
  const plan = buildPlan(tool, options);
  if (options['dry-run']) {
    if (tool === 'theme-verify') plan.args[plan.args.indexOf('--path') + 1] = '<new-external-temp-directory>';
    return { exitCode: 0, payload: { ok: true, dryRun: true, ...plan } };
  }
  await validatePaths(plan);
  const before = {};
  if (['theme-push', 'theme-verify'].includes(tool)) {
    for (const file of plan.options.only) before[file] = await hashFile(path.join(plan.options.path, file));
  }
  const result = tool === 'theme-verify' ? { exitCode: 0 } : await execute(plan.args, { interactive: ['theme-dev', 'theme-console'].includes(tool) });
  if (tool === 'theme-check') {
    let report;
    try { report = filterCheckReport(JSON.parse(result.stdout), plan.options.path, plan.options.only, options['fail-level'] || 'error'); }
    catch (error) { return { exitCode: 1, payload: { ok: false, error: error.message, ...result } }; }
    // Ignore the global failure only when it is explained by offenses outside the selected scope.
    const globalReport = filterCheckReport(JSON.parse(result.stdout), plan.options.path, [], options['fail-level'] || 'error');
    const runtimeError = /(?:^|\n)\s*(?:[A-Za-z]*Error:|error:)/m.test(result.stderr);
    const executionFailed = runtimeError || (result.exitCode !== 0 && (result.exitCode !== 1 || !plan.options.only.length || globalReport.scopePassed));
    const ok = report.scopePassed && !executionFailed;
    return { exitCode: ok ? 0 : 1, payload: { ok, executionFailed, checkedScope: 'entire-theme', reportedFiles: plan.options.only.length ? plan.options.only : 'all', cliExitCode: result.exitCode, stderr: result.stderr, ...report } };
  }
  if (result.exitCode !== 0) return { exitCode: result.exitCode, payload: { ok: false, tool, ...result } };
  if (['theme-push', 'theme-verify'].includes(tool)) {
    const verification = await verify(plan, before);
    return { exitCode: verification.ok ? 0 : 1, payload: { ok: verification.ok, tool, push: tool === 'theme-push' ? result : undefined, verification } };
  }
  return { exitCode: result.exitCode, payload: { ok: true, tool, ...result } };
}

async function main() {
  const { tool, options } = parseArgs(process.argv.slice(2));
  if (tool === 'list' || tool === '--help' || tool === '-h') {
    if (Object.keys(options).length) throw usageError('list takes no options.');
    console.log(JSON.stringify({ tools: catalog, usage: 'shopify-tools <tool> [--named-options] [--dry-run]', runtime: 'Node >=22; Shopify CLI on PATH; JSON output except foreground dev/console' }, null, 2));
    return;
  }
  const { payload, exitCode } = await runTool(tool, options);
  console.log(JSON.stringify(payload, null, 2));
  process.exitCode = exitCode;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main().catch((error) => { console.log(JSON.stringify({ ok: false, error: error.message })); process.exitCode = error.exitCode ?? 1; });
}
