import { access, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const BOOLEAN_OPTIONS = new Set([
  'full-page',
  'headless',
  'help',
  'json',
  'mobile',
  'no-wait',
  'reuse',
  'touch',
  'visible',
]);

export function parseCli(argv) {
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

    if (equalsIndex !== -1) {
      options[name] = token.slice(equalsIndex + 1);
      continue;
    }

    if (BOOLEAN_OPTIONS.has(name)) {
      options[name] = true;
      continue;
    }

    const value = argv[index + 1];
    if (value === undefined || value.startsWith('--')) {
      throw new Error(`Option --${name} requires a value.`);
    }

    options[name] = value;
    index += 1;
  }

  return {
    command: positionals.shift() ?? 'help',
    positionals,
    options,
  };
}

export function assertAllowedOptions(options, allowed) {
  const allowedSet = new Set(['help', 'json', 'profile', ...allowed]);
  const unexpected = Object.keys(options).filter((name) => !allowedSet.has(name));
  if (unexpected.length > 0) {
    throw new Error(`Unsupported option: --${unexpected[0]}`);
  }
}

export function parseInteger(value, label, { min = 1, max = 100_000 } = {}) {
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < min || parsed > max) {
    throw new Error(`${label} must be an integer from ${min} to ${max}.`);
  }
  return parsed;
}

export function parseNumber(value, label, { min = 0.1, max = 10 } = {}) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < min || parsed > max) {
    throw new Error(`${label} must be a number from ${min} to ${max}.`);
  }
  return parsed;
}

export function validateProfileName(value = 'darkrim') {
  if (!/^[a-zA-Z0-9_-]{1,48}$/.test(value)) {
    throw new Error('Profile must contain only letters, numbers, underscore, or hyphen (max 48).');
  }
  return value;
}

export function normalizeNavigationUrl(value) {
  if (!value) {
    throw new Error('A URL is required.');
  }

  let candidate = value;
  if (/^(localhost|127\.0\.0\.1|\[::1\])(?::\d+)?(?:\/|$)/i.test(candidate)) {
    candidate = `http://${candidate}`;
  }

  let url;
  try {
    url = new URL(candidate);
  } catch {
    throw new Error(`Invalid URL: ${value}`);
  }

  if (!['http:', 'https:', 'about:'].includes(url.protocol)) {
    throw new Error('QuickView only opens http, https, and about URLs.');
  }

  return url.href;
}

export function getProfilePaths(profile) {
  const base = process.env.QUICKVIEW_HOME
    ? path.resolve(process.env.QUICKVIEW_HOME)
    : path.join(process.env.LOCALAPPDATA ?? os.tmpdir(), 'QuickView');
  const root = path.join(base, 'profiles', profile);

  return {
    base,
    root,
    userData: path.join(root, 'user-data'),
    stateFile: path.join(root, 'state.json'),
    activePortFile: path.join(root, 'user-data', 'DevToolsActivePort'),
  };
}

export async function detectEdge(explicitPath) {
  const candidates = [
    explicitPath,
    process.env.QUICKVIEW_EDGE_PATH,
    process.env['PROGRAMFILES(X86)']
      ? path.join(process.env['PROGRAMFILES(X86)'], 'Microsoft', 'Edge', 'Application', 'msedge.exe')
      : undefined,
    process.env.PROGRAMFILES
      ? path.join(process.env.PROGRAMFILES, 'Microsoft', 'Edge', 'Application', 'msedge.exe')
      : undefined,
    process.env.LOCALAPPDATA
      ? path.join(process.env.LOCALAPPDATA, 'Microsoft', 'Edge', 'Application', 'msedge.exe')
      : undefined,
  ].filter(Boolean);

  for (const candidate of candidates) {
    try {
      await access(candidate);
      return path.resolve(candidate);
    } catch {
      // Continue through the known Edge install locations.
    }
  }

  throw new Error('Microsoft Edge was not found. Pass --edge <path> or set QUICKVIEW_EDGE_PATH.');
}

export function buildEdgeArguments({ userData, headless = false }) {
  const args = [
    '--remote-debugging-address=127.0.0.1',
    '--remote-debugging-port=0',
    '--remote-allow-origins=*',
    `--user-data-dir=${userData}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-extensions',
    '--disable-component-extensions-with-background-pages',
    '--disable-sync',
    '--disable-features=msEdgeFirstRunExperience',
  ];

  if (headless) {
    args.push('--headless=new', 'about:blank');
  } else {
    args.push('--app=about:blank');
  }

  return args;
}

export async function prepareProfile(paths) {
  await mkdir(paths.userData, { recursive: true });
}

export async function readJson(filePath) {
  try {
    return JSON.parse(await readFile(filePath, 'utf8'));
  } catch (error) {
    if (error?.code === 'ENOENT') return null;
    throw new Error(`Unable to read ${filePath}: ${error.message}`);
  }
}

export async function writeJsonAtomic(filePath, value) {
  await mkdir(path.dirname(filePath), { recursive: true });
  const temporary = `${filePath}.${process.pid}.tmp`;
  await writeFile(temporary, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
  await rename(temporary, filePath);
}

export async function removeFile(filePath) {
  await rm(filePath, { force: true });
}

export function delay(milliseconds) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

export function readPngSize(buffer) {
  const signature = '89504e470d0a1a0a';
  if (buffer.length < 24 || buffer.subarray(0, 8).toString('hex') !== signature) {
    return null;
  }
  return {
    width: buffer.readUInt32BE(16),
    height: buffer.readUInt32BE(20),
  };
}
