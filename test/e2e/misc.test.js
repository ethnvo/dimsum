import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { serve, launch, waitFor, colorOf, untilColor, decodePng, setStorage, state, luminance, SURFACE, INK } from './harness.js';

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

// ---- frames with no background of their own ----------------------------------------------------

const insideFrame = async (page) => { const b = await page.locator('#widget').boundingBox(); return decodePng(await page.screenshot()).at(Math.round(b.x + 250), Math.round(b.y + 90)); };

test('a see-through frame on an already-dark site stays see-through', async () => {
  const page = await open('framedark', 'frame-dark.html');
  await page.waitForTimeout(1500);
  assert.deepEqual(await insideFrame(page), [16, 40, 60], 'the host page should show through the frame');
  await page.close();
});

test('a see-through frame on a page we darkened is darkened with it, and stays see-through', async () => {
  const page = await open('framelight', 'frame-light.html');
  await untilColor(page, 'body', 'background-color', SURFACE);
  const frame = await waitFor(async () => (await page.$('#widget')).contentFrame(), { message: 'the frame' });
  await waitFor(async () => (await frame.evaluate(() => getComputedStyle(document.getElementById('words')).color)) !== 'rgb(0, 0, 0)', { message: 'the frame text to turn light' });
  assert.deepEqual(await insideFrame(page), [23, 23, 23], 'the darkened host page should show through the frame');
  await page.close();
});

// ---- following a site's own theme switch -----------------------------------------------------------

test('a user flipping the site theme back and forth many times is followed every time', async () => {
  const page = await open('flipper', 'toggle.html');
  await untilColor(page, 'body', 'background-color', SURFACE);
  for (let i = 0; i < 5; i++) {
    await page.evaluate(() => window.toggleTheme()); // site goes dark by itself
    await untilColor(page, '.cta', 'background-color', WHITE, { timeout: 8000, message: `round ${i}: stepping back` });
    await page.evaluate(() => window.toggleTheme()); // site goes light again
    await untilColor(page, 'body', 'background-color', SURFACE, { timeout: 8000, message: `round ${i}: coming back` });
  }
  await page.close();
});

test('a site switched to its own dark theme by a click or a key is let go of at once, whatever way the site does it', { timeout: 120000 }, async () => {
  const hows = ['wrapper-class', 'insert-rule', 'style-media', 'key'];
  const pages = [];
  for (const how of hows) pages.push(await open(`quiet-${how}`, `toggle-quiet.html?how=${how}`));
  for (const page of pages) await untilColor(page, '#app', 'background-color', SURFACE);
  await pages[0].waitForTimeout(13000); // past the time a freshly loaded page is watched closely
  for (const [i, how] of hows.entries()) {
    const page = pages[i];
    const host = `quiet-${how}.localhost`;
    await page.bringToFront();
    // a click on something else changes nothing, and gets no look
    const looks = (await state(browser, host)).look.n;
    await page.click('#other');
    await page.waitForTimeout(1800);
    assert.equal((await state(browser, host)).look.n, looks, `${how}: a click that changed no colors`);
    if (how === 'key') await page.keyboard.press('d');
    else await page.click('#toggle');
    await waitFor(async () => !(await state(browser, host)).active, { timeout: 6000, message: `${how}: the page to be let go` });
    await page.close();
  }
});

test('a theme switch with an unrecognisable name is still noticed, just not instantly', { timeout: 40000 }, async () => {
  const page = await open('oddtoggle', 'toggle-odd.html');
  await untilColor(page, 'body', 'background-color', SURFACE);
  await page.waitForTimeout(2500); // past the look that follows page load
  await page.evaluate(() => window.toggleTheme());
  await untilColor(page, '.cta', 'background-color', WHITE, { timeout: 15000 });
  await page.close();
});

