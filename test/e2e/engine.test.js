import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { serve, launch, waitFor, style, untilStyle, colorOf, untilColor, rgb, luminance, state, getStorage, SURFACE, EDGE, INK } from './harness.js';

let server, browser, plain;
before(async () => {
  server = await serve();
  browser = await launch();
  plain = await launch({ extension: false });
});
after(async () => {
  await browser?.close();
  await plain?.close();
  await server?.close();
});

async function open(host, file, b = browser) {
  const page = await b.ctx.newPage();
  await page.goto(server.url(host, file));
  return page;
}
// A light page, converted: resolves once the body background has landed on the dark surface.
async function converted(host, file = 'light.html') {
  const page = await open(host, file);
  await untilStyle(page, 'body', 'background-color', SURFACE);
  return page;
}

test('a light page turns dark: white becomes the surface, black text becomes soft white', async () => {
  const page = await converted('basic');
  assert.equal(await style(page, 'body', 'color'), INK);
  const html = luminance(await style(page, 'html', 'background-color'));
  assert.ok(html < 0.03 && html > luminance(SURFACE), `html background luminance ${html}`);
  await page.close();
});

test('a brand-colored button keeps its color and its white label', async () => {
  const page = await converted('basic');
  const [r, g, b] = rgb(await style(page, '.btn', 'background-color'));
  assert.ok(b > r + 60 && b > g + 30, `button is no longer blue: ${[r, g, b]}`);
  const lum = luminance(await style(page, '.btn', 'background-color'));
  assert.ok(lum > 0.06 && lum < 0.2, `button luminance ${lum}`);
  assert.equal(await style(page, '.btn', 'color'), 'rgb(255, 255, 255)');
  await page.close();
});

test('borders fold down to a visible edge and dark shadows are kept', async () => {
  const page = await converted('basic');
  assert.equal(await style(page, '.card', 'border-top-color'), EDGE);
  assert.match(await style(page, '.card', 'box-shadow'), /^rgba\(0, 0, 0, 0\.2\)/);
  await page.close();
});

test('secondary text stays dimmer than primary text, links stay blue, both readable', async () => {
  const page = await converted('basic');
  const muted = luminance(await style(page, '.muted', 'color'));
  assert.ok(muted < luminance(INK) && muted > 0.25, `muted luminance ${muted}`);
  const link = await style(page, 'a', 'color');
  const [r, , b] = rgb(link);
  assert.ok(b > r + 40 && luminance(link) > 0.25, `link ${link}`);
  await page.close();
});

test('gradients are converted stop by stop', async () => {
  const page = await converted('basic');
  assert.equal(await style(page, '.grad', 'background-image'), `linear-gradient(${SURFACE}, ${SURFACE})`);
  await page.close();
});

test('rules inside @media and @supports are converted', async () => {
  const page = await converted('basic');
  assert.equal(await style(page, '.mq', 'background-color'), SURFACE);
  assert.equal(await style(page, '.deep', 'background-color'), SURFACE);
  await page.close();
});

test("the page's own cascade decides the winner: !important, nesting and layers behave as before", async () => {
  const page = await converted('basic');
  assert.equal(await style(page, '.imp.low', 'background-color'), SURFACE, '!important rule should still win');
  assert.equal(await style(page, '.nest .inner', 'background-color'), SURFACE, 'nested rule');
  assert.equal(await style(page, '.nest .inner', 'color'), INK, 'nested rule');
  assert.equal(await style(page, '.layered', 'background-color'), SURFACE, 'layered rule');
  assert.equal(await style(page, '.layered.loser', 'background-color'), 'rgb(30, 30, 30)', 'stronger rule in the same layer');
  assert.equal(await style(page, '.layered.unlayered-wins', 'background-color'), 'rgb(30, 30, 30)', 'unlayered rule must still beat the layer');
  await page.close();
});

test('state and pseudo-element rules are converted too', async () => {
  const page = await converted('basic');
  await page.hover('.hover');
  await untilStyle(page, '.hover', 'background-color', SURFACE);
  assert.equal(await style(page, '.before', 'color', '::before'), INK);
  assert.equal(await style(page, '.before', 'background-color', '::before'), SURFACE);
  await page.close();
});

