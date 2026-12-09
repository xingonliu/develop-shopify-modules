#!/usr/bin/env node

import { spawn } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import process from 'node:process';

import { evaluate, withCdp } from './lib/cdp.mjs';
import { loadLocalMedia, withLocalMedia } from './lib/local-media.mjs';
import {
  assertAllowedOptions,
  buildEdgeArguments,
  delay,
  detectEdge,
  getProfilePaths,
  normalizeNavigationUrl,
  parseCli,
  parseInteger,
  parseNumber,
  prepareProfile,
  readJson,
  readPngSize,
  removeFile,
  validateProfileName,
  writeJsonAtomic,
} from './lib/utils.mjs';

const DEFAULT_TIMEOUT = 15_000;
const PAINT_SETTLE_EXPRESSION = `new Promise((resolve) => {
  let settled = false;
  const finish = () => {
    if (settled) return;
    settled = true;
    resolve();
  };
  setTimeout(finish, 250);
  requestAnimationFrame(() => requestAnimationFrame(finish));
})`;
const PRIMARY_SCROLL_CONTAINER_FUNCTION = `() => {
  const root = document.scrollingElement ?? document.documentElement;
  const minimumHeight = Math.min(200, window.innerHeight * 0.4);
  const minimumWidth = Math.min(200, window.innerWidth * 0.4);
  const candidates = [root, ...document.querySelectorAll('*')];
  let best = root;
  let bestScore = -1;

  for (const element of candidates) {
    if (!(element instanceof Element)) continue;
    const range = element.scrollHeight - element.clientHeight;
    if (range <= 1 || element.clientHeight < minimumHeight || element.clientWidth < minimumWidth) continue;
    if (element !== root) {
      const overflowY = getComputedStyle(element).overflowY;
      if (!['auto', 'scroll', 'overlay'].includes(overflowY)) continue;
    }
    const coverage = Math.min(1, element.clientHeight / window.innerHeight)
      * Math.min(1, element.clientWidth / window.innerWidth);
    // Prefer containers that substantially cover the viewport, then choose the one with
    // the largest real scroll range. This prevents a barely-scrollable document root from
    // outranking a full-height app/theme wrapper just because of scrollbar width.
    const score = (coverage >= 0.65 ? 1_000_000_000 : 0) + range * 1_000 + coverage;
    if (score > bestScore) {
      best = element;
      bestScore = score;
    }
  }

  return best;
}`;

const HELP = `QuickView - small local Edge/CDP visual test controller

Usage:
  quickview snap URL FILE --width WIDTH --height HEIGHT [--mobile] [--touch] [--media-map FILE]
  quickview start [--headless] [--profile NAME] [--edge PATH]
  quickview open URL [--profile NAME]
  quickview viewport WIDTH HEIGHT [--dpr NUMBER] [--mobile] [--touch]
  quickview window WIDTH HEIGHT
  quickview scroll Y|SELECTOR
  quickview screenshot FILE [--selector CSS | --full-page] [--no-wait]
  quickview status
  quickview close

Global options:
  --profile NAME   Isolated persistent profile (default: darkrim)
  --timeout MS     Command timeout (default: 15000)
  --json           Machine-readable output
  -h, --help       Show help

Examples:
  quickview snap http://127.0.0.1:9292/products/example D:\\qa\\desktop.png --width 1920 --height 945
  quickview snap http://127.0.0.1:9292/products/example D:\\qa\\mobile.png --width 390 --height 844 --mobile --touch
  quickview start --profile darkrim --headless
  quickview open http://127.0.0.1:9292/products/example
  quickview viewport 1690 1100
  quickview screenshot D:\\qa\\desktop.png
  quickview viewport 390 844 --mobile --touch
  quickview scroll "#shopify-section-template--123"
  quickview screenshot D:\\qa\\mobile-section.png --selector "#shopify-section-template--123"
`;

function commandTimeout(options) {
  return options.timeout === undefined
    ? DEFAULT_TIMEOUT
    : parseInteger(options.timeout, 'Timeout', { min: 250, max: 300_000 });
}