test('"never on this site" also removes the note that makes the next visit start dark', async () => {
  const page = await open('nohint', 'light.html');
  await untilColor(page, 'body', 'background-color', SURFACE);
  await waitFor(() => page.evaluate(() => localStorage.getItem('dimsum') === 'l'), { message: 'the note to be written' });
  await setStorage(browser, { [`s:${server.host('nohint')}`]: { mode: 'off' } });
  await waitFor(() => page.evaluate(() => localStorage.getItem('dimsum') === null), { message: 'the note to be removed' });
  await page.close();
});

// ---- popups and overlays must not fool the "is this page dark?" check ----------------------------

test('a light page behind a see-through popup backdrop is still seen as light', async () => {
  for (const kind of ['translucent', 'faded']) {
    const page = await open(`scrim-${kind}`, `scrim.html?kind=${kind}`);
    await untilColor(page, 'body', 'background-color', SURFACE, { message: `${kind} backdrop: the page behind it to be converted` });
    await untilColor(page, '#modal', 'background-color', SURFACE);
    await page.close();
  }
});

test('a light page that was hidden behind a solid dark interstitial is converted once that goes away', { timeout: 40000 }, async () => {
  const page = await open('scrim-solid', 'scrim.html?kind=solid');
  await waitFor(async () => (await state(browser, 'scrim-solid.localhost'))?.verdict, { message: 'a first verdict' });
  await page.waitForTimeout(2500);
  await page.evaluate(() => window.dismiss());
  await untilColor(page, 'body', 'background-color', SURFACE, { timeout: 12000 });
  await page.close();
});

test('a dark site that briefly shows a full-screen light viewer goes back to being left alone', { timeout: 90000 }, async () => {
  const page = await open('darkmodal', 'dark-modal.html');
  await waitFor(async () => (await state(browser, 'darkmodal.localhost'))?.verdict === 'dark', { message: 'the page to be judged dark' });
  await page.evaluate(() => window.openViewer());
  await page.waitForTimeout(6000);
  await page.evaluate(() => window.closeViewer());
  await untilColor(page, '.cta', 'background-color', WHITE, { timeout: 60000, interval: 500 });
  assert.equal((await state(browser, 'darkmodal.localhost')).active, false);
  await page.close();
});

test('a dark popup over a light page (a photo enlarged, a dialog) does not get the page under it let go', { timeout: 120000 }, async () => {
  for (const how of ['div', 'dialog', 'viewer']) {
    const host = `popup-${how}`;
    const page = await open(host, 'popup.html');
    await untilColor(page, '#card0', 'background-color', SURFACE);
    await page.evaluate((h) => window.openPopup(h), how);
    await page.waitForTimeout(7000);
    const st = await state(browser, `${host}.localhost`);
    assert.equal(st.active, true, `${how}: ${JSON.stringify(st.look)}`);
    assert.equal(await colorOf(page, '#card0', 'background-color'), SURFACE, how);
    await page.evaluate(() => window.closePopup());
    await page.waitForTimeout(1500);
    assert.equal(await colorOf(page, '#card0', 'background-color'), SURFACE, `${how}, closed again`);
    await page.close();
  }
});

test('an app in a sheet fixed to the window that turns dark itself is still let go', { timeout: 60000 }, async () => {
  const page = await open('popup-shell', 'popup.html?how=shell');
  await untilColor(page, '#shell', 'background-color', SURFACE);
  await page.click('#theme');
  await waitFor(async () => (await state(browser, 'popup-shell.localhost')).active === false, { timeout: 30000, interval: 300, message: 'the app to be let go' });
  assert.equal(await colorOf(page, '#shell', 'background-color'), 'rgb(16, 18, 20)');
  await page.close();
});

// ---- pages with dark parts and light parts ---------------------------------------------------------

const settled = (host) => waitFor(async () => (await state(browser, `${host}.localhost`))?.verdict, { message: 'a verdict' });