test('colors inside running keyframe animations are converted', async () => {
  const page = await converted('basic');
  await untilStyle(page, '.anim', 'background-color', SURFACE);
  await page.close();
});

test('form controls and scrollbars are told the page is dark', async () => {
  const page = await converted('basic');
  assert.equal(await style(page, 'html', 'color-scheme'), 'dark');
  assert.equal(await style(page, '.scheme', 'color-scheme'), 'dark');
  await page.close();
});

test('printing keeps the original light colors', async () => {
  const page = await converted('basic');
  await page.emulateMedia({ media: 'print' });
  assert.equal(await style(page, 'body', 'background-color'), 'rgb(255, 255, 255)');
  assert.equal(await style(page, 'body', 'color'), 'rgb(0, 0, 0)');
  await page.close();
});

test("the page's DOM is left exactly as the site wrote it", async () => {
  const page = await converted('basic');
  const reference = await open('basic', 'light.html', plain);
  assert.equal(await page.evaluate(() => document.documentElement.outerHTML), await reference.evaluate(() => document.documentElement.outerHTML));
  await page.close();
  await reference.close();
});

test('an already-dark page is left exactly as it is, light accents included', async () => {
  const page = await open('native', 'dark.html');
  await waitFor(async () => (await state(browser, 'native.localhost'))?.verdict === 'dark', { message: 'the page to be judged dark' });
  await page.waitForTimeout(300);
  assert.equal(await style(page, 'body', 'background-color'), 'rgb(13, 17, 23)');
  assert.equal(await style(page, 'body', 'color'), 'rgb(230, 237, 243)');
  assert.equal(await style(page, '.cta', 'background-color'), 'rgb(255, 255, 255)');
  assert.equal(await style(page, '.cta', 'color'), 'rgb(0, 0, 0)');
  assert.equal(await style(page, '.badge', 'background-color'), 'rgb(246, 248, 250)');
  assert.equal(await style(page, '.inline-light', 'background-color'), 'rgb(255, 255, 255)');
  assert.equal(await style(page, 'html', 'color-scheme'), 'normal');
  const st = await state(browser, 'native.localhost');
  assert.equal(st.active, false);
  await page.close();
});

test('what it learned about a site is remembered for the next visit', async () => {
  const dark = await open('memo-dark', 'dark.html');
  const light = await open('memo-light', 'light.html');
  const port = new URL(server.origin('x')).port;
  await waitFor(async () => {
    const s = await getStorage(browser, [`v:memo-dark.localhost:${port}`, `v:memo-light.localhost:${port}`]);
    return s[`v:memo-dark.localhost:${port}`]?.v === 'dark' && s[`v:memo-light.localhost:${port}`]?.v === 'light';
  }, { timeout: 8000, message: 'both verdicts to be stored' });
  await dark.close();
  await light.close();
});

// ---- variables that hold different kinds of things in different places -----------------------------

