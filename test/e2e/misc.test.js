import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { serve, launch, waitFor, colorOf, untilColor, decodePng, setStorage, SURFACE, INK } from './harness.js';

let server, browser;
before(async () => {
  server = await serve();
  browser = await launch();
});
after(async () => {
  await browser?.close();
  await server?.close();
});

async function open(host, file) {
  const page = await browser.ctx.newPage();
  await page.goto(server.url(host, file));
  return page;
}
const WHITE = 'rgb(255, 255, 255)';

test('an inline svg icon that relies on the default black fill becomes light', async () => {
  const page = await open('svg', 'svg.html');
  await untilColor(page, 'body', 'background-color', SURFACE);
  await untilColor(page, '#plain-shape', 'fill', INK);
  await page.close();
});

test('an inline svg with its own light parts keeps its black marks (a QR code must not go white-on-white)', async () => {
  const page = await open('svg', 'svg.html');
  await untilColor(page, '#plain-shape', 'fill', INK);
  assert.equal(await colorOf(page, '#qr-mark', 'fill'), 'rgb(0, 0, 0)');
  assert.equal(await colorOf(page, '#cur-shape', 'fill'), INK, 'currentColor follows the converted text color');
  await page.close();
});

test('frames inside a page are converted too, same site or not', async () => {
  const page = await open('frames', 'svg.html');
  await untilColor(page, 'body', 'background-color', SURFACE);
  for (const name of ['child', 'other']) {
    const frame = await waitFor(async () => (await page.$(`#${name}`)).contentFrame(), { message: `${name} frame` });
    await waitFor(async () => (await frame.evaluate(() => getComputedStyle(document.body).backgroundColor)) === SURFACE, { message: `${name} frame to be converted` });
  }
  await page.close();
});

test('"never on this site" also covers the frames that site embeds', async () => {
  await setStorage(browser, { [`s:${server.host('frames-off')}`]: { mode: 'off' } });
  const page = await open('frames-off', 'svg.html');
  await page.waitForTimeout(900);
  assert.equal(await colorOf(page, 'body', 'background-color'), WHITE);
  for (const name of ['child', 'other']) {
    const frame = await (await page.$(`#${name}`)).contentFrame();
    assert.equal(await frame.evaluate(() => getComputedStyle(document.body).backgroundColor), WHITE, `${name} frame`);
  }
  await page.close();
});

test('once a site is known to be light, a later visit never paints white - even before its stylesheet can be converted', async () => {
  // The stylesheet lives on another origin and is slow: the page can paint with it ~400ms
  // before our own copy of it arrives. That gap is what the early dark backdrop is for.
  const page = await open('flash', 'slow.html');
  await untilColor(page, 'body', 'background-color', SURFACE);
  await waitFor(() => page.evaluate(() => localStorage.getItem('dimsum') === 'l'), { message: 'the site to be remembered as light' });

  // go to the page again in the same tab, like following a link within the site
  const shots = [];
  const started = Date.now();
  const nav = page.goto(server.url('flash', 'slow.html?again'), { waitUntil: 'load' });
  while (Date.now() - started < 2200) {
    try {
      shots.push([Date.now() - started, decodePng(await page.screenshot()).at(500, 350)]);
    } catch {
      /* navigation in flight */
    }
  }
  await nav;
  const bright = shots.filter(([, [r, g, b]]) => r > 120 && g > 120 && b > 120).map(([t]) => `${t}ms`);
  assert.deepEqual(bright, [], 'white frames seen');
  assert.ok(shots.filter(([t]) => t > 350 && t < 1000).length >= 2, `too few frames in the window that matters: ${shots.map(([t]) => t)}`);
  await untilColor(page, 'body', 'background-color', SURFACE);
  await page.close();
});

test('the per-site memory is trimmed to the most recently seen sites, settings and site choices untouched', async () => {
  const sw = await browser.worker();
  // start from no site notes at all (earlier tests in this file left a few)
  await sw.evaluate(async () => chrome.storage.local.remove(Object.keys(await chrome.storage.local.get(null)).filter((k) => k.startsWith('v:'))));
  const items = { 's:keep.example': { mode: 'off' }, settings: { imageStrength: 0.3 } };
  for (let i = 0; i < 30; i++) items[`v:old${i}.example`] = { v: i % 2 ? 'dark' : 'light', t: 1000 + i };
  await setStorage(browser, items);
  await sw.evaluate(() => globalThis.Dimsum.pruneVerdicts(10));
  const all = await sw.evaluate(() => chrome.storage.local.get(null));
  const left = Object.keys(all).filter((k) => /^v:old\d+\.example$/.test(k)).sort();
  assert.deepEqual(left, [20, 21, 22, 23, 24, 25, 26, 27, 28, 29].map((i) => `v:old${i}.example`).sort());
  assert.deepEqual(all['s:keep.example'], { mode: 'off' });
  assert.deepEqual(all.settings, { imageStrength: 0.3 });
  await setStorage(browser, { settings: {} });
});

test('the early backdrop uses the background the user chose, not the default', async () => {
  const lum = ([r, g, b]) => (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
  try {
    await setStorage(browser, { settings: { surface: 0.12 } });
    const page = await open('veilcolor', 'slow.html');
    await untilColor(page, 'body', 'background-color', (c) => c && c !== SURFACE && c !== WHITE);
    await waitFor(() => page.evaluate(() => localStorage.getItem('dimsum') === 'l'), { message: 'the site to be remembered as light' });
    // Same site, but a stylesheet address not fetched before: after it arrives (~400ms) the
    // page can paint, while our copy of it takes another ~400ms. The backdrop covers that gap.
    const shots = [];
    const started = Date.now();
    const nav = page.goto(server.url('veilcolor', 'slow2.html'), { waitUntil: 'load' });
    while (Date.now() - started < 1800) {
      try {
        const px = decodePng(await page.screenshot()).at(500, 350);
        shots.push([Date.now() - started, px]);
      } catch {
        /* navigation in flight */
      }
    }
    await nav;
    const inGap = shots.filter(([done]) => done > 430 && done < 780);
    assert.ok(inGap.length >= 2, `too few frames in the gap: ${shots.map(([t]) => t)}`);
    for (const [done, px] of shots) assert.ok(lum(px) < 0.07, `frame finished at ${done}ms is ${px}; the default backdrop is 23,23,23`);
    await page.close();
  } finally {
    await setStorage(browser, { settings: {} });
  }
});

test('widgets removed from a long-lived page are let go of (nothing of theirs is kept alive)', async () => {
  const page = await open('churn', 'churn.html');
  await untilColor(page, 'body', 'background-color', SURFACE);
  const cdp = await browser.ctx.newCDPSession(page);
  const nodes = async () => {
    await cdp.send('HeapProfiler.collectGarbage');
    return (await cdp.send('Memory.getDOMCounters')).nodes;
  };
  const baseline = await nodes();
  await page.evaluate(() => window.churn(300));
  await waitFor(() => page.evaluate(() => getComputedStyle(document.getElementById('far').lastElementChild.shadowRoot.querySelector('.s')).backgroundColor === 'rgb(23, 23, 23)'), { message: 'the widgets to be converted' });
  assert.ok((await nodes()) > baseline + 1200, 'sanity: the widgets are there');
  await page.evaluate(() => window.clearAll());
  const left = await waitFor(async () => { const n = await nodes(); return n < baseline + 150 ? String(n) : false; }, { timeout: 9000, interval: 500, message: `the node count to return to about ${baseline}` });
  assert.ok(Number(left) < baseline + 150);
  await page.close();
});