async function tryJsonEndpoint(port, endpoint, timeout = 2_000) {
  try {
    const response = await fetch(`http://127.0.0.1:${port}${endpoint}`, {
      signal: AbortSignal.timeout(timeout),
    });
    if (!response.ok) return null;
    return await response.json();
  } catch {
    return null;
  }
}

async function discoverRunningState(profile, paths) {
  const saved = await readJson(paths.stateFile);
  if (saved?.port) {
    const version = await tryJsonEndpoint(saved.port, '/json/version');
    if (version?.webSocketDebuggerUrl) {
      return {
        ...saved,
        profile,
        browserWebSocketUrl: version.webSocketDebuggerUrl,
        browserVersion: version.Browser,
        protocolVersion: version['Protocol-Version'],
      };
    }
  }

  try {
    const [portLine] = (await readFile(paths.activePortFile, 'utf8')).trim().split(/\r?\n/);
    const port = Number(portLine);
    if (Number.isInteger(port) && port > 0) {
      const version = await tryJsonEndpoint(port, '/json/version');
      if (version?.webSocketDebuggerUrl) {
        const recovered = {
          ...saved,
          profile,
          port,
          browserWebSocketUrl: version.webSocketDebuggerUrl,
          browserVersion: version.Browser,
          protocolVersion: version['Protocol-Version'],
          recoveredAt: new Date().toISOString(),
        };
        await writeJsonAtomic(paths.stateFile, recovered);
        return recovered;
      }
    }
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error;
  }

  return null;
}

async function waitForBrowser(profile, paths, timeout) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const state = await discoverRunningState(profile, paths);
    if (state) return state;
    await delay(50);
  }
  throw new Error(`Edge did not expose its CDP endpoint within ${timeout}ms.`);
}

async function startBrowser(profile, paths, options, timeout) {
  const current = await discoverRunningState(profile, paths);
  if (current) return { state: current, alreadyRunning: true };

  await prepareProfile(paths);
  // A stale DevToolsActivePort file must not be mistaken for the process being launched now.
  await removeFile(paths.activePortFile);

  const edgePath = await detectEdge(options.edge);
  const headless = Boolean(options.headless);
  const args = buildEdgeArguments({ userData: paths.userData, headless });
  const child = spawn(edgePath, args, {
    detached: true,
    stdio: 'ignore',
    windowsHide: headless,
  });
  child.unref();

  const state = await waitForBrowser(profile, paths, timeout);
  const completeState = {
    ...state,
    profile,
    edgePath,
    headless,
    launcherPid: child.pid,
    startedAt: new Date().toISOString(),
  };
  await writeJsonAtomic(paths.stateFile, completeState);
  await ensurePageTarget(completeState, paths, timeout);
  return { state: completeState, alreadyRunning: false };
}

async function requireBrowser(profile, paths) {
  const state = await discoverRunningState(profile, paths);
  if (!state) {
    throw new Error(`QuickView profile "${profile}" is not running. Run: quickview start --profile ${profile}`);
  }
  return state;
}

async function listTargets(state, timeout = 2_000) {
  return await tryJsonEndpoint(state.port, '/json/list', timeout) ?? [];
}

async function ensurePageTarget(state, paths, timeout) {
  let targets = await listTargets(state, timeout);
  let target = targets.find((item) => item.type === 'page' && item.id === state.targetId);

  if (!target) {
    const created = await withCdp(state.browserWebSocketUrl, (client) => (
      client.call('Target.createTarget', {
        url: 'about:blank#quickview-owned',
        background: false,
      }, timeout)
    ), { timeout });
    const deadline = Date.now() + timeout;
    while (!target && Date.now() < deadline) {
      targets = await listTargets(state, Math.min(timeout, 2_000));
      target = targets.find((item) => item.type === 'page' && item.id === created.targetId);
      if (!target) await delay(25);
    }
  }

  if (!target?.webSocketDebuggerUrl) {
    throw new Error('QuickView could not find or create a controllable page target.');
  }

  if (state.targetId !== target.id) {
    state.targetId = target.id;
    await writeJsonAtomic(paths.stateFile, state);
  }

  return target;
}

