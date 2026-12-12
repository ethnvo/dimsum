// Background worker: fetches things pages cannot read themselves (stylesheets and images on
// other origins), and keeps the toolbar icon and keyboard shortcut working.
importScripts('shared/color.js', 'shared/settings.js', 'shared/imagestats.js', 'shared/netguard.js', 'shared/csp.js');

const { settings, imagestats, color, netguard, csp } = globalThis.Dimsum;
const MAX_CSS_BYTES = 4 * 1024 * 1024;
const cssCache = new Map();

// Reads a response body, giving up as soon as it grows past `max` bytes.
async function readCapped(resp, max) {
  if (Number(resp.headers.get('content-length') || 0) > max) throw new Error('too large');
  const reader = resp.body.getReader();
  const chunks = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) {
      reader.cancel().catch(() => {});
      throw new Error('too large');
    }
    chunks.push(value);
  }
  return new Blob(chunks, { type: resp.headers.get('content-type') || '' });
}

async function fetchCss(url) {
  if (cssCache.has(url)) return cssCache.get(url);
  // No cookies and stylesheets only: a page must not be able to use this to read anything
  // else from another site.
  const resp = await fetch(url, { credentials: 'omit', redirect: 'follow' });
  if (!resp.ok) throw new Error(`css ${resp.status}`);
  const type = resp.headers.get('content-type') || '';
  if (!/text\/css/i.test(type)) throw new Error('not css');
  const text = await (await readCapped(resp, MAX_CSS_BYTES)).text();
  if (cssCache.size >= 60) cssCache.delete(cssCache.keys().next().value);
  cssCache.set(url, text);
  return text;
}

const MAX_IMAGE_BYTES = 16 * 1024 * 1024;
const MAX_SVG_CHARS = 400 * 1024;
const imageCache = new Map();

function thumbnailStats(bmp) {
  const [w, h] = imagestats.fit(bmp.width, bmp.height);
  const pen = new OffscreenCanvas(w, h).getContext('2d', { willReadFrequently: true });
  pen.drawImage(bmp, 0, 0, w, h);
  return imagestats.measure(pen.getImageData(0, 0, w, h).data, w, h);
}

// A second look at a picture, at the size it was made in (see imagestats.detail).
async function looksLikeScreen(blob) {
  let bmp;
  try {
    bmp = await createImageBitmap(blob);
    const details = [];
    for (const [sx, sy, sw, sh] of imagestats.bands(bmp.width, bmp.height)) {
      const pen = new OffscreenCanvas(sw, sh).getContext('2d', { willReadFrequently: true });
      pen.drawImage(bmp, sx, sy, sw, sh, 0, 0, sw, sh);
      details.push(imagestats.detail(pen.getImageData(0, 0, sw, sh).data, sw, sh));
    }
    return imagestats.screenlike(details);
  } catch {
    return false;
  } finally {
    bmp?.close();
  }
}

// And at a flat dark shape: has it the grain of a photo (see imagestats.shaded)?
async function looksShaded(blob) {
  let bmp;
  try {
    bmp = await createImageBitmap(blob);
    const size = imagestats.closeUp(bmp.width, bmp.height);
    if (!size) return false;
    const pen = new OffscreenCanvas(size[0], size[1]).getContext('2d', { willReadFrequently: true });
    pen.drawImage(bmp, 0, 0, size[0], size[1]);
    return imagestats.shaded(pen.getImageData(0, 0, size[0], size[1]).data, size[0], size[1]);
  } catch {
    return false;
  } finally {
    bmp?.close();
  }
}

// Measures an image the page itself is not allowed to read: what goes back is a handful of
// statistics, or for svg the markup of the (cookie-less, publicly fetchable) file.
async function analyzeImage(url) {
  if (imageCache.has(url)) return imageCache.get(url);
  const resp = await fetch(url, { credentials: 'omit', redirect: 'follow' });
  if (!resp.ok) throw new Error(`image ${resp.status}`);
  const type = (resp.headers.get('content-type') || '').toLowerCase();
  let result;
  if (type.includes('svg')) {
    result = { svg: await (await readCapped(resp, MAX_SVG_CHARS)).text() };
  } else {
    if (type && !type.startsWith('image/') && !type.includes('octet-stream')) throw new Error('not an image');
    const blob = await readCapped(resp, MAX_IMAGE_BYTES);
    const bmp = await createImageBitmap(blob, { resizeWidth: imagestats.SIDE * 2, resizeQuality: 'low' });
    result = { stats: thumbnailStats(bmp) };
    bmp.close();
    // a glaring picture gets a second look at full size: is it a screenshot?
    const first = imagestats.classify(result.stats).kind;
    if (first === 'glare') result.stats.screen = await looksLikeScreen(blob);
    // and a flat dark shape with nothing behind it: a logo, or a black thing out of a photo?
    if (first === 'glyph') result.stats.shaded = await looksShaded(blob);
  }
  if (imageCache.size >= 3000) imageCache.delete(imageCache.keys().next().value);
  imageCache.set(url, result);
  return result;
}

