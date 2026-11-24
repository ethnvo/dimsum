import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { serve, launch, waitFor, untilColor, colorOf, luminance, getStorage, setStorage, SURFACE } from './harness.js';

let server, browser;
before(async () => {
  server = await serve();
  browser = await launch();
});
after(async () => {
  await browser?.close();
  await server?.close();
});

const WHITE = 'rgb(255, 255, 255)';

async function tabId(urlPart) {
  const sw = await browser.worker();
  return sw.evaluate(async (part) => (await chrome.tabs.query({})).find((t) => (t.url || '').includes(part))?.id, urlPart);
}
// Opens a site page plus the popup pointed at it (as if the toolbar button were clicked on that tab).
async function withPopup(host, file) {
  const page = await browser.ctx.newPage();
  await page.goto(server.url(host, file));
  const id = await waitFor(() => tabId(`${host}.localhost`), { message: 'the tab to exist' });
  const popup = await browser.ctx.newPage();
  await popup.goto(`chrome-extension://${browser.extId}/src/popup/popup.html?tab=${id}`);
  return { page, popup, id };
}
const text = (popup, sel) => popup.locator(sel).innerText();
const untilText = (popup, sel, want) => waitFor(async () => (await text(popup, sel)) === want, { message: `${sel} to read "${want}"` });

test('on a page it darkened: names the site, says so, and has Auto selected', async () => {
  const { page, popup } = await withPopup('pop-light', 'light.html');
  await untilColor(page, 'body', 'background-color', SURFACE);
  assert.equal(await text(popup, '#site'), server.host('pop-light'));
  await untilText(popup, '#status', 'Darkened by Dimsum.');
  assert.equal(await popup.locator('input[name=mode]:checked').getAttribute('value'), 'auto');
  await page.close();
  await popup.close();
});

test('on a page that is already dark: says it is leaving it alone', async () => {
  const { page, popup } = await withPopup('pop-dark', 'dark.html');
  await untilText(popup, '#status', 'Already dark. Dimsum is leaving it alone.');
  await page.close();
  await popup.close();
});

test('"Never" turns the site off right away and is remembered; "Auto" brings it back', async () => {
  const { page, popup } = await withPopup('pop-never', 'light.html');
  await untilColor(page, 'body', 'background-color', SURFACE);
  await popup.locator('label[for=mode-off]').click();
  await untilColor(page, 'body', 'background-color', WHITE);
  await untilText(popup, '#status', 'Dimsum is off for this site.');
  assert.equal((await getStorage(browser, `s:${server.host('pop-never')}`))[`s:${server.host('pop-never')}`].mode, 'off');
  await popup.locator('label[for=mode-auto]').click();
  await untilColor(page, 'body', 'background-color', SURFACE);
  await untilText(popup, '#status', 'Darkened by Dimsum.');
  await page.close();
  await popup.close();
});

test('"Always" converts a site that is already dark', async () => {
  const { page, popup } = await withPopup('pop-always', 'dark.html');
  await untilText(popup, '#status', 'Already dark. Dimsum is leaving it alone.');
  await popup.locator('label[for=mode-on]').click();
  await untilColor(page, '.cta', 'background-color', SURFACE);
  await untilText(popup, '#status', 'Darkened by Dimsum.');
  await page.close();
  await popup.close();
});

test('the power switch turns Dimsum off everywhere and back on', async () => {
  const { page, popup } = await withPopup('pop-power', 'light.html');
  await untilColor(page, 'body', 'background-color', SURFACE);
  try {
    await popup.locator('#power').click();
    await untilColor(page, 'body', 'background-color', WHITE);
    await untilText(popup, '#status', 'Dimsum is off everywhere.');
    assert.equal((await getStorage(browser, 'settings')).settings.enabled, false);
    assert.equal(await popup.locator('input[name=mode][value=auto]').isDisabled(), true);
    await popup.locator('#power').click();
    await untilColor(page, 'body', 'background-color', SURFACE);
  } finally {
    await setStorage(browser, { settings: {} });
  }
  await page.close();
  await popup.close();
});

test('the background and text sliders change the page as they move, and the preview shows the result', async () => {
  const { page, popup } = await withPopup('pop-sliders', 'light.html');
  await untilColor(page, 'body', 'background-color', SURFACE);
  try {
    assert.equal(await colorOf(popup, '#preview', 'background-color'), SURFACE);
    await popup.locator('#surface').fill('0.13');
    await untilColor(page, 'body', 'background-color', (c) => c && luminance(c) < luminance(SURFACE) * 0.6);
    const pageBg = await colorOf(page, 'body', 'background-color');
    assert.equal(await colorOf(popup, '#preview', 'background-color'), pageBg, 'preview matches what the page got');
    await popup.locator('#text').fill('0.8');
    const before = luminance('rgb(232, 232, 232)');
    await untilColor(page, 'body', 'color', (c) => c && luminance(c) < before * 0.8);
    assert.equal(await colorOf(popup, '#preview', 'color'), await colorOf(page, 'body', 'color'));
  } finally {
    await setStorage(browser, { settings: {} });
  }
  await page.close();
  await popup.close();
});