test('a page that is dark by a sheet pinned behind its content is dark all the way down, and left alone', { timeout: 60000 }, async () => {
  for (const how of ['element', 'gradient', 'pseudo', 'flat', 'whitebody']) {
    const host = `pinned-${how}`;
    const page = await open(host, `fixed-backdrop.html?how=${how}`);
    await settled(host);
    await page.waitForTimeout(1500);
    const st = await state(browser, `${host}.localhost`);
    assert.equal(st.verdict, 'dark', `${how}: ${JSON.stringify(st.look)}`);
    assert.equal(st.active, false, how);
    assert.equal(await colorOf(page, '.cta', 'background-color'), WHITE, how);
    await page.close();
  }
});

test('a gray color under a dark gradient is the dark it looks like, and a picture nobody can see hides nothing', { timeout: 60000 }, async () => {
  for (const kind of ['veiled', 'ghost']) {
    const host = `veiled-${kind}`;
    const page = await open(host, `veiled.html?kind=${kind}`);
    await settled(host);
    await page.waitForTimeout(1500);
    const st = await state(browser, `${host}.localhost`);
    assert.equal(st.verdict, 'dark', `${kind}: ${JSON.stringify(st.look)}`);
    assert.equal(await colorOf(page, '.cta', 'background-color'), WHITE, kind);
    await page.close();
  }
  // ...while a light page with a faint shadow painted down it is as light as ever
  const page = await open('veiled-tinted', 'veiled.html?kind=tinted');
  await untilColor(page, '#app', 'background-color', (c) => c && luminance(c) < 0.05, { message: 'the tinted light page to be converted' });
  await page.close();
});

test('a site that turns itself dark with a script in its body is let go again, light examples on the page or not', { timeout: 60000 }, async () => {
  const page = await open('latedark', 'late-dark.html');
  await settled('latedark');
  await page.waitForTimeout(3000);
  const st = await state(browser, 'latedark.localhost');
  assert.equal(st.verdict, 'dark', JSON.stringify(st.look));
  assert.equal(st.active, false);
  assert.equal(await colorOf(page, '.cta', 'background-color'), WHITE);
  await page.close();
  // ...and stays let go on the next visit, where it is known to be dark from the start
  const again = await open('latedark', 'late-dark.html');
  await again.waitForTimeout(1500);
  assert.equal((await state(browser, 'latedark.localhost')).active, false);
  await again.close();
});

test('a first screen in a mid-tone color with white words on it belongs to a dark design: such a dark site is left alone', { timeout: 60000 }, async () => {
  const page = await open('midtone-dark', 'midtone.html?kind=dark');
  await settled('midtone-dark');
  await page.waitForTimeout(2000);
  const st = await state(browser, 'midtone-dark.localhost');
  assert.equal(st.verdict, 'dark', JSON.stringify(st.look));
  assert.equal(st.active, false);
  assert.equal(await colorOf(page, '.tile', 'background-color'), 'rgb(224, 224, 224)', 'its light tiles stay as the site made them');
  await page.close();
});

test('...while a light site with the same colored first screen is still converted, and so is one with dark words on its color', { timeout: 60000 }, async () => {
  const light = await open('midtone-light', 'midtone.html?kind=light');
  await untilColor(light, 'body', 'background-color', SURFACE, { message: 'the light site under its teal first screen to be converted' });
  await light.close();
  const inked = await open('midtone-inked', 'midtone.html?kind=inked');
  await untilColor(inked, 'body', 'background-color', SURFACE, { message: 'the light page with dark words on teal to be converted' });
  await inked.close();
});

test('a long light page under a solid dark interstitial is not taken for a dark page', { timeout: 40000 }, async () => {
  const page = await open('scrim-long', 'scrim.html?kind=solid&long');
  await untilColor(page, 'body', 'background-color', SURFACE, { timeout: 8000, message: 'the page behind the interstitial to be converted' });
  await page.close();
});

test('a dark first screen with a light page below it is converted without waiting for a scroll', async () => {
  const page = await open('mixed-hero', 'mixed.html?kind=hero');
  await waitFor(async () => (await state(browser, 'mixed-hero.localhost'))?.active, { message: 'the page to be converted' });
  await untilColor(page, '#words', 'color', INK, { message: 'the light part below the fold to be converted' });
  await page.close();
});

