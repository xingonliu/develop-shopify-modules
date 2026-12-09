#!/usr/bin/env node

import { createHash } from 'node:crypto';
import { createReadStream, openAsBlob } from 'node:fs';
import { mkdir, readFile, rename, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import process from 'node:process';
import { pathToFileURL } from 'node:url';

// -- Type definitions
/**
 * @typedef {'READY' | 'PENDING_UPLOAD' | 'PROCESSING' | 'FAILED' | 'UNKNOWN'} ManifestStatus
 * @typedef {{
 *   fileHash: string,
 *   gid: string | null,
 *   cdnUrl: string | null,
 *   status: ManifestStatus,
 *   uploadedAt: string | null
 * }} ManifestEntry
 * @typedef {{
 *   name: string,
 *   filePath: string,
 *   mimeType: string,
 *   resource: 'IMAGE' | 'FILE' | 'VIDEO',
 *   contentType: 'IMAGE' | 'FILE' | 'VIDEO',
 *   size: number,
 *   fileHash: string
 * }} LocalMedia
 * @typedef {{
 *   name: string,
 *   action: 'reused' | 'uploaded' | 'replaced' | 'polled' | 'skipped' | 'failed',
 *   fileHash: string,
 *   gid: string | null,
 *   cdnUrl: string | null,
 *   status: ManifestStatus,
 *   error: string | null
 * }} FileResult
 */

// -- Constants
const API_VERSION = process.env.SHOPIFY_ADMIN_API_VERSION || '2026-10';
const MANIFEST_NAME = 'manifest.json';
const UPLOAD_CONCURRENCY = 3;
const STAGED_BATCH_SIZE = 20;
// One file per mutation gives an unambiguous filename-to-GID checkpoint.
const FILE_CREATE_BATCH_SIZE = 1;
const POLL_INTERVAL_MS = 1000;
const POLL_TIMEOUT_MS = 90_000;
const GRAPHQL_TIMEOUT_MS = 30_000;
const UPLOAD_TIMEOUT_MS = 120_000;
const MISSING_TOKEN_WARNING = '媒体待手动上传';

const MEDIA_BY_EXT = {
  '.png': { mimeType: 'image/png', resource: 'IMAGE', contentType: 'IMAGE' },
  '.jpg': { mimeType: 'image/jpeg', resource: 'IMAGE', contentType: 'IMAGE' },
  '.jpeg': { mimeType: 'image/jpeg', resource: 'IMAGE', contentType: 'IMAGE' },
  '.webp': { mimeType: 'image/webp', resource: 'IMAGE', contentType: 'IMAGE' },
  '.svg': { mimeType: 'image/svg+xml', resource: 'FILE', contentType: 'FILE' },
  '.mp4': { mimeType: 'video/mp4', resource: 'VIDEO', contentType: 'VIDEO' },
};

const BOOLEAN_OPTIONS = new Set(['help', 'json', 'dry-run']);

const HELP = `upload-resources - upload module media to Shopify Files (no npm deps)

Usage:
  upload-resources --dir <resource-dir> --store <store> --only <filename> [--only <filename>] [--dry-run] [--json]

Options:
  --dir     Module resource folder (shopify-development/resources/{schema.name})
  --store   Store domain or handle (example.myshopify.com)
  --only    Exact filename within --dir; repeat to select multiple files (required)
  --dry-run Read-only plan: no network or manifest writes; no token required
  --json    Machine-readable result
  --help    Show this help

Token scopes: read_files, write_files.
Token source: SHOPIFY_ADMIN_ACCESS_TOKEN environment variable only.
API version: SHOPIFY_ADMIN_API_VERSION (default 2026-10).
Missing token is a warning, not a hard failure.
`;

const STAGED_UPLOADS_MUTATION = `mutation stagedUploadsCreate($input: [StagedUploadInput!]!) {
  stagedUploadsCreate(input: $input) {
    stagedTargets {
      url
      resourceUrl
      parameters { name value }
    }
    userErrors { field message }
  }
}`;

const FILE_CREATE_MUTATION = `mutation fileCreate($files: [FileCreateInput!]!) {
  fileCreate(files: $files) {
    files {
      id
      fileStatus
      fileErrors { code message }
      preview { image { url } }
      ... on MediaImage { image { url } }
      ... on GenericFile { url }
      ... on Video { originalSource { url } }
    }
    userErrors { field message }
  }
}`;

const FILE_STATUS_QUERY = `query fileStatus($ids: [ID!]!) {
  nodes(ids: $ids) {
    __typename
    ... on File {
      id
      fileStatus
      fileErrors { code message }
      preview { image { url } }
    }
    ... on MediaImage { image { url } }
    ... on GenericFile { url }
    ... on Video { originalSource { url } }
  }
}`;

// -- Functions
function parseCli(argv) {
  const positionals = [];
  const options = {};

  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];

    if (token === '-h') {
      options.help = true;
      continue;
    }

    if (!token.startsWith('--')) {
      positionals.push(token);
      continue;
    }

    const equalsIndex = token.indexOf('=');
    const name = token.slice(2, equalsIndex === -1 ? undefined : equalsIndex);
    if (!name) {
      throw new Error('Invalid empty option.');
    }

    if (BOOLEAN_OPTIONS.has(name)) {
      if (equalsIndex !== -1) throw usageError(`Option --${name} does not accept a value.`);
      options[name] = true;
      continue;
    }

    const value = equalsIndex === -1 ? argv[index + 1] : token.slice(equalsIndex + 1);
    if (!value || value.startsWith('--')) {
      throw new Error(`Option --${name} requires a value.`);
    }

    if (name === 'only') (options.only ??= []).push(value);
    else options[name] = value;
    if (equalsIndex === -1) index += 1;
  }

  return { positionals, options };
}