test('settings changed in the popup keep the ones it did not touch', async () => {
  const { page, popup } = await withPopup('pop-merge', 'light.html');
  try {
    await setStorage(browser, { settings: { imageStrength: 0.4, surface: 0.18 } });
    await popup.reload();
    await popup.locator('#images').click();
    await waitFor(async () => (await getStorage(browser, 'settings')).settings.images === false, { message: 'images to be switched off' });
    const s = (await getStorage(browser, 'settings')).settings;
    assert.equal(s.imageStrength, 0.4);
    assert.equal(s.surface, 0.18);
  } finally {
    await setStorage(browser, { settings: {} });
  }
  await page.close();
  await popup.close();
});

test('on a page Chrome keeps extensions out of, it says so instead of offering controls', async () => {
  const blank = await browser.ctx.newPage();
  await blank.goto('chrome://version/');
  const id = await waitFor(() => tabId('chrome://version'), { message: 'the tab to exist' });
  const popup = await browser.ctx.newPage();
  await popup.goto(`chrome-extension://${browser.extId}/src/popup/popup.html?tab=${id}`);
  await untilText(popup, '#status', "Chrome doesn't let extensions change this page.");
  assert.equal(await popup.locator('input[name=mode][value=auto]').isDisabled(), true);
  await blank.close();
  await popup.close();
});

test('the keyboard shortcut flips the current site: on to off, off to on, already-dark to forced', async () => {
  const { page, popup, id } = await withPopup('pop-keys', 'light.html');
  await untilColor(page, 'body', 'background-color', SURFACE);
  const sw = await browser.worker();
  const press = () => sw.evaluate((tab) => globalThis.Dimsum.toggleSite(tab), id);
  await press();
  await untilColor(page, 'body', 'background-color', WHITE);
  await press();
  await untilColor(page, 'body', 'background-color', SURFACE);
  await page.close();
  await popup.close();

  const dark = await withPopup('pop-keys-dark', 'dark.html');
  await untilText(dark.popup, '#status', 'Already dark. Dimsum is leaving it alone.');
  await sw.evaluate((tab) => globalThis.Dimsum.toggleSite(tab), dark.id);
  await untilColor(dark.page, '.cta', 'background-color', SURFACE);
  await sw.evaluate((tab) => globalThis.Dimsum.toggleSite(tab), dark.id);
  await untilColor(dark.page, '.cta', 'background-color', WHITE);
  await dark.page.close();
  await dark.popup.close();
});

test('the toolbar button says what Dimsum is doing on each tab', async () => {
  const light = await withPopup('pop-icon-light', 'light.html');
  const dark = await withPopup('pop-icon-dark', 'dark.html');
  const sw = await browser.worker();
  const title = (id) => sw.evaluate((tab) => chrome.action.getTitle({ tabId: tab }), id);
  await waitFor(async () => (await title(light.id)) === 'Dimsum: darkened this page', { message: 'light tab title' });
  await waitFor(async () => (await title(dark.id)) === 'Dimsum: this page is already dark', { message: 'dark tab title' });
  await light.popup.locator('label[for=mode-off]').click();
  await waitFor(async () => (await title(light.id)) === 'Dimsum: off for this site', { message: 'off tab title' });
  for (const p of [light.page, light.popup, dark.page, dark.popup]) await p.close();
});

test('a slider change is saved even if the popup closes right away', async () => {
  const { page, popup } = await withPopup('pop-quick', 'light.html');
  try {
    await popup.locator('#surface').fill('0.15');
    await popup.close();
    await waitFor(async () => (await getStorage(browser, 'settings')).settings?.surface === 0.15, { timeout: 2000, message: 'the value to be stored' });
  } finally {
    await setStorage(browser, { settings: {} });
  }
  await page.close();
});

test('while a slider is being dragged the page follows along, not only at the end', async () => {
  const { page, popup } = await withPopup('pop-drag', 'light.html');
  await untilColor(page, 'body', 'background-color', SURFACE);
  try {
    // a drag: a stream of input events with no change event until the mouse is released
    await popup.evaluate(async () => {
      const slider = document.getElementById('surface');
      for (let i = 0; i < 12; i++) {
        slider.value = String(0.2 - i * 0.005);
        slider.dispatchEvent(new Event('input', { bubbles: true }));
        await new Promise((r) => setTimeout(r, 40));
      }
      window.stillDragging = true;
    });
    const stored = (await getStorage(browser, 'settings')).settings?.surface;
    assert.ok(stored !== undefined && stored < 0.2, `nothing was saved during the drag (stored: ${stored})`);
  } finally {
    await setStorage(browser, { settings: {} });
  }
  await page.close();
  await popup.close();
});
