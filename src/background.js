// Background worker: fetches things pages cannot read themselves (stylesheets and images on
// other origins), and keeps the toolbar icon and keyboard shortcut working.
importScripts('shared/color.js', 'shared/settings.js');

const { settings } = globalThis.Dimsum;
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

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || typeof msg.type !== 'string' || !msg.type.startsWith('dimsum:')) return false;
  if (msg.type === 'dimsum:css') {
    if (!sender.tab || !/^https?:/i.test(msg.url || '')) return sendResponse({ ok: false }), false;
    fetchCss(msg.url).then((text) => sendResponse({ ok: true, text }), () => sendResponse({ ok: false }));
    return true;
  }
  return false;
});

chrome.runtime.onInstalled.addListener(async () => {
  const cur = await chrome.storage.local.get(settings.SETTINGS_KEY);
  if (!cur[settings.SETTINGS_KEY]) await chrome.storage.local.set({ [settings.SETTINGS_KEY]: { ...settings.DEFAULTS } });
});