test('reading the dark footer of a light page does not switch the conversion off', { timeout: 60000 }, async () => {
  const page = await open('mixed-footer', 'mixed.html?kind=footer');
  await untilColor(page, '#article', 'background-color', SURFACE);
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  await page.waitForTimeout(13000); // several looks at the page happen in this time
  assert.equal(await colorOf(page, '#article', 'background-color'), SURFACE);
  assert.equal((await state(browser, 'mixed-footer.localhost')).active, true);
  await page.close();
});

test('a dark page with one light strip far down is left alone, and darkened only while the strip is on screen', { timeout: 60000 }, async () => {
  const page = await open('mixed-band', 'mixed.html?kind=band');
  await settled('mixed-band');
  await page.waitForTimeout(1500);
  assert.equal(await colorOf(page, '.cta', 'background-color'), WHITE);
  assert.equal((await state(browser, 'mixed-band.localhost')).verdict, 'dark');
  await page.evaluate(() => document.getElementById('strip').scrollIntoView({ block: 'center' }));
  await untilColor(page, '#strip', 'background-color', SURFACE, { timeout: 8000, message: 'the strip to be darkened once it is on screen' });
  await page.close();
});

test('a dark page with a little light just below the fold is left alone', async () => {
  const page = await open('mixed-strip', 'mixed.html?kind=strip');
  await settled('mixed-strip');
  await page.waitForTimeout(1500);
  assert.equal(await colorOf(page, '.cta', 'background-color'), WHITE);
  assert.equal((await state(browser, 'mixed-strip.localhost')).verdict, 'dark');
  await page.close();
});

test('light things nobody can see (collapsed, hidden, faded out, parked off the page) do not make a dark page look light', { timeout: 60000 }, async () => {
  const page = await open('mixed-hidden', 'mixed.html?kind=hidden');
  await settled('mixed-hidden');
  await page.waitForTimeout(1500);
  assert.equal((await state(browser, 'mixed-hidden.localhost')).verdict, 'dark');
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  await page.waitForTimeout(7000);
  assert.equal(await colorOf(page, '.cta', 'background-color'), WHITE);
  assert.equal((await state(browser, 'mixed-hidden.localhost')).verdict, 'dark');
  await page.close();
});

test('a page that sets no colors at all gets the chosen text color, not glaring white', async () => {
  const page = await open('plain', 'plain.html');
  await untilColor(page, '#words', 'color', INK);
  assert.equal(await colorOf(page, '#title', 'color'), INK);
  assert.notEqual(await colorOf(page, '#link', 'color'), INK, 'links keep their own color');
  await page.close();
});

// ---- looking at the page must not disturb it, nor be fooled by it ---------------------------------

const look = async (host) => {
  const sw = await browser.worker();
  return sw.evaluate(async (part) => {
    const tab = (await chrome.tabs.query({})).find((t) => (t.url || '').includes(part));
    return chrome.tabs.sendMessage(tab.id, { type: 'dimsum:look' }, { frameId: 0 });
  }, `${host}.localhost`);
};

test('a page that animates its color changes is still seen as the light page it is', async () => {
  const page = await open('fade-look', 'transitions.html');
  await untilColor(page, 'body', 'background-color', SURFACE);
  await page.waitForTimeout(700);
  const seen = await look('fade-look');
  assert.equal(seen.view.dark, 0, `saw ${JSON.stringify(seen.view)}`);
  assert.equal(seen.view.light, seen.view.known);
  await page.close();
});