async function withPage(state, paths, timeout, callback) {
  const target = await ensurePageTarget(state, paths, timeout);
  return await withCdp(target.webSocketDebuggerUrl, (client) => callback(client, target), { timeout });
}

async function waitForPageReady(client, timeout, { allImages = false } = {}) {
  const deadline = Date.now() + timeout;
  let readyState = 'unknown';

  while (Date.now() < deadline) {
    try {
      readyState = await evaluate(client, 'document.readyState', { timeout: 2_000 });
      if (readyState === 'complete') break;
    } catch {
      // Navigation can briefly destroy the execution context; retry until the deadline.
    }
    await delay(75);
  }

  if (readyState !== 'complete') {
    throw new Error(`Page did not reach document.readyState=complete within ${timeout}ms.`);
  }

  const remaining = Math.max(500, deadline - Date.now());
  return await evaluate(client, `
    (async () => {
      const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
      const fontSettleLimit = ${Math.min(4_000, remaining)};
      const imageSettleLimit = ${Math.min(1_000, remaining)};
      const fontsReady = document.fonts?.ready
        ? Promise.resolve(document.fonts.ready)
        : Promise.resolve();
      const pendingImages = [...document.images]
        .filter((image) => {
          if (image.complete) return false;
          if (${JSON.stringify(allImages)}) return true;
          const rect = image.getBoundingClientRect();
          return rect.width > 0 && rect.height > 0
            && rect.bottom >= 0 && rect.right >= 0
            && rect.top <= window.innerHeight && rect.left <= window.innerWidth;
        })
        .map((image) => new Promise((resolve) => {
          if (image.complete) {
            resolve();
            return;
          }
          image.addEventListener('load', resolve, { once: true });
          image.addEventListener('error', resolve, { once: true });
          if (image.complete) resolve();
        }));
      await Promise.all([
        Promise.race([fontsReady, pause(fontSettleLimit)]),
        Promise.race([Promise.all(pendingImages), pause(imageSettleLimit)])
      ]);
      // requestAnimationFrame can be suspended for a hidden/headless target. It is only
      // a paint-settle hint here, so never let it block navigation or screenshots.
      await Promise.race([
        new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
        pause(250)
      ]);
      return {
        readyState: document.readyState,
        images: document.images.length,
        incompleteImages: [...document.images].filter((image) => !image.complete).length,
        fonts: document.fonts?.status ?? 'unsupported'
      };
    })()
  `, { awaitPromise: true, timeout: remaining });
}

async function applyViewport(client, viewport, timeout) {
  await client.call('Emulation.setDeviceMetricsOverride', {
    width: viewport.width,
    height: viewport.height,
    deviceScaleFactor: viewport.dpr,
    mobile: viewport.mobile,
    screenWidth: viewport.width,
    screenHeight: viewport.height,
  }, timeout);
  await client.call('Emulation.setTouchEmulationEnabled', {
    enabled: viewport.touch,
    maxTouchPoints: viewport.touch ? 5 : 1,
  }, timeout);
}

async function currentPageMetrics(client, timeout) {
  return await evaluate(client, `(() => {
    const getPrimaryScrollContainer = ${PRIMARY_SCROLL_CONTAINER_FUNCTION};
    const scrollContainer = getPrimaryScrollContainer();
    const root = document.scrollingElement ?? document.documentElement;
    const scrollContainerName = scrollContainer === root
      ? 'document.scrollingElement'
      : scrollContainer.id
        ? '#' + scrollContainer.id
        : scrollContainer.classList.length > 0
          ? '.' + [...scrollContainer.classList].join('.')
          : scrollContainer.tagName.toLowerCase();
    return {
      url: location.href,
      title: document.title,
      width: window.innerWidth,
      height: window.innerHeight,
      dpr: window.devicePixelRatio,
      scrollX: scrollContainer.scrollLeft,
      scrollY: scrollContainer.scrollTop,
      windowScrollX: window.scrollX,
      windowScrollY: window.scrollY,
      scrollContainer: scrollContainerName,
      scrollHeight: scrollContainer.scrollHeight,
      scrollClientHeight: scrollContainer.clientHeight,
      readyState: document.readyState
    };
  })()`, { timeout });
}