test('a variable that is a color here and something else there is still converted where it is a color', async () => {
  const page = await open('varmix', 'varmix.html');
  await untilColor(page, 'body', 'background-color', SURFACE);
  await untilColor(page, '#pill', 'background-color', (c) => c && luminance(c) < 0.05, { message: 'the pill to go dark' });
  assert.ok(luminance(await colorOf(page, '#pill', 'color')) > 0.5, 'with light text on it');
  // where the same variable is `none` or a picture, nothing is lost
  assert.equal(await colorOf(page, '#ghost', 'background-color'), 'rgba(0, 0, 0, 0)');
  assert.match(await style(page, '#hero', 'background-image'), /^linear-gradient\(rgb\(16, 20, 24\)/);
  await page.close();
});

test('a gradient kept in a variable is converted: no dark-turned-light text on a still-bright badge', async () => {
  const page = await open('vargrad', 'varmix.html');
  await untilColor(page, 'body', 'background-color', SURFACE);
  for (const id of ['#badge', '#badge2']) {
    await untilStyle(page, id, 'background-image', (v) => v && !v.includes('rgb(255, 229, 0)'), { message: `${id}: the gold gradient to be converted` });
    const stops = [...(await style(page, id, 'background-image')).matchAll(/rgba?\([^)]*\)|oklch\([^)]*\)/g)].map((m) => m[0]);
    assert.equal(stops.length, 2, `two stops in ${await style(page, id, 'background-image')}`);
    const text = luminance(await colorOf(page, id, 'color'));
    for (const stop of stops) {
      const bg = luminance(await page.evaluate((c) => { const x = new OffscreenCanvas(1, 1).getContext('2d'); x.fillStyle = c; x.fillRect(0, 0, 1, 1); const d = x.getImageData(0, 0, 1, 1).data; return `rgb(${d[0]}, ${d[1]}, ${d[2]})`; }, stop));
      assert.ok((Math.max(text, bg) + 0.05) / (Math.min(text, bg) + 0.05) >= 3, `${id}: text is readable on ${stop}`);
    }
  }
  await untilStyle(page, '#sheet', 'background-image', (v) => v && !v.includes('rgb(255, 255, 255)'), { message: 'the paper gradient to be converted' });
  await page.close();
});

test('a variable holding a whole background at once is left exactly as it was', async () => {
  const page = await open('varwhole', 'varmix.html');
  await untilColor(page, 'body', 'background-color', SURFACE);
  await page.waitForTimeout(300);
  assert.equal(await colorOf(page, '#whole', 'background-color'), 'rgb(250, 250, 250)');
  assert.match(await style(page, '#whole', 'background-image'), /paper\.png/);
  await page.close();
});

test('a border whose color sits in a variable that is `none` elsewhere is converted', async () => {
  const page = await open('varline', 'varmix.html');
  await untilColor(page, 'body', 'background-color', SURFACE);
  await untilColor(page, '#framed', 'border-top-color', (c) => c && luminance(c) < 0.2);
  await page.close();
});

test('a picture whose relative url sits in a variable still loads from next to its own stylesheet', async () => {
  const page = await open('varurl', 'varmix.html');
  await untilColor(page, 'body', 'background-color', SURFACE);
  await page.waitForTimeout(400);
  const base = server.url('varurl', 'sub/');
  assert.equal(await style(page, '#rel-image', 'background-image'), `url("${base}pic.png")`);
  assert.equal(await style(page, '#rel-short', 'background-image'), `url("${base}img/pic.png")`);
  assert.equal(await style(page, '#rel-border', 'border-image-source'), `url("${base}pic.png")`);
  await page.close();
});

test('when a variable later turns out to hold several things at once, what was built around it is taken back', async () => {
  const page = await open('varlate', 'varmix.html');
  await untilColor(page, '#late', 'background-color', (c) => c && luminance(c) < 0.05, { message: 'the pill to go dark at first' });
  await page.evaluate(() => window.addLate());
  await untilColor(page, '#late', 'background-color', 'rgb(250, 250, 250)', { message: 'its whole background to be back as the page has it' });
  assert.match(await style(page, '#late', 'background-image'), /paper\.png/);
  await page.close();
});

test('a gradient given as the fallback of a variable nobody defines is converted', async () => {
  const page = await open('varfallback', 'varmix.html');
  await untilColor(page, 'body', 'background-color', SURFACE);
  const image = await untilStyle(page, '#fallback', 'background-image', (v) => v && /gradient/.test(v) && !/rgb\(255, 255, 255\)/.test(v), { message: 'the white gradient to be converted' });
  const stops = await page.evaluate((text) => [...text.matchAll(/rgba?\([^)]*\)|color\([^)]*\)|oklch\([^)]*\)|oklab\([^)]*\)/g)].map((m) => { const x = new OffscreenCanvas(1, 1).getContext('2d'); x.fillStyle = m[0]; x.fillRect(0, 0, 1, 1); const d = x.getImageData(0, 0, 1, 1).data; return `rgb(${d[0]}, ${d[1]}, ${d[2]})`; }), image);
  assert.ok(stops.length >= 2, image);
  for (const stop of stops) assert.ok(luminance(stop) < 0.08, `a dark stop, not ${stop} (in ${image})`);
  await page.close();
});

