import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { serve, launch, waitFor, style, untilStyle, untilColor, colorOf, pixel, pixelOf, luminance, SURFACE } from './harness.js';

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

async function open(host = 'backdrop', b = browser) {
  const page = await b.ctx.newPage();
  await page.goto(server.url(host, 'backdrop.html'));
  if (b === browser) await untilColor(page, 'body', 'background-color', SURFACE);
  return page;
}
// How far a picture's whites are taken down, from either form of filter: plain brightness()
// (everything dimmed alike), or the svg filter that dims grays and keeps colors.
const brightness = (f) => {
  const k = /^url\("data:image\/svg\+xml/.test(f || '') && /k2="([\d.]+)"/.exec(decodeURIComponent(f));
  return Number(k ? k[1] : (/brightness\((0?\.\d+|1)\)/.exec(f || '') || [])[1]);
};
const lum = ([r, g, b]) => luminance(`rgb(${r}, ${g}, ${b})`);
const untilPixel = (page, sel, ok, message) => waitFor(async () => { const p = await pixelOf(page, sel); return ok(p) ? p : false; }, { message });
const light = ([r, g, b]) => r > 170 && g > 170 && b > 170;
const dark = ([r, g, b]) => r < 75 && g < 75 && b < 75;

test('a bright picture with text laid over it is dimmed much further, so the text can be read', async () => {
  const page = await open();
  const hero = brightness(await untilStyle(page, '#hero-img', 'filter', (f) => brightness(f) < 1));
  const alone = brightness(await untilStyle(page, '#plain-img', 'filter', (f) => brightness(f) < 1));
  assert.ok(alone >= 0.55, `picture on its own: ${alone}`);
  assert.ok(hero <= 0.4, `picture under text: ${hero}`);
  assert.match(await style(page, '#hero-img', 'filter'), /^brightness\(/, 'under text every part of the picture has to go dark, colors too');
  const box = await page.locator('#hero-img').boundingBox();
  const behind = lum(await pixel(page, box.x + box.width - 6, box.y + 6)); // white corner of the picture
  const text = luminance(await colorOf(page, '#hero-text', 'color'));
  assert.ok((text + 0.05) / (behind + 0.05) >= 4, `text ${text.toFixed(2)} on ${behind.toFixed(2)}`);
  await page.close();
});

test('text that brings its own backing (a tooltip, a caption chip) does not get the picture dimmed further', async () => {
  const page = await open();
  const b = brightness(await untilStyle(page, '#chip-img', 'filter', (f) => brightness(f) < 1));
  assert.ok(b >= 0.55, `picture under a chip: ${b}`);
  await page.close();
});

test('a caption that was light to begin with does not get its picture dimmed further either', async () => {
  const page = await open();
  const b = brightness(await untilStyle(page, '#caption-img', 'filter', (f) => brightness(f) < 1));
  assert.ok(b >= 0.55, `picture under a white caption: ${b}`);
  await page.close();
});

test('on a site that is already dark, a light picture with dark text on it is not dimmed at all', async () => {
  const page = await browser.ctx.newPage();
  await page.goto(server.url('darkhero', 'dark-images.html'));
  await untilStyle(page, '#product', 'filter', (f) => brightness(f) < 1); // images are being handled...
  await page.waitForTimeout(500);
  assert.equal(await style(page, '#light-hero', 'filter'), 'none', '...but not the one whose dark text needs it light');
  await page.close();
});

test('a light texture behind text is darkened but still there', async () => {
  const page = await open();
  for (const sel of ['#texture', '#xo-texture', '#inline-texture']) {
    await waitFor(async () => { const b = await page.locator(sel).boundingBox(); return dark(await pixel(page, b.x + 3, b.y + 3)); }, { message: `${sel} to darken` });
    assert.match(await style(page, sel, 'background-image'), /gradient.*paper\.png/, sel);
  }
  await page.close();
});

test('dark icons used as CSS backgrounds are flipped to light: sprites, svg files, inline svg', async () => {
  const page = await open();
  for (const sel of ['#sprite', '#xo-sprite', '#svg-data', '#svg-default', '#svg-file']) {
    await untilPixel(page, sel, light, `${sel} to turn light`);
  }
  await page.close();
});

test('an icon painted with background-color through a mask is treated as ink, a faded panel is not', async () => {
  const page = await open();
  await untilColor(page, '#mask-icon', 'background-color', (c) => c && luminance(c) > 0.5);
  await untilColor(page, '#mask-split', 'background-color', (c) => c && luminance(c) > 0.5);
  assert.equal(await colorOf(page, '#mask-fade', 'background-color'), SURFACE);
  await page.close();
});

test('colorful icons and ordinary photos used as backgrounds are left alone', async () => {
  const page = await open();
  const reference = await open('backdrop', plain);
  await untilPixel(page, '#svg-data', light, 'the page to be processed');
  const [r, g, b] = await pixelOf(page, '#svg-red');
  assert.ok(r > 200 && g < 90 && b < 90, `red icon is ${[r, g, b]}`);
  assert.equal(await style(page, '#photo-bg', 'background-image'), await style(reference, '#photo-bg', 'background-image'));
  await page.close();
  await reference.close();
});

test('background images no element uses are never fetched', async () => {
  const page = await open('backdrop-unused');
  await untilPixel(page, '#svg-data', light, 'the page to be processed');
  await page.waitForTimeout(500);
  assert.deepEqual(server.hits.filter((h) => h.includes('unused-on-this-page')), []);
  await page.close();
});