test('a converted page that animates its color changes stays converted, with no flicker', { timeout: 60000 }, async () => {
  const page = await open('fade-stay', 'transitions.html');
  await untilColor(page, '#one', 'background-color', (c) => c && luminance(c) < 0.05);
  await page.waitForTimeout(1000); // the fade to dark is over
  const settledAt = await colorOf(page, '#one', 'background-color');
  await page.evaluate(() => window.frames.clear());
  for (let i = 0; i < 4; i++) {
    await look('fade-stay');
    await page.waitForTimeout(300);
  }
  await page.waitForTimeout(9000); // and the looks Dimsum takes on its own
  assert.deepEqual(await page.evaluate(() => [...window.frames]), [settledAt], 'every frame painted the same converted color');
  assert.equal((await state(browser, 'fade-stay.localhost')).active, true);
  await page.close();
});

test('looking at a converted page starts no transitions on it, and leaves a running one alone', async () => {
  const page = await open('fade-quiet', 'transitions.html');
  await untilColor(page, '#one', 'background-color', (c) => c && luminance(c) < 0.05);
  await page.waitForTimeout(1000);
  await page.evaluate(() => { window.runs.length = 0; window.slide(); });
  await page.waitForTimeout(300);
  for (let i = 0; i < 3; i++) {
    await look('fade-quiet');
    await page.waitForTimeout(200);
  }
  assert.deepEqual(await page.evaluate(() => window.runs), ['transform'], 'only the page\'s own transition ran');
  const sliding = await page.evaluate(() => document.getElementById('mover').getAnimations().length);
  assert.equal(sliding, 1, 'the slide the page started is still going');
  await page.close();
});

test('darkening a page does not set off the color fades the page has declared', async () => {
  const page = await open('fade-switch', 'transitions.html');
  await untilColor(page, 'body', 'background-color', SURFACE);
  await page.waitForTimeout(600);
  assert.deepEqual(await page.evaluate(() => window.runs), [], 'no transition ran because of us');
  assert.equal(await colorOf(page, '#one', 'background-color'), await page.evaluate(() => [...window.frames].pop()), 'and the page was not caught half-way through one');
  await page.close();
});

test('a look does not swallow a transition the page asked for a moment earlier', { timeout: 60000 }, async () => {
  const page = await open('fade-pending', 'transitions.html');
  await untilColor(page, 'body', 'background-color', SURFACE);
  await page.waitForTimeout(800);
  await page.evaluate(() => window.startBlinking());
  const until = Date.now() + 3500;
  let looks = 0;
  while (Date.now() < until) {
    await look('fade-pending');
    looks++;
  }
  await page.evaluate(() => window.stopBlinking());
  await page.waitForTimeout(250);
  const { toggles, blinks } = await page.evaluate(() => ({ toggles: window.toggles, blinks: window.blinks }));
  assert.ok(looks > 20, `only ${looks} looks`);
  assert.ok(blinks >= toggles - 1, `${blinks} transitions for ${toggles} toggles, with ${looks} looks in between`);
  await page.close();
});

test('a look waits for a color fade of the page that is under way, instead of cutting it short', { timeout: 60000 }, async () => {
  const page = await open('fade-running', 'transitions.html');
  await untilColor(page, 'body', 'background-color', SURFACE);
  await page.waitForTimeout(800);
  await page.evaluate(() => window.startSlowFade());
  await page.waitForTimeout(400);
  // something that normally gets the page looked at right away: a theme-ish class on <body>
  await page.evaluate(() => document.body.classList.add('theme-fresh'));
  await page.waitForTimeout(2500);
  assert.deepEqual(await page.evaluate(() => window.slowLog), [], 'the fade was neither cancelled nor cut short');
  assert.ok((await page.evaluate(() => document.getElementById('slow').getAnimations().length)) >= 1, 'and is still going');
  await page.close();
});

// ---- noticing changes: promptly when something happens, not at all when nothing does ---------------

test('scrolling a light part of a dark page into view darkens it within a moment', async () => {
  const page = await open('prompt-scroll', 'mixed.html?kind=band');
  await settled('prompt-scroll');
  await page.waitForTimeout(3500); // well past the looks taken while loading
  await page.evaluate(() => document.getElementById('strip').scrollIntoView({ block: 'center' }));
  await untilColor(page, '#strip', 'background-color', SURFACE, { timeout: 1800, message: 'the strip to be darkened soon after scrolling to it' });
  await page.close();
});