// ---- gradients and other values assembled from variables --------------------------------------------

// every color mentioned in a computed value, as rgb()
const colorsIn = (page, text) => page.evaluate((t) => [...t.matchAll(/rgba?\([^)]*\)|color\([^)]*\)|oklch\([^)]*\)|oklab\([^)]*\)/g)].map((m) => {
  const x = new OffscreenCanvas(1, 1).getContext('2d');
  x.fillStyle = m[0];
  x.fillRect(0, 0, 1, 1);
  const d = x.getImageData(0, 0, 1, 1).data;
  return d[3] < 8 ? 'transparent' : `rgb(${d[0]}, ${d[1]}, ${d[2]})`;
}), text);

test('gradients built the Tailwind way, from variables holding their stops, are converted', async () => {
  const page = await open('twgrad', 'gradients.html');
  await untilColor(page, 'body', 'background-color', SURFACE);
  for (const id of ['#tw3', '#tw3via', '#tw4']) {
    const image = await untilStyle(page, id, 'background-image', (v) => v && /gradient/.test(v) && !/rgb\(255, 255, 255\)|color\(srgb 1 1 1\)/.test(v), { message: `${id}: its white stop to be converted` });
    const stops = (await colorsIn(page, image)).filter((c) => c !== 'transparent');
    assert.ok(stops.length >= 2, `${id}: ${image}`);
    for (const stop of stops) assert.ok(luminance(stop) < 0.1, `${id}: a dark stop, not ${stop} (in ${image})`);
  }
  await page.close();
});

test('...and a gradient element inside one that only sets the colors still gets none, as on the page itself', async () => {
  const plainPage = await open('twgrad-plain', 'gradients.html', plain);
  const before = await style(plainPage, '#tw4inner', 'background-image');
  await plainPage.close();
  const page = await open('twgrad-leak', 'gradients.html');
  await untilColor(page, 'body', 'background-color', SURFACE);
  await untilStyle(page, '#tw4', 'background-image', (v) => v && !/rgb\(255, 255, 255\)|color\(srgb 1 1 1\)/.test(v));
  assert.equal(await style(page, '#tw4inner', 'background-image'), before);
  await page.close();
});

test('a whole border or a whole background kept in one variable is converted', async () => {
  const page = await open('wholevar', 'gradients.html');
  await untilColor(page, 'body', 'background-color', SURFACE);
  await untilColor(page, '#ruled', 'border-top-color', (c) => c && luminance(c) < 0.1, { message: 'the border to go dark' });
  assert.equal(await style(page, '#ruled', 'border-top-width'), '2px');
  await untilColor(page, '#underlined', 'border-bottom-color', (c) => c && luminance(c) < 0.1);
  assert.equal(await style(page, '#underlined', 'border-top-style'), 'none');
  await untilColor(page, '#panel', 'background-color', (c) => c && luminance(c) < 0.05, { message: 'the panel to go dark' });
  assert.match(await style(page, '#panel', 'background-image'), /^url\("data:image\/gif/);
  await page.close();
});

test('colors written as light/dark toggles (lightningcss) are converted like any other color', async () => {
  const page = await open('toggles', 'toggles.html');
  await untilColor(page, 'body', 'background-color', SURFACE);
  await untilColor(page, '#card', 'background-color', SURFACE);
  await untilColor(page, '#card', 'border-top-color', (c) => c && luminance(c) < 0.1, { message: 'the border to go dark' });
  assert.ok(luminance(await colorOf(page, '#card', 'color')) > 0.5, 'text is light');
  await untilColor(page, '#direct', 'background-color', (c) => c && luminance(c) < 0.05);
  assert.ok(luminance(await colorOf(page, '#direct', 'color')) > 0.5);
  await page.close();
});