async function setViewportForState(state, paths, timeout, viewport) {
  const metrics = await withPage(state, paths, timeout, async (client) => {
    await applyViewport(client, viewport, timeout);
    await delay(50);
    return await currentPageMetrics(client, timeout);
  });
  state.viewport = viewport;
  await writeJsonAtomic(paths.stateFile, state);
  return metrics;
}

async function openUrlForState(state, paths, timeout, url, { reuse = false } = {}) {
  const result = await withPage(state, paths, timeout, async (client) => {
    await client.call('Page.enable', {}, timeout);
    await client.call('Runtime.enable', {}, timeout);
    if (state.viewport) await applyViewport(client, state.viewport, timeout);

    const before = await currentPageMetrics(client, timeout);
    let navigated = true;
    if (reuse && before.url === url) {
      navigated = false;
    } else {
      const navigation = await client.call('Page.navigate', { url }, timeout);
      if (navigation.errorText) throw new Error(`Navigation failed: ${navigation.errorText}`);
    }

    const readiness = await waitForPageReady(client, timeout);
    return { navigated, readiness, metrics: await currentPageMetrics(client, timeout) };
  });
  state.lastUrl = result.metrics.url;
  await writeJsonAtomic(paths.stateFile, state);
  return result;
}

async function captureForState(state, paths, timeout, {
  outputPath,
  selector,
  fullPage = false,
  noWait = false,
  skipInitialWait = false,
  localMedia,
}) {
  const capture = await withPage(state, paths, timeout, async (client) => {
    // Emulation belongs to the CDP session; capture uses a new connection after navigation.
    if (state.viewport) await applyViewport(client, state.viewport, timeout);
    return await withLocalMedia(client, localMedia, timeout, async () => {
      await client.call('Page.enable', {}, timeout);
      if (!noWait && !skipInitialWait) {
        await waitForPageReady(client, timeout, { allImages: fullPage });
      }

      let clip;
      let mode = 'viewport';
      let selection;
      if (selector) {
        const serializedSelector = JSON.stringify(selector);
        await evaluate(client, `(() => {
          const element = document.querySelector(${serializedSelector});
          if (!element) throw new Error('Selector not found: ' + ${serializedSelector});
          element.scrollIntoView({ block: 'start', inline: 'nearest', behavior: 'instant' });
        })()`, { timeout });
        await evaluate(client, PAINT_SETTLE_EXPRESSION, { awaitPromise: true, timeout });
        if (!noWait) await waitForPageReady(client, timeout);
        selection = await evaluate(client, `(() => {
          const getPrimaryScrollContainer = ${PRIMARY_SCROLL_CONTAINER_FUNCTION};
          const scrollContainer = getPrimaryScrollContainer();
          const root = document.scrollingElement ?? document.documentElement;
          const element = document.querySelector(${serializedSelector});
          const rect = element.getBoundingClientRect();
          if (rect.width <= 0 || rect.height <= 0) throw new Error('Selector has no visible capture area.');

          if (scrollContainer === root) {
            return {
              clip: {
                x: rect.left + window.scrollX,
                y: rect.top + window.scrollY,
                width: rect.width,
                height: rect.height,
                scale: 1
              },
              element: { width: rect.width, height: rect.height },
              clippedToScrollViewport: false,
              scrollContainer: 'document.scrollingElement'
            };
          }

          const containerRect = scrollContainer.getBoundingClientRect();
          const left = Math.max(rect.left, containerRect.left, 0);
          const top = Math.max(rect.top, containerRect.top, 0);
          const right = Math.min(rect.right, containerRect.right, window.innerWidth);
          const bottom = Math.min(rect.bottom, containerRect.bottom, window.innerHeight);
          if (right <= left || bottom <= top) throw new Error('Selector is outside the visible scroll viewport.');
          return {
            clip: {
              x: left + window.scrollX,
              y: top + window.scrollY,
              width: right - left,
              height: bottom - top,
              scale: 1
            },
            element: { width: rect.width, height: rect.height },
            clippedToScrollViewport: right - left < rect.width || bottom - top < rect.height,
            scrollContainer: scrollContainer.id
              ? '#' + scrollContainer.id
              : scrollContainer.classList.length > 0
                ? '.' + [...scrollContainer.classList].join('.')
                : scrollContainer.tagName.toLowerCase()
          };
        })()`, { timeout });
        clip = selection.clip;
        mode = 'selector';
      } else if (fullPage) {
        const layout = await client.call('Page.getLayoutMetrics', {}, timeout);
        const content = layout.cssContentSize ?? layout.contentSize;
        clip = { x: 0, y: 0, width: content.width, height: content.height, scale: 1 };
        mode = 'full-page';
      }

      const response = await client.call('Page.captureScreenshot', {
        format: 'png',
        fromSurface: true,
        captureBeyondViewport: mode !== 'viewport',
        ...(clip ? { clip } : {}),
      }, timeout);
      return { buffer: Buffer.from(response.data, 'base64'), mode, selection };
    });
  });

  await mkdir(path.dirname(outputPath), { recursive: true });
  await writeFile(outputPath, capture.buffer);
  return {
    file: outputPath,
    mode: capture.mode,
    bytes: capture.buffer.length,
    image: readPngSize(capture.buffer),
    ...(capture.selection ? { selection: capture.selection } : {}),
    ...(capture.localMedia ? { localMedia: capture.localMedia } : {}),
  };
}