test('an app that goes from a dark screen to a light one is converted right after the navigation, and released on the way back', { timeout: 60000 }, async () => {
  const page = await open('spa-push', 'spa.html');
  await settled('spa-push');
  await page.waitForTimeout(3500);
  assert.equal(await colorOf(page, '#cta', 'background-color'), WHITE, 'the dark screen is left alone');
  await page.evaluate(() => window.go('/docs'));
  await untilColor(page, '#card', 'background-color', (c) => c && luminance(c) < 0.05, { timeout: 2500, message: 'the light screen to be converted soon after navigating' });
  await page.waitForTimeout(1500);
  await page.evaluate(() => window.go('/landing'));
  await untilColor(page, '#cta', 'background-color', WHITE, { timeout: 6000, message: 'the dark screen to be left alone again' });
  await page.close();
});

test('an app that swaps a light screen for a dark one without any navigation is released too', { timeout: 60000 }, async () => {
  const page = await open('spa-silent', 'spa.html?how=silent&start=docs');
  await untilColor(page, '#card', 'background-color', (c) => c && luminance(c) < 0.05);
  await page.waitForTimeout(4000);
  await page.evaluate(() => window.go('/landing'));
  await untilColor(page, '#cta', 'background-color', WHITE, { timeout: 8000, message: 'the dark screen to be left alone' });
  await page.close();
});

test('an app that shows a white page first and paints itself dark after loading ends up left alone', { timeout: 60000 }, async () => {
  const page = await open('splash', 'splash.html?late=1500');
  await page.waitForSelector('#shell');
  await untilColor(page, '.cta', 'background-color', WHITE, { timeout: 12000, message: 'the dark app to be left alone' });
  assert.equal((await state(browser, 'splash.localhost')).active, false);
  await page.close();
});

test('a converted page where nothing happens is not looked at over and over', { timeout: 90000 }, async () => {
  const page = await open('calm', 'light.html');
  await untilColor(page, 'body', 'background-color', SURFACE);
  await page.waitForTimeout(16000); // loading and its aftermath are over
  const before = (await state(browser, 'calm.localhost')).look.n;
  await page.waitForTimeout(20000);
  const after = (await state(browser, 'calm.localhost')).look.n;
  assert.equal(after, before, `looked ${after - before} more times at a page that did not change`);
  await page.close();
});

test('a page that keeps switching between dark and light screens ends up darkened and stays that way', { timeout: 120000 }, async () => {
  const page = await open('waver', 'waver.html?every=2600');
  await settled('waver');
  // long enough for it to be caught changing its mind many times
  await waitFor(async () => {
    const samples = [];
    for (let i = 0; i < 6; i++) {
      samples.push((await state(browser, 'waver.localhost')).active);
      await page.waitForTimeout(1000);
    }
    return samples.every(Boolean);
  }, { timeout: 90000, interval: 500, message: 'the page to stay darkened through three slides' });
  await page.evaluate(() => window.stopOn('day'));
  await page.waitForTimeout(800);
  assert.equal(await colorOf(page, '#stage', 'background-color'), SURFACE);
  await page.close();
});

test('scrolling or typing on a long dark page does not work the whole page out again at every look', { timeout: 90000 }, async () => {
  const page = await open('longdark', 'long-dark.html');
  await settled('longdark');
  await page.waitForTimeout(2500);
  const before = (await state(browser, 'longdark.localhost')).look;
  const until = Date.now() + 6000;
  while (Date.now() < until) {
    await page.mouse.wheel(0, 300);
    await page.waitForTimeout(50);
  }
  await page.locator('#notes').scrollIntoViewIfNeeded();
  await page.locator('#notes').click();
  await page.keyboard.type('the quick brown fox jumps over the lazy dog', { delay: 120 });
  const after = (await state(browser, 'longdark.localhost')).look;
  assert.equal(after.verdict, 'dark');
  assert.ok(after.n - before.n >= 8, `only ${after.n - before.n} looks`);
  assert.ok(after.walks - before.walks <= 4, `${after.walks - before.walks} walks through the whole page in ${after.n - before.n} looks`);
  await page.close();
});

