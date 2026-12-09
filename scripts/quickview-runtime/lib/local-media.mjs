import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { evaluate } from './cdp.mjs';

// -- Constants
const IMAGE_TYPES = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.svg': 'image/svg+xml' };
const IMAGE_ATTRIBUTES = new Set(['class', 'alt', 'width', 'height']);

// -- Functions
export async function loadLocalMedia(mapPath) {
  const absoluteMapPath = path.resolve(mapPath);
  const entries = JSON.parse(await readFile(absoluteMapPath, 'utf8'));
  if (!Array.isArray(entries) || !entries.length) throw new Error('Media map must be a nonempty array.');
  return await Promise.all(entries.map(async (entry) => {
    if (!entry || typeof entry.selector !== 'string' || !entry.selector.trim()
      || typeof entry.file !== 'string' || !entry.file.trim()
      || !['image', 'background', 'append-image'].includes(entry.mode)) {
      throw new Error('Each media entry requires selector, file and mode (image, background or append-image).');
    }
    const attributes = entry.attributes ?? {};
    if (typeof attributes !== 'object' || Array.isArray(attributes)
      || Object.entries(attributes).some(([key, value]) => !IMAGE_ATTRIBUTES.has(key) || typeof value !== 'string')
      || (entry.mode !== 'append-image' && Object.keys(attributes).length)) {
      throw new Error('Only append-image accepts string class/alt/width/height attributes.');
    }
    const file = path.resolve(path.dirname(absoluteMapPath), entry.file);
    const mimeType = IMAGE_TYPES[path.extname(file).toLowerCase()];
    if (!mimeType) throw new Error(`Unsupported local preview image: ${file}`);
    const bytes = await readFile(file);
    return { selector: entry.selector, mode: entry.mode, attributes, file,
      sha256: createHash('sha256').update(bytes).digest('hex'),
      dataUrl: `data:${mimeType};base64,${bytes.toString('base64')}` };
  }));
}

// Runs in the page only. Restore is retained until capture finishes, including failed captures.
async function installLocalMedia(entries, timeout) {
  if (window.__quickviewRestoreMedia) throw new Error('Local media preview is already active.');
  const restorations = [];
  window.__quickviewRestoreMedia = () => {
    for (const restore of restorations.reverse()) restore();
    delete window.__quickviewRestoreMedia;
  };
  function snapshotAttributes(element) {
    const attributes = [...element.attributes].map(({ name, value }) => [name, value]);
    restorations.push(() => {
      for (const attribute of [...element.attributes]) element.removeAttribute(attribute.name);
      for (const [name, value] of attributes) element.setAttribute(name, value);
    });
  }
  async function decodeImage(image) {
    let timer;
    try {
      await Promise.race([
        image.decode(),
        new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('Local preview image did not decode.')), timeout); }),
      ]);
    } finally { clearTimeout(timer); }
    if (!image.naturalWidth || !image.naturalHeight) throw new Error('Local preview image has no dimensions.');
  }
  try {
    // Resolve every target before altering the DOM; never silently capture a missing image.
    const targets = entries.map((entry) => {
      const matches = document.querySelectorAll(entry.selector);
      if (matches.length !== 1) throw new Error(`Media selector must match exactly one element: ${entry.selector}`);
      const element = matches[0];
      if (entry.mode === 'image' && !(element instanceof HTMLImageElement)) throw new Error(`Expected img: ${entry.selector}`);
      if (entry.mode === 'append-image' && element.childNodes.length) throw new Error(`Expected empty media container: ${entry.selector}`);
      return element;
    });
    if (new Set(targets).size !== targets.length) throw new Error('Media map targets must be distinct.');
    const evidence = [];
    for (const [index, entry] of entries.entries()) {
      const element = targets[index];
      let image;
      if (entry.mode === 'background') {
        image = new Image();
        image.src = entry.dataUrl;
        await decodeImage(image);
        const style = element.getAttribute('style');
        restorations.push(() => style === null ? element.removeAttribute('style') : element.setAttribute('style', style));
        element.style.backgroundImage = `url("${entry.dataUrl}")`;
      } else {
        if (entry.mode === 'append-image') {
          image = document.createElement('img');
          for (const [name, value] of Object.entries(entry.attributes)) image.setAttribute(name, value);
          element.append(image);
          restorations.push(() => image.remove());
        } else {
          image = element;
          snapshotAttributes(image);
          if (image.parentElement?.tagName === 'PICTURE') {
            for (const source of image.parentElement.querySelectorAll('source')) {
              snapshotAttributes(source);
              source.removeAttribute('srcset');
            }
          }
        }
        image.removeAttribute('srcset');
        image.removeAttribute('sizes');
        image.loading = 'eager';
        image.src = entry.dataUrl;
        await decodeImage(image);
      }
      evidence.push({ selector: entry.selector, mode: entry.mode, file: entry.file, sha256: entry.sha256,
        naturalWidth: image.naturalWidth, naturalHeight: image.naturalHeight });
    }
    return { kind: 'local-media-preview', files: evidence };
  } catch (error) {
    window.__quickviewRestoreMedia();
    throw error;
  }
}

export async function withLocalMedia(client, entries, timeout, capture) {
  if (!entries) return await capture();
  try {
    const evidence = await evaluate(client, `(${installLocalMedia.toString()})(${JSON.stringify(entries)}, ${Math.max(250, timeout - 250)})`, { awaitPromise: true, timeout });
    return { ...await capture(), localMedia: evidence };
  } finally {
    await evaluate(client, 'window.__quickviewRestoreMedia?.()', { timeout });
  }
}