function delay(milliseconds) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

function nowIso() {
  return new Date().toISOString();
}

function normalizeStore(value) {
  if (!value) return '';
  let store = String(value).trim();
  store = store.toLowerCase().replace(/^https:\/\//i, '').replace(/\/$/, '');
  store = store.replace(/\.myshopify\.com$/i, '');
  if (!/^[a-z0-9][a-z0-9-]*[a-z0-9]$|^[a-z0-9]$/.test(store)) {
    throw new Error('Invalid --store value.');
  }
  return `${store}.myshopify.com`;
}

function graphqlUrl(store) {
  return `https://${store}/admin/api/${API_VERSION}/graphql.json`;
}

function isDesignReference(name) {
  return name.includes('设计参考图');
}

function hashFile(filePath) {
  return new Promise((resolve, reject) => {
    const hash = createHash('sha256');
    const stream = createReadStream(filePath);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('error', reject);
    stream.on('end', () => resolve(hash.digest('hex')));
  });
}

async function readJson(filePath) {
  try {
    return JSON.parse(await readFile(filePath, 'utf8'));
  } catch (error) {
    if (error?.code === 'ENOENT') return null;
    throw new Error(`Unable to read ${filePath}: ${error.message}`);
  }
}

async function writeJsonAtomic(filePath, value) {
  await mkdir(path.dirname(filePath), { recursive: true });
  const temporary = `${filePath}.${process.pid}.tmp`;
  await writeFile(temporary, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
  await rename(temporary, filePath);
}

function emptyEntry(fileHash, status = 'PENDING_UPLOAD') {
  return {
    fileHash,
    gid: null,
    cdnUrl: null,
    status,
    uploadedAt: null,
  };
}

function canReuse(entry, fileHash) {
  return Boolean(
    entry &&
      entry.fileHash === fileHash &&
      entry.status === 'READY' &&
      entry.cdnUrl,
  );
}

function needsPoll(entry, fileHash) {
  return Boolean(
    entry &&
      entry.fileHash === fileHash &&
      entry.gid &&
      (entry.status === 'PROCESSING' || (entry.status === 'READY' && !entry.cdnUrl)),
  );
}

function formatUserErrors(errors) {
  if (!Array.isArray(errors) || errors.length === 0) return '';
  return errors
    .map((error) => {
      const field = Array.isArray(error.field) ? error.field.join('.') : error.field;
      return field ? `${field}: ${error.message}` : error.message;
    })
    .join('; ');
}

function extractCdnUrl(node) {
  return (
    node?.image?.url ||
    node?.url ||
    node?.originalSource?.url ||
    node?.preview?.image?.url ||
    null
  );
}

function extractFileErrors(node) {
  const errors = node?.fileErrors;
  if (!Array.isArray(errors) || errors.length === 0) return '';
  return errors.map((error) => error.message || error.code).join('; ');
}

async function mapPool(items, limit, worker) {
  const results = new Array(items.length);
  let nextIndex = 0;

  async function run() {
    while (nextIndex < items.length) {
      const index = nextIndex;
      nextIndex += 1;
      results[index] = await worker(items[index], index);
    }
  }

  const workers = Math.min(Math.max(limit, 1), Math.max(items.length, 1));
  await Promise.all(Array.from({ length: workers }, run));
  return results;
}

function chunk(items, size) {
  const groups = [];
  for (let index = 0; index < items.length; index += size) {
    groups.push(items.slice(index, index + size));
  }
  return groups;
}

async function listLocalMedia(dir, selectedNames) {
  if (!selectedNames?.length) throw usageError('At least one --only filename is required.');
  const names = [...new Set(selectedNames)];
  const files = [];

  for (const name of names) {
    if (name.startsWith('.') || /[\\/:*?\[\]{},"<>|\x00-\x1f]/.test(name) || isDesignReference(name)) {
      throw usageError('--only requires an exact media filename without paths, globs or design references.');
    }

    const ext = path.extname(name).toLowerCase();
    const media = MEDIA_BY_EXT[ext];
    if (!media) throw usageError(`Unsupported media file: ${name}`);

    const filePath = path.join(dir, name);
    const info = await stat(filePath);
    if (!info.isFile()) throw usageError(`Not a media file: ${name}`);

    files.push({
      name,
      filePath,
      mimeType: media.mimeType,
      resource: media.resource,
      contentType: media.contentType,
      size: info.size,
      fileHash: await hashFile(filePath),
    });
  }

  files.sort((a, b) => a.name.localeCompare(b.name, 'en'));
  return files;
}

async function adminGraphql(store, token, query, variables) {
  let lastError = null;
  const readOnly = /^\s*query\b/.test(query);
  const attempts = readOnly ? 3 : 1;

  for (let attempt = 0; attempt < attempts; attempt += 1) {
    try {
      const response = await fetch(graphqlUrl(store), {
        method: 'POST',
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/json',
          'X-Shopify-Access-Token': token,
        },
        body: JSON.stringify({ query, variables }),
        signal: AbortSignal.timeout(GRAPHQL_TIMEOUT_MS),
      });

      if (response.status === 429 || response.status >= 500) {
        lastError = new Error(`Shopify Admin API HTTP ${response.status}`);
        if (attempt + 1 < attempts) await delay(1000 * (attempt + 1));
        continue;
      }

      if (response.status === 401) {
        throw new Error('Admin API token 无效或已过期');
      }

      if (response.status === 403) {
        throw new Error('权限不足：token 需要 read_files 与 write_files');
      }

      if (!response.ok) throw new Error(`Shopify Admin API HTTP ${response.status}`);
      const actualVersion = response.headers.get('X-Shopify-API-Version');
      if (actualVersion !== API_VERSION) {
        throw new Error(`API version mismatch: requested ${API_VERSION}, received ${actualVersion || 'missing header'}. Update and validate the configured version before retrying.`);
      }

      const payload = await response.json();
      if (Array.isArray(payload.errors) && payload.errors.length > 0) {
        throw new Error(payload.errors.map((error) => error.message).join('; '));
      }

      return payload.data;
    } catch (error) {
      const aborted = error?.name === 'TimeoutError' || error?.name === 'AbortError';
      if (aborted) {
        lastError = new Error('网络超时：Shopify Admin API 未在时限内响应');
        if (attempt + 1 < attempts) {
          await delay(1000 * (attempt + 1));
          continue;
        }
        throw lastError;
      }
      throw error;
    }
  }

  throw lastError ?? new Error('Shopify Admin API request failed');
}

async function uploadToStagedTarget(localFile, target) {
  if (!target?.url) {
    throw new Error('stagedUploadsCreate 未返回上传地址');
  }

  const blob = await openAsBlob(localFile.filePath, { type: localFile.mimeType });
  const method = 'POST';
  const response = await fetch(target.url, {
    method,
    body: buildStagedForm(target.parameters ?? [], blob, localFile.name),
    signal: AbortSignal.timeout(UPLOAD_TIMEOUT_MS),
  });

  if (!response.ok) {
    const body = await response.text().catch(() => '');
    throw new Error(
      `直传失败 HTTP ${response.status}${body ? `: ${body.slice(0, 240)}` : ''}`,
    );
  }

  if (!target.resourceUrl) {
    throw new Error('stagedUploadsCreate 未返回 resourceUrl');
  }

  return target.resourceUrl;
}

function buildStagedForm(parameters, blob, filename) {
  const form = new FormData();
  for (const parameter of parameters) {
    form.append(parameter.name, parameter.value);
  }
  form.append('file', blob, filename);
  return form;
}

async function createStagedTargets(store, token, files) {
  const targetsByName = new Map();

  for (const group of chunk(files, STAGED_BATCH_SIZE)) {
    const input = group.map((file) => {
      const item = {
        filename: file.name,
        mimeType: file.mimeType,
        httpMethod: 'POST',
        resource: file.resource,
      };
      if (file.resource === 'VIDEO') {
        item.fileSize = String(file.size);
      }
      return item;
    });

    const data = await adminGraphql(store, token, STAGED_UPLOADS_MUTATION, { input });
    const payload = data?.stagedUploadsCreate;
    const userErrors = formatUserErrors(payload?.userErrors);
    if (userErrors) {
      throw new Error(`stagedUploadsCreate: ${userErrors}`);
    }

    const targets = payload?.stagedTargets ?? [];
    if (targets.length !== group.length) {
      throw new Error(
        `stagedUploadsCreate 返回 ${targets.length} 个目标，期望 ${group.length} 个`,
      );
    }

    group.forEach((file, index) => {
      targetsByName.set(file.name, targets[index]);
    });
  }

  return targetsByName;
}

async function createFiles(store, token, items, checkpoint) {
  const created = [];

  for (const group of chunk(items, FILE_CREATE_BATCH_SIZE)) {
    const files = group.map((item) => ({
      filename: item.file.name,
      contentType: item.file.contentType,
      originalSource: item.resourceUrl,
      duplicateResolutionMode: 'REPLACE',
      alt: item.file.name,
    }));

    // Persist uncertain intent before a remote write; never blindly repeat a timed-out mutation.
    for (const item of group) await checkpoint({ file: item.file, node: null, unknown: true });
    const data = await adminGraphql(store, token, FILE_CREATE_MUTATION, { files });
    const payload = data?.fileCreate;
    const globalErrors = formatUserErrors(payload?.userErrors);
    const nodes = payload?.files ?? [];

    for (const [index, item] of group.entries()) {
      const node = nodes[index];
      const nodeErrors = extractFileErrors(node);
      const error = nodeErrors || (node?.fileStatus === 'FAILED' ? 'Shopify 处理失败' : '')
        || (node?.id ? '' : globalErrors || 'fileCreate 未返回文件');
      const result = {
        file: item.file,
        node,
        error: error || null,
        unknown: !node?.id && !globalErrors,
      };
      await checkpoint(result);
      created.push(result);
    }
  }

  return created;
}

async function pollUntilReady(store, token, filesWithIds, checkpoint) {
  const pending = new Map(
    filesWithIds.map((item) => [item.node.id, { ...item, startedAt: Date.now() }]),
  );
  const finished = [];

  while (pending.size > 0) {
    const timedOut = [];
    for (const [id, item] of pending) {
      if (Date.now() - item.startedAt >= POLL_TIMEOUT_MS) {
        timedOut.push(id);
      }
    }

    for (const id of timedOut) {
      const item = pending.get(id);
      finished.push({
        file: item.file,
        node: item.node,
        error: '处理超时：fileStatus 未在时限内变为 READY',
      });
      pending.delete(id);
    }

    if (pending.size === 0) break;

    const ids = [...pending.keys()];
    const data = await adminGraphql(store, token, FILE_STATUS_QUERY, { ids });
    const nodes = data?.nodes ?? [];

    for (const node of nodes) {
      if (!node?.id || !pending.has(node.id)) continue;
      const item = pending.get(node.id);
      const status = node.fileStatus;
      item.node = node;
      const fileError = extractFileErrors(node);
      const cdnUrl = extractCdnUrl(node);

      if (status === 'FAILED' || fileError) {
        const result = {
          file: item.file,
          node,
          error: fileError || 'Shopify 处理失败',
        };
        if (checkpoint) await checkpoint(result);
        finished.push(result);
        pending.delete(node.id);
        continue;
      }

      if (status === 'READY' && cdnUrl) {
        const result = { file: item.file, node, error: null };
        if (checkpoint) await checkpoint(result);
        finished.push(result);
        pending.delete(node.id);
      }
    }

    if (pending.size > 0) {
      await delay(POLL_INTERVAL_MS);
    }
  }

  return finished;
}

function toResult(file, action, entry, error = null) {
  return {
    name: file.name,
    action,
    fileHash: file.fileHash,
    gid: entry?.gid ?? null,
    cdnUrl: entry?.cdnUrl ?? null,
    status: entry?.status ?? 'FAILED',
    error,
  };
}

function entryFromNode(fileHash, node, status = 'READY') {
  return {
    fileHash,
    gid: node?.id ?? null,
    cdnUrl: extractCdnUrl(node),
    status,
    uploadedAt: nowIso(),
  };
}

async function uploadMediaFiles(store, token, files, manifest, save) {
  const results = new Map();
  const previous = structuredClone(manifest);
  const toPoll = [];
  const toUpload = [];

  async function checkpoint(item) {
    const status = item.unknown ? 'UNKNOWN'
      : item.error || item.node?.fileStatus === 'FAILED' ? 'FAILED'
        : item.node?.fileStatus === 'READY' && extractCdnUrl(item.node) ? 'READY'
          : item.node?.id ? 'PROCESSING' : 'FAILED';
    manifest[item.file.name] = entryFromNode(item.file.fileHash, item.node, status);
    if (item.error) manifest[item.file.name].error = item.error;
    await save();
  }

  function record(item, action) {
    const entry = manifest[item.file.name];
    results.set(item.file.name, toResult(item.file, item.error ? 'failed' : action, entry, item.error));
  }

  for (const file of files) {
    const entry = manifest[file.name];
    if (entry?.status === 'UNKNOWN') {
      results.set(file.name, toResult(file, 'failed', entry,
        'Previous fileCreate outcome is unknown. Inspect this filename in the target store and reconcile its GID/status before retrying.'));
    } else if (canReuse(entry, file.fileHash)) {
      results.set(file.name, toResult(file, 'reused', entry));
    } else if (needsPoll(entry, file.fileHash)) {
      toPoll.push({ file, node: { id: entry.gid } });
    } else {
      toUpload.push(file);
    }
  }

  try {
    if (toPoll.length || toUpload.length) {
      // Read first so an unsupported API version is detected before any mutation.
      await adminGraphql(store, token, 'query uploadPreflight { shop { id } }', {});
    }
    if (toPoll.length) {
      for (const item of await pollUntilReady(store, token, toPoll, checkpoint)) record(item, 'polled');
    }
    if (toUpload.length) {
      const targets = await createStagedTargets(store, token, toUpload);
      const outcomes = await mapPool(toUpload, UPLOAD_CONCURRENCY, async (file) => {
        try {
          return { file, resourceUrl: await uploadToStagedTarget(file, targets.get(file.name)) };
        } catch (error) {
          return { file, error: error.message };
        }
      });
      const staged = [];
      for (const outcome of outcomes) {
        if (outcome.error) {
          await checkpoint(outcome);
          record(outcome, 'failed');
        } else staged.push(outcome);
      }
      const created = await createFiles(store, token, staged, checkpoint);
      const pending = [];
      const actionFor = (file) => previous[file.name]?.gid && previous[file.name].fileHash !== file.fileHash
        ? 'replaced' : 'uploaded';
      for (const item of created) {
        if (item.error || manifest[item.file.name].status === 'READY') record(item, actionFor(item.file));
        else pending.push(item);
      }
      if (pending.length) {
        for (const item of await pollUntilReady(store, token, pending, checkpoint)) record(item, actionFor(item.file));
      }
    }
  } catch (error) {
    // Checkpoints survive an exception; preserve known remote IDs for the next poll.
    for (const file of files) {
      if (results.has(file.name)) continue;
      const entry = manifest[file.name];
      if (canReuse(entry, file.fileHash)) {
        const action = previous[file.name]?.fileHash === file.fileHash && previous[file.name]?.status === 'READY'
          ? 'reused' : 'uploaded';
        results.set(file.name, toResult(file, action, entry));
      } else {
        if (!entry || entry.fileHash !== file.fileHash) manifest[file.name] = emptyEntry(file.fileHash, 'FAILED');
        results.set(file.name, toResult(file, 'failed', manifest[file.name], error.message));
      }
    }
  } finally {
    await save();
  }
  return files.map((file) => results.get(file.name));
}

export function selectStoreManifest(existing, store) {
  if (!store) throw usageError('Missing --store. See --help.');
  if (existing != null && (typeof existing !== 'object' || Array.isArray(existing))) {
    throw usageError('Invalid manifest: expected a JSON object.');
  }
  let document;
  if (existing?.version === 2) {
    if (!existing.stores || typeof existing.stores !== 'object' || Array.isArray(existing.stores)) {
      throw usageError('Invalid version 2 manifest: stores must be an object.');
    }
    document = existing;
  } else {
    if (existing && 'version' in existing) throw usageError('Unsupported manifest version.');
    // Legacy entries have no store identity and must not be trusted for reuse.
    document = { version: 2, stores: {}, ...(existing && Object.keys(existing).length ? { legacyUnverified: existing } : {}) };
  }
  document.apiVersion = API_VERSION;
  document.stores[store] ??= { files: {} };
  const entries = document.stores[store].files;
  if (!entries || typeof entries !== 'object' || Array.isArray(entries)) throw usageError('Invalid store files manifest.');
  return { document, entries };
}


function printHuman(payload) {
  if (payload.warning) {
    console.error(`WARNING: ${payload.warning}`);
  }

  console.log(`dir: ${payload.dir}`);
  if (payload.store) console.log(`store: ${payload.store}`);
  console.log(`manifest: ${payload.manifest}`);

  const counts = { reused: 0, uploaded: 0, replaced: 0, polled: 0, skipped: 0, failed: 0 };
  for (const file of payload.files) {
    counts[file.action] = (counts[file.action] ?? 0) + 1;
    const suffix = file.error ? `  error=${file.error}` : file.cdnUrl ? `  ${file.cdnUrl}` : '';
    console.log(`${file.action.padEnd(9)} ${file.name}${suffix}`);
  }

  console.log(
    `summary: reused=${counts.reused} uploaded=${counts.uploaded} replaced=${counts.replaced} polled=${counts.polled} skipped=${counts.skipped} failed=${counts.failed}`,
  );
}

function usageError(message) {
  const error = new Error(message);
  error.exitCode = 2;
  return error;
}

async function main() {
  const { options, positionals } = parseCli(process.argv.slice(2));
  if (positionals.length) throw usageError('Unexpected positional arguments.');

  if (options.help) {
    process.stdout.write(HELP);
    return 0;
  }

  const unexpected = Object.keys(options).filter(
    (name) => !['help', 'json', 'dir', 'store', 'only', 'dry-run'].includes(name),
  );
  if (unexpected.length > 0) {
    throw usageError(unexpected[0] === 'token' ? 'Use SHOPIFY_ADMIN_ACCESS_TOKEN; credential arguments are not accepted.' : `Unsupported option: --${unexpected[0]}`);
  }

  if (!options.dir) {
    throw usageError('Missing --dir. See --help.');
  }

  const dir = path.resolve(options.dir);
  const dirStat = await stat(dir).catch((error) => {
    if (error?.code === 'ENOENT') return null;
    throw error;
  });
  if (!dirStat?.isDirectory()) {
    throw usageError(`Resource directory not found: ${dir}`);
  }

  const manifestPath = path.join(dir, MANIFEST_NAME);
  const files = await listLocalMedia(dir, options.only);
  const token = process.env.SHOPIFY_ADMIN_ACCESS_TOKEN || '';
  const store = options.store
    ? normalizeStore(options.store)
    : process.env.SHOPIFY_STORE
      ? normalizeStore(process.env.SHOPIFY_STORE)
      : '';

  if (!/^\d{4}-(01|04|07|10)$/.test(API_VERSION)) throw usageError('Invalid SHOPIFY_ADMIN_API_VERSION; use YYYY-01/04/07/10.');
  if (!store) throw usageError('Missing --store. See --help.');
  if (options['dry-run']) {
    const plan = { ok: true, dryRun: true, store, dir, apiVersion: API_VERSION,
      duplicateResolutionMode: 'REPLACE',
      files: files.map(({ name, filePath, fileHash, size }) => ({ name, filePath, fileHash, size })) };
    process.stdout.write(`${JSON.stringify(plan, null, 2)}\n`);
    return 0;
  }
  const existingManifest = await readJson(manifestPath);
  const { document, entries: manifest } = selectStoreManifest(existingManifest, store);
  const save = () => writeJsonAtomic(manifestPath, document);

  /** @type {FileResult[]} */
  let results = [];
  let warning = null;
  let skippedMissingToken = false;

  if (files.length === 0) {
    await save();
  } else if (!token) {
    skippedMissingToken = true;
    warning = `${MISSING_TOKEN_WARNING}：未配置 Admin API token（SHOPIFY_ADMIN_ACCESS_TOKEN）`;
    for (const file of files) {
      const previous = manifest[file.name];
      if (canReuse(previous, file.fileHash)) {
        results.push(toResult(file, 'reused', previous));
        continue;
      }
      const entry = previous?.status === 'UNKNOWN' || previous?.fileHash === file.fileHash
        ? previous : emptyEntry(file.fileHash, 'PENDING_UPLOAD');
      manifest[file.name] = entry;
      results.push(toResult(file, 'skipped', entry, MISSING_TOKEN_WARNING));
    }
    await save();
  } else {
    results = await uploadMediaFiles(store, token, files, manifest, save);
  }

  const failed = results.some((file) => file.action === 'failed');
  const payload = {
    ok: !failed,
    skippedMissingToken,
    warning,
    dir,
    store,
    apiVersion: API_VERSION,
    manifest: manifestPath,
    files: results,
  };

  if (options.json) {
    process.stdout.write(`${JSON.stringify(payload, null, 2)}\n`);
  } else {
    printHuman(payload);
  }

  return failed ? 1 : 0;
}

// Importing helpers in local regression tests must not execute the CLI.
if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) main()
  .then((code) => {
    process.exitCode = code;
  })
  .catch((error) => {
    const exitCode = error.exitCode ?? 1;
    const payload = {
      ok: false,
      skippedMissingToken: false,
      warning: null,
      error: error.message,
      files: [],
    };
    if (process.argv.includes('--json')) {
      process.stdout.write(`${JSON.stringify(payload, null, 2)}\n`);
    } else {
      console.error(error.message);
      if (exitCode === 2) console.error('See upload-resources --help.');
    }
    process.exitCode = exitCode;
  });