test('...and a long dark page whose lower screens turn light is still found out', { timeout: 90000 }, async () => {
  const page = await open('longdark2', 'long-dark.html');
  await settled('longdark2');
  await page.waitForTimeout(2500);
  await page.mouse.wheel(0, 200);
  await page.waitForTimeout(900);
  assert.equal((await state(browser, 'longdark2.localhost')).active, false);
  assert.equal(await page.evaluate(() => window.turnLight()), true, 'the page is as long as it was');
  await waitFor(async () => (await state(browser, 'longdark2.localhost')).active, { timeout: 30000, interval: 500, message: 'the page, light now for the most part, to be converted' });
  await page.close();
});

test('a light page drawn inside web components is seen as light, whatever the page behind them says', async () => {
  const page = await open('shadowlight', 'shadow-light.html');
  await waitFor(async () => (await state(browser, 'shadowlight.localhost'))?.active, { message: 'the page to be converted' });
  await waitFor(() => page.evaluate(() => getComputedStyle(document.querySelector('x-app').shadowRoot.getElementById('panel')).backgroundColor === 'rgb(23, 23, 23)'), { message: 'the panel in the open shadow root to go dark' });
  await waitFor(() => page.evaluate(() => getComputedStyle(window.closedRoot.getElementById('panel2')).backgroundColor === 'rgb(23, 23, 23)'), { message: 'the panel in the closed shadow root to go dark' });
  await page.close();
});

test('a page that keeps changing a theme-ish class on its body is still looked at - it cannot put the look off forever', { timeout: 60000 }, async () => {
  const page = await open('busyroot', 'busy-root.html?start=night&every=200');
  await settled('busyroot');
  await page.waitForTimeout(2500);
  assert.equal(await colorOf(page, '#cta', 'background-color'), WHITE, 'dark to begin with: left alone');
  await page.evaluate(() => window.turn('day'));
  await untilColor(page, '#stage', 'background-color', SURFACE, { timeout: 9000, message: 'the page, now light, to be converted' });
  await page.close();
});

test('...and on a converted page those looks come less and less often while they keep saying the same', { timeout: 90000 }, async () => {
  const page = await open('busyroot2', 'busy-root.html?start=day&every=600');
  await untilColor(page, '#stage', 'background-color', SURFACE);
  await page.waitForTimeout(3000);
  const before = (await state(browser, 'busyroot2.localhost')).look.n;
  await page.waitForTimeout(24000);
  const after = (await state(browser, 'busyroot2.localhost')).look.n;
  assert.ok(after - before <= 5, `${after - before} looks in 24 seconds at a page whose colors never changed`);
  await page.close();
});

test('what the worker remembers about a tab does not grow with every page and frame the tab has shown', { timeout: 60000 }, async () => {
  const page = await open('policy-keys', 'svg.html');
  const sw = await browser.worker();
  const count = () => sw.evaluate(async (part) => {
    const tab = (await chrome.tabs.query({})).find((t) => (t.url || '').includes(part));
    const keys = Object.keys(await chrome.storage.session.get(null)).filter((k) => k.startsWith(`csp:${tab.id}:`));
    return keys.length;
  }, 'policy-keys.localhost');
  await untilColor(page, 'body', 'background-color', SURFACE);
  await page.reload(); // (the very first page after the browser starts can come before the worker listens)
  await waitFor(async () => (await count()) >= 3, { message: 'the page and its two frames to be on record' });
  for (let i = 0; i < 4; i++) {
    await page.reload();
    await untilColor(page, 'body', 'background-color', SURFACE);
  }
  await page.waitForTimeout(800);
  assert.equal(await count(), 3, 'one record for the page and one for each of its two frames');
  await page.close();
});
