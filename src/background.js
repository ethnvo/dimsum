// Background worker: fetches things pages cannot read themselves (stylesheets and images on
// other origins), and keeps the toolbar icon and keyboard shortcut working.
importScripts('shared/color.js', 'shared/settings.js', 'shared/imagestats.js');

const { settings, imagestats, color } = globalThis.Dimsum;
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

// A light copy of a small dark glyph (an icon sprite from another origin), as a data: url.
async function flipImage(url, surface, text) {
  const resp = await fetch(url, { credentials: 'omit', redirect: 'follow' });
  if (!resp.ok) throw new Error(`image ${resp.status}`);
  const blob = await resp.blob();
  if (blob.size > 2 * 1024 * 1024) throw new Error('too large for an icon');
  const bmp = await createImageBitmap(blob);
  if (Math.max(bmp.width, bmp.height) > 512) throw new Error('too large for an icon');
  const canvas = new OffscreenCanvas(bmp.width, bmp.height);
  const pen = canvas.getContext('2d');
  pen.drawImage(bmp, 0, 0);
  bmp.close();
  const pixels = pen.getImageData(0, 0, canvas.width, canvas.height);
  imagestats.lighten(pixels.data, color.makeTheme({ surface, text }));
  pen.putImageData(pixels, 0, 0);
  const bytes = new Uint8Array(await (await canvas.convertToBlob({ type: 'image/png' })).arrayBuffer());
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return `data:image/png;base64,${btoa(binary)}`;
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || typeof msg.type !== 'string' || !msg.type.startsWith('dimsum:')) return false;
  if (msg.type === 'dimsum:css') {
    if (!sender.tab || !/^https?:/i.test(msg.url || '')) return sendResponse({ ok: false }), false;
    fetchCss(msg.url).then((text) => sendResponse({ ok: true, text }), () => sendResponse({ ok: false }));
    return true;
  }
  if (msg.type === 'dimsum:status') {
    if (sender.tab && sender.frameId === 0 && msg.state) showStatus(sender.tab.id, msg.state);
    return false;
  }
  if (msg.type === 'dimsum:flip') {
    if (!sender.tab || !/^https?:/i.test(msg.url || '')) return sendResponse({ ok: false }), false;
    flipImage(msg.url, Number(msg.surface), Number(msg.text)).then((data) => sendResponse({ ok: true, data }), () => sendResponse({ ok: false }));
    return true;
  }
  if (msg.type === 'dimsum:image') {
    if (!sender.tab || !/^https?:/i.test(msg.url || '')) return sendResponse({ ok: false }), false;
    analyzeImage(msg.url).then((r) => sendResponse({ ok: true, ...r }), () => sendResponse({ ok: false }));
    return true;
  }
  return false;
});

// ---- toolbar button -------------------------------------------------------------------------

const iconSet = (name) => ({ 16: `/icons/${name}-16.png`, 32: `/icons/${name}-32.png`, 48: `/icons/${name}-48.png` });

function showStatus(tabId, state) {
  let title = 'Dimsum';
  let icon = 'on';
  if (state.mode === 'off') {
    icon = 'off';
    title = state.why === 'site' ? 'Dimsum: off for this site' : state.why === 'system' ? 'Dimsum: waiting for your system to go dark' : 'Dimsum: off';
  } else if (state.active) {
    title = 'Dimsum: darkened this page';
  } else if (state.verdict === 'dark') {
    icon = 'native';
    title = 'Dimsum: this page is already dark';
  }
  chrome.action.setTitle({ tabId, title }).catch(() => {});
  chrome.action.setIcon({ tabId, path: iconSet(icon) }).catch(() => {});
}

// ---- keyboard shortcut: flip whatever Dimsum is doing on this site -----------------------------

const hostOf = (url) => {
  try {
    const u = new URL(url || '');
    return /^(https?|file):$/.test(u.protocol) ? u.host : null;
  } catch {
    return null;
  }
};

async function toggleSite(tabId) {
  const tab = await chrome.tabs.get(tabId);
  const host = hostOf(tab.url);
  if (host === null) return;
  const key = settings.siteKey(host);
  const site = (await chrome.storage.local.get(key))[key] || {};
  let state = null;
  try {
    state = await chrome.tabs.sendMessage(tabId, { type: 'dimsum:state' }, { frameId: 0 });
  } catch {
    /* no content script on this page */
  }
  let mode;
  if (site.mode === 'off') mode = 'auto'; // was off: back to normal
  else if (state && state.active) mode = 'off'; // was darkened: leave it alone
  else if (state && state.verdict === 'dark') mode = 'on'; // already dark and untouched: darken it our way
  else mode = 'off';
  await chrome.storage.local.set({ [key]: { ...site, mode } });
}
globalThis.Dimsum.toggleSite = toggleSite;

chrome.commands.onCommand.addListener((command, tab) => {
  if (command === 'toggle-site' && tab && tab.id !== undefined) toggleSite(tab.id);
});

// ---- housekeeping ----------------------------------------------------------------------------

// One small "this site was dark / light" note is kept per site visited. Keep the most recent.
async function pruneVerdicts(max = 4000) {
  const all = await chrome.storage.local.get(null);
  const notes = Object.entries(all).filter(([key, value]) => key.startsWith('v:') && value && typeof value === 'object');
  if (notes.length <= max) return;
  notes.sort((a, b) => (b[1].t || 0) - (a[1].t || 0));
  await chrome.storage.local.remove(notes.slice(max).map(([key]) => key));
}
globalThis.Dimsum.pruneVerdicts = pruneVerdicts;
chrome.runtime.onStartup.addListener(() => pruneVerdicts().catch(() => {}));

chrome.runtime.onInstalled.addListener(async () => {
  const cur = await chrome.storage.local.get(settings.SETTINGS_KEY);
  if (!cur[settings.SETTINGS_KEY]) await chrome.storage.local.set({ [settings.SETTINGS_KEY]: { ...settings.DEFAULTS } });
});
