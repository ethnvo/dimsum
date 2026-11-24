// Background worker: fetches things pages cannot read themselves (stylesheets and images on
// other origins), and keeps the toolbar icon and keyboard shortcut working.
importScripts('shared/color.js', 'shared/settings.js', 'shared/imagestats.js');

const { settings, imagestats } = globalThis.Dimsum;
const MAX_CSS_BYTES = 4 * 1024 * 1024;
const cssCache = new Map();

async function fetchCss(url) {
  if (cssCache.has(url)) return cssCache.get(url);
  // No cookies and stylesheets only: a page must not be able to use this to read anything
  // else from another site.
  const resp = await fetch(url, { credentials: 'omit', redirect: 'follow' });
  if (!resp.ok) throw new Error(`css ${resp.status}`);
  const type = resp.headers.get('content-type') || '';
  if (!/text\/css/i.test(type)) throw new Error('not css');
  const text = await resp.text();
  if (text.length > MAX_CSS_BYTES) throw new Error('css too large');
  if (cssCache.size >= 60) cssCache.delete(cssCache.keys().next().value);
  cssCache.set(url, text);
  return text;
}

const MAX_IMAGE_BYTES = 16 * 1024 * 1024;
const MAX_SVG_CHARS = 400 * 1024;
const imageCache = new Map();

// Measures an image the page itself is not allowed to read. Only statistics go back
// (or, for svg, the markup of a publicly fetchable file) - never pixels, never cookies.
async function analyzeImage(url) {
  if (imageCache.has(url)) return imageCache.get(url);
  const resp = await fetch(url, { credentials: 'omit', redirect: 'follow' });
  if (!resp.ok) throw new Error(`image ${resp.status}`);
  const type = (resp.headers.get('content-type') || '').toLowerCase();
  if (Number(resp.headers.get('content-length') || 0) > MAX_IMAGE_BYTES) throw new Error('image too large');
  let result;
  if (type.includes('svg')) {
    const svg = await resp.text();
    if (svg.length > MAX_SVG_CHARS) throw new Error('svg too large');
    result = { svg };
  } else {
    if (type && !type.startsWith('image/') && !type.includes('octet-stream')) throw new Error('not an image');
    const blob = await resp.blob();
    if (blob.size > MAX_IMAGE_BYTES) throw new Error('image too large');
    const bmp = await createImageBitmap(blob, { resizeWidth: imagestats.SIDE * 2, resizeQuality: 'low' });
    const [w, h] = imagestats.fit(bmp.width, bmp.height);
    const pen = new OffscreenCanvas(w, h).getContext('2d', { willReadFrequently: true });
    pen.drawImage(bmp, 0, 0, w, h);
    bmp.close();
    result = { stats: imagestats.measure(pen.getImageData(0, 0, w, h).data, w, h) };
  }
  if (imageCache.size >= 3000) imageCache.delete(imageCache.keys().next().value);
  imageCache.set(url, result);
  return result;
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || typeof msg.type !== 'string' || !msg.type.startsWith('dimsum:')) return false;
  if (msg.type === 'dimsum:css') {
    if (!sender.tab || !/^https?:/i.test(msg.url || '')) return sendResponse({ ok: false }), false;
    fetchCss(msg.url).then((text) => sendResponse({ ok: true, text }), () => sendResponse({ ok: false }));
    return true;
  }
  if (msg.type === 'dimsum:image') {
    if (!sender.tab || !/^https?:/i.test(msg.url || '')) return sendResponse({ ok: false }), false;
    analyzeImage(msg.url).then((r) => sendResponse({ ok: true, ...r }), () => sendResponse({ ok: false }));
    return true;
  }
  return false;
});

chrome.runtime.onInstalled.addListener(async () => {
  const cur = await chrome.storage.local.get(settings.SETTINGS_KEY);
  if (!cur[settings.SETTINGS_KEY]) await chrome.storage.local.set({ [settings.SETTINGS_KEY]: { ...settings.DEFAULTS } });
});