// A light copy of a small dark glyph (an icon sprite from another origin), as a data: url.
// Only for images that really are small dark glyphs: this hands pixels back to the page.
async function flipImage(url, surface, text) {
  const resp = await fetch(url, { credentials: 'omit', redirect: 'follow' });
  if (!resp.ok) throw new Error(`image ${resp.status}`);
  const bmp = await createImageBitmap(await readCapped(resp, 2 * 1024 * 1024));
  try {
    if (bmp.width * bmp.height > 1200000) throw new Error('too large for an icon');
    if (imagestats.classify(thumbnailStats(bmp)).kind !== 'glyph') throw new Error('not a glyph');
    const canvas = new OffscreenCanvas(bmp.width, bmp.height);
    const pen = canvas.getContext('2d');
    pen.drawImage(bmp, 0, 0);
    const pixels = pen.getImageData(0, 0, canvas.width, canvas.height);
    imagestats.lighten(pixels.data, color.makeTheme({ surface, text }));
    pen.putImageData(pixels, 0, 0);
    const bytes = new Uint8Array(await (await canvas.convertToBlob({ type: 'image/png' })).arrayBuffer());
    let binary = '';
    for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return `data:image/png;base64,${btoa(binary)}`;
  } finally {
    bmp.close();
  }
}

// A request is served only if it comes from a tab, and only for addresses that tab's page may
// have fetched for it (see netguard.js).
const allowed = (sender, url) => !!sender.tab && netguard.mayFetch(sender.url || sender.tab.url, url);

// ---- what each document's Content-Security-Policy says about data: images ----------------------
// A page cannot be asked for its own policy, and trying a data: url where it is forbidden gets
// the site a violation report. So the headers every document arrives with are read here, and
// the content script asks before it uses the one thing that needs to know (see csp.js).
// Kept per tab and frame, in memory and in session storage (this worker comes and goes).
const policies = new Map(); // "tab:frame" -> { u: document url, d: data: images allowed }
const policyKey = (tabId, frameId) => `csp:${tabId}:${frameId}`;
const sansHash = (url) => String(url || '').split('#')[0];
if (chrome.webRequest) {
  chrome.webRequest.onHeadersReceived.addListener((details) => {
    if (details.tabId < 0) return;
    const headers = [];
    for (const h of details.responseHeaders || []) {
      const name = h.name.toLowerCase();
      // (a report-only policy forbids nothing, but breaking it still sends the site a report)
      if (name === 'content-security-policy' || name === 'content-security-policy-report-only') headers.push(h.value || '');
    }
    const record = { u: sansHash(details.url), d: csp.allowsDataImages(headers) };
    const key = policyKey(details.tabId, details.frameId);
    if (policies.size > 2000) policies.clear();
    // a new page in the tab: the frames of the page before it are gone, and their records with them
    if (details.type === 'main_frame') forgetTab(details.tabId, key);
    policies.set(key, record);
    chrome.storage.session.set({ [key]: record }).catch(() => {});
  }, { urls: ['<all_urls>'], types: ['main_frame', 'sub_frame'] }, ['responseHeaders']);
  chrome.tabs.onRemoved.addListener((tabId) => forgetTab(tabId));
  // (a page shown in place of another - prerendered, restored - arrives as a new tab replacing the old)
  chrome.tabs.onReplaced.addListener((_added, removed) => forgetTab(removed));
}
// Drops everything on record for a tab, except `keep`.
async function forgetTab(tabId, keep) {
  const prefix = `csp:${tabId}:`;
  for (const key of policies.keys()) if (key.startsWith(prefix) && key !== keep) policies.delete(key);
  try {
    const stale = Object.keys(await chrome.storage.session.get(null)).filter((key) => key.startsWith(prefix) && key !== keep);
    if (stale.length) await chrome.storage.session.remove(stale);
  } catch {
    /* nothing to clean */
  }
}
// true / false as the headers said, null when this document's headers were never seen (it was
// open before the extension was, came from a service worker, is about:blank...).
async function dataImagesAllowed(sender, url) {
  if (!sender.tab) return null;
  const key = policyKey(sender.tab.id, sender.frameId);
  let record = policies.get(key);
  if (!record) {
    try {
      record = (await chrome.storage.session.get(key))[key];
    } catch {
      /* fall through */
    }
  }
  return record && record.u === sansHash(url) ? record.d : null;
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || typeof msg.type !== 'string' || !msg.type.startsWith('dimsum:')) return false;
  if (msg.type === 'dimsum:csp') {
    dataImagesAllowed(sender, msg.url).then((data) => sendResponse({ data }), () => sendResponse({ data: null }));
    return true;
  }
  if (msg.type === 'dimsum:css') {
    if (!allowed(sender, msg.url)) return sendResponse({ ok: false }), false;
    fetchCss(msg.url).then((text) => sendResponse({ ok: true, text }), () => sendResponse({ ok: false }));
    return true;
  }
  if (msg.type === 'dimsum:top') {
    // a frame asking what the top page of its tab is doing
    if (!sender.tab) return sendResponse(null), false;
    chrome.tabs.sendMessage(sender.tab.id, { type: 'dimsum:state' }, { frameId: 0 }).then(sendResponse, () => sendResponse(null));
    return true;
  }
  if (msg.type === 'dimsum:status') {
    if (sender.tab && sender.frameId === 0 && msg.state) showStatus(sender.tab.id, msg.state);
    return false;
  }
  if (msg.type === 'dimsum:flip') {
    if (!allowed(sender, msg.url)) return sendResponse({ ok: false }), false;
    flipImage(msg.url, Number(msg.surface), Number(msg.text)).then((data) => sendResponse({ ok: true, data }), () => sendResponse({ ok: false }));
    return true;
  }
  if (msg.type === 'dimsum:image') {
    if (!allowed(sender, msg.url)) return sendResponse({ ok: false }), false;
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
  if (command === 'toggle-site' && tab && tab.id !== undefined) toggleSite(tab.id).catch(() => {});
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