function printResult(result, message, json) {
  if (json) {
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  } else {
    process.stdout.write(`${message}\n`);
  }
}

async function run() {
  const parsed = parseCli(process.argv.slice(2));
  const { command, positionals, options } = parsed;

  if (command === 'help' || options.help) {
    process.stdout.write(HELP);
    return;
  }

  const profile = validateProfileName(options.profile);
  const paths = getProfilePaths(profile);
  const timeout = commandTimeout(options);
  const json = Boolean(options.json);

  switch (command) {
    case 'snap': {
      assertAllowedOptions(options, [
        'dpr', 'edge', 'full-page', 'height', 'mobile', 'no-wait', 'reuse',
        'selector', 'timeout', 'touch', 'visible', 'width', 'media-map',
      ]);
      if (positionals.length !== 2) {
        throw new Error('Usage: quickview snap URL FILE --width WIDTH --height HEIGHT');
      }
      if (options.width === undefined || options.height === undefined) {
        throw new Error('snap requires --width and --height for a deterministic screenshot.');
      }
      if (options.selector && options['full-page']) {
        throw new Error('--selector and --full-page cannot be used together.');
      }

      const startedAt = Date.now();
      const url = normalizeNavigationUrl(positionals[0]);
      const outputPath = path.resolve(positionals[1]);
      const localMedia = options['media-map'] ? await loadLocalMedia(options['media-map']) : undefined;
      const viewport = {
        width: parseInteger(options.width, 'Viewport width', { min: 100, max: 10_000 }),
        height: parseInteger(options.height, 'Viewport height', { min: 100, max: 10_000 }),
        dpr: options.dpr === undefined ? 1 : parseNumber(options.dpr, 'DPR', { min: 0.5, max: 5 }),
        mobile: Boolean(options.mobile),
        touch: Boolean(options.touch || options.mobile),
      };

      let state = await discoverRunningState(profile, paths);
      let browserStarted = false;
      if (!state) {
        const started = await startBrowser(profile, paths, {
          edge: options.edge,
          headless: !options.visible,
        }, timeout);
        state = started.state;
        browserStarted = !started.alreadyRunning;
      }

      const viewportMetrics = await setViewportForState(state, paths, timeout, viewport);
      const page = await openUrlForState(state, paths, timeout, url, { reuse: Boolean(options.reuse) });
      const capture = await captureForState(state, paths, timeout, {
        outputPath,
        selector: options.selector,
        fullPage: Boolean(options['full-page']),
        noWait: Boolean(options['no-wait']),
        skipInitialWait: !options['full-page'],
        localMedia,
      });
      const elapsedMs = Date.now() - startedAt;

      printResult({
        ok: true,
        command,
        profile,
        browserStarted,
        browserReused: !browserStarted,
        navigated: page.navigated,
        elapsedMs,
        file: capture.file,
        image: capture.image,
        viewport,
        viewportMetrics,
        page: page.metrics,
        screenshot: capture,
      }, `Snap ready in ${elapsedMs}ms: ${capture.file} (${capture.image?.width ?? '?'}x${capture.image?.height ?? '?'})`, json);
      break;
    }

    case 'start': {
      assertAllowedOptions(options, ['edge', 'headless', 'timeout']);
      if (positionals.length > 0) throw new Error('start does not accept positional arguments.');
      const { state, alreadyRunning } = await startBrowser(profile, paths, options, timeout);
      printResult({
        ok: true,
        command,
        profile,
        alreadyRunning,
        headless: Boolean(state.headless),
        port: state.port,
        browser: state.browserVersion,
      }, alreadyRunning
        ? `QuickView profile "${profile}" is already running on port ${state.port}.`
        : `QuickView started profile "${profile}" on port ${state.port}.`, json);
      break;
    }

    case 'open': {
      assertAllowedOptions(options, ['timeout']);
      if (positionals.length !== 1) throw new Error('Usage: quickview open URL');
      const url = normalizeNavigationUrl(positionals[0]);
      const state = await requireBrowser(profile, paths);
      const result = await openUrlForState(state, paths, timeout, url);
      printResult({ ok: true, command, profile, ...result }, `Opened ${result.metrics.url} (${result.metrics.width}x${result.metrics.height}).`, json);
      break;
    }

    case 'viewport': {
      assertAllowedOptions(options, ['dpr', 'mobile', 'timeout', 'touch']);
      if (positionals.length !== 2) throw new Error('Usage: quickview viewport WIDTH HEIGHT');
      const viewport = {
        width: parseInteger(positionals[0], 'Viewport width', { min: 100, max: 10_000 }),
        height: parseInteger(positionals[1], 'Viewport height', { min: 100, max: 10_000 }),
        dpr: options.dpr === undefined ? 1 : parseNumber(options.dpr, 'DPR', { min: 0.5, max: 5 }),
        mobile: Boolean(options.mobile),
        touch: Boolean(options.touch || options.mobile),
      };
      const state = await requireBrowser(profile, paths);
      const metrics = await setViewportForState(state, paths, timeout, viewport);
      printResult({ ok: true, command, profile, viewport, metrics }, `Viewport set to ${metrics.width}x${metrics.height} at DPR ${metrics.dpr}.`, json);
      break;
    }

    case 'window': {
      assertAllowedOptions(options, ['timeout']);
      if (positionals.length !== 2) throw new Error('Usage: quickview window WIDTH HEIGHT');
      const width = parseInteger(positionals[0], 'Window width', { min: 200, max: 10_000 });
      const height = parseInteger(positionals[1], 'Window height', { min: 200, max: 10_000 });
      const state = await requireBrowser(profile, paths);
      const target = await ensurePageTarget(state, paths, timeout);
      const result = await withCdp(state.browserWebSocketUrl, async (client) => {
        const windowInfo = await client.call('Browser.getWindowForTarget', { targetId: target.id }, timeout);
        await client.call('Browser.setWindowBounds', {
          windowId: windowInfo.windowId,
          bounds: { windowState: 'normal' },
        }, timeout);
        await client.call('Browser.setWindowBounds', {
          windowId: windowInfo.windowId,
          bounds: { width, height },
        }, timeout);
        return await client.call('Browser.getWindowBounds', { windowId: windowInfo.windowId }, timeout);
      }, { timeout });
      printResult({ ok: true, command, profile, window: result.bounds }, `Window set to ${result.bounds.width}x${result.bounds.height}.`, json);
      break;
    }

    case 'scroll': {
      assertAllowedOptions(options, ['timeout']);
      if (positionals.length !== 1) throw new Error('Usage: quickview scroll Y|SELECTOR');
      const targetValue = positionals[0];
      const state = await requireBrowser(profile, paths);
      const metrics = await withPage(state, paths, timeout, async (client) => {
        if (/^-?\d+(?:\.\d+)?$/.test(targetValue)) {
          const y = Number(targetValue);
          await evaluate(client, `(() => {
            const getPrimaryScrollContainer = ${PRIMARY_SCROLL_CONTAINER_FUNCTION};
            getPrimaryScrollContainer().scrollTo({ top: ${JSON.stringify(y)}, behavior: 'instant' });
          })()`, { timeout });
        } else {
          const selector = JSON.stringify(targetValue);
          await evaluate(client, `(() => {
            const element = document.querySelector(${selector});
            if (!element) throw new Error('Selector not found: ' + ${selector});
            element.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' });
          })()`, { timeout });
        }
        await evaluate(client, PAINT_SETTLE_EXPRESSION, {
          awaitPromise: true,
          timeout,
        });
        return await currentPageMetrics(client, timeout);
      });
      printResult({ ok: true, command, profile, metrics }, `Scrolled to y=${metrics.scrollY}.`, json);
      break;
    }

    case 'screenshot': {
      assertAllowedOptions(options, ['full-page', 'no-wait', 'selector', 'timeout']);
      if (positionals.length !== 1) throw new Error('Usage: quickview screenshot FILE');
      if (options.selector && options['full-page']) {
        throw new Error('--selector and --full-page cannot be used together.');
      }

      const outputPath = path.resolve(positionals[0]);
      const state = await requireBrowser(profile, paths);
      const capture = await captureForState(state, paths, timeout, {
        outputPath,
        selector: options.selector,
        fullPage: Boolean(options['full-page']),
        noWait: Boolean(options['no-wait']),
      });
      printResult({
        ok: true,
        command,
        profile,
        ...capture,
      }, `Saved ${capture.mode} screenshot ${capture.image ? `${capture.image.width}x${capture.image.height} ` : ''}to ${outputPath}.`, json);
      break;
    }

    case 'status': {
      assertAllowedOptions(options, ['timeout']);
      if (positionals.length > 0) throw new Error('status does not accept positional arguments.');
      const state = await discoverRunningState(profile, paths);
      if (!state) {
        printResult({ ok: true, command, profile, running: false }, `QuickView profile "${profile}" is stopped.`, json);
        break;
      }

      let metrics = null;
      try {
        metrics = await withPage(state, paths, Math.min(timeout, 3_000), (client) => (
          currentPageMetrics(client, Math.min(timeout, 3_000))
        ));
      } catch {
        // Browser-level status is still useful if a page is currently navigating or crashed.
      }
      printResult({
        ok: true,
        command,
        profile,
        running: true,
        headless: Boolean(state.headless),
        port: state.port,
        browser: state.browserVersion,
        protocol: state.protocolVersion,
        viewport: state.viewport ?? null,
        page: metrics,
      }, `QuickView profile "${profile}" is running on port ${state.port}${metrics ? ` at ${metrics.url}` : ''}.`, json);
      break;
    }

    case 'close': {
      assertAllowedOptions(options, ['timeout']);
      if (positionals.length > 0) throw new Error('close does not accept positional arguments.');
      const state = await discoverRunningState(profile, paths);
      if (!state) {
        await removeFile(paths.stateFile);
        printResult({ ok: true, command, profile, alreadyStopped: true }, `QuickView profile "${profile}" is already stopped.`, json);
        break;
      }

      try {
        await withCdp(state.browserWebSocketUrl, (client) => client.call('Browser.close', {}, timeout), { timeout });
      } catch (error) {
        if (!/closed|failed/i.test(error.message)) throw error;
      }
      await removeFile(paths.stateFile);
      printResult({ ok: true, command, profile, alreadyStopped: false }, `QuickView closed profile "${profile}".`, json);
      break;
    }

    default:
      throw new Error(`Unknown command: ${command}\nRun quickview --help for usage.`);
  }
}

run().catch((error) => {
  const json = process.argv.includes('--json');
  if (json) {
    process.stderr.write(`${JSON.stringify({ ok: false, error: error.message }, null, 2)}\n`);
  } else {
    process.stderr.write(`QuickView error: ${error.message}\n`);
  }
  process.exitCode = 1;
});
