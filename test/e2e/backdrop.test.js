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

test('words that are laid over a bright picture a moment after it appeared still get it dimmed enough to read them', { timeout: 40000 }, async () => {
  const page = await open();
  const f = await untilStyle(page, '#late-img', 'filter', (v) => /^brightness\(/.test(v) && brightness(v) <= 0.4, { timeout: 12000, message: 'the picture to go properly dark once words lie on it' });
  assert.ok(brightness(f) <= 0.4, f);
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

const openOvertext = async () => {
  const page = await browser.ctx.newPage();
  await page.goto(server.url('overtext', 'overtext.html'));
  await untilColor(page, 'body', 'background-color', SURFACE);
  return page;
};

test('a bright photo that is not white at all is still darkened where our light text now sits on it', async () => {
  const page = await openOvertext();
  const b = brightness(await untilStyle(page, '#sky-img', 'filter', (f) => brightness(f) < 1, { message: 'the photo under the heading to be dimmed' }));
  assert.ok(b <= 0.55, `photo under text: ${b}`);
  const box = await page.locator('#sky-img').boundingBox();
  const behind = lum(await pixel(page, box.x + box.width - 8, box.y + box.height - 8));
  const text = luminance(await colorOf(page, '#sky-text', 'color'));
  assert.ok((text + 0.05) / (behind + 0.05) >= 3.5, `text ${text.toFixed(2)} on ${behind.toFixed(2)}`);
  assert.equal(await style(page, '#sky-alone', 'filter'), 'none', 'the same photo with nothing on it stays as it is');
  await page.close();
});

test('the same for a photo used as a css background: washed dark under text, left alone without', async () => {
  const page = await openOvertext();
  await untilStyle(page, '#sky-banner', 'background-image', (v) => /gradient/.test(v) && /photo-sky/.test(v), { message: 'the banner photo to get a dark wash' });
  const box = await page.locator('#sky-banner').boundingBox();
  const behind = lum(await pixel(page, box.x + box.width - 6, box.y + box.height - 6));
  const text = luminance(await colorOf(page, '#sky-banner-text', 'color'));
  assert.ok((text + 0.05) / (behind + 0.05) >= 3.5, `text ${text.toFixed(2)} on ${behind.toFixed(2)}`);
  assert.doesNotMatch(await style(page, '#sky-plain', 'background-image'), /gradient/, 'a photo with nothing written on it stays as it is');
  await page.close();
});

test('...and for one set in a style attribute, or named by a variable: dark enough behind the words to read them', async () => {
  const page = await openOvertext();
  for (const id of ['inline-banner', 'var-banner']) {
    await waitFor(async () => {
      const box = await page.locator(`#${id}`).boundingBox();
      const behind = lum(await pixel(page, box.x + box.width - 6, box.y + box.height - 6));
      const text = luminance(await colorOf(page, `#${id}-text`, 'color'));
      return (text + 0.05) / (behind + 0.05) >= 3.5;
    }, { timeout: 8000, message: `#${id}: the photo behind the words to go dark` });
    assert.match(await style(page, `#${id}`, 'background-image'), /photo-sky/, 'the photo is still there');
  }
  // light words on a dark photo: left exactly as they are
  assert.equal(await style(page, '#var-plain', 'box-shadow'), 'none');
  await page.close();
});

test('a photo behind words the site made white itself, or behind nothing but a caption next to it, is not washed', async () => {
  const page = await openOvertext();
  await untilStyle(page, '#sky-banner', 'background-image', (v) => /gradient/.test(v), { message: 'the banner with our words on it to get its wash (so the page has been gone over)' });
  await page.waitForTimeout(600);
  assert.doesNotMatch(await style(page, '#sky-own', 'background-image'), /gradient/);
  assert.doesNotMatch(await style(page, '#thumb', 'background-image'), /gradient/);
  await page.close();
});

test('the wash for a picture named on one element stays on that element, and on top of the shadow the page gave it', async () => {
  const page = await openOvertext();
  const shadow = await untilStyle(page, '#hero2', 'box-shadow', (v) => /inset/.test(v), { timeout: 8000, message: '#hero2 to get its wash' });
  const ring = await style(page, '#card-plain', 'box-shadow'); // the page's red ring, as converted
  assert.match(ring, /^rgb\(2\d\d, 0, 0\) 0px 0px 0px 4px$/);
  assert.ok(shadow.endsWith(`, ${ring}`), `its own ring is still there: ${shadow}`);
  await page.waitForTimeout(600);
  for (const id of ['#card-plain', '#card-dark']) assert.equal(await style(page, id, 'box-shadow'), ring, `${id} keeps exactly the shadow it had`);
  await page.close();
});

test('words that arrive on a picture a moment after the picture itself still get it washed', { timeout: 40000 }, async () => {
  const page = await openOvertext();
  await untilStyle(page, '#var-late', 'box-shadow', (v) => /inset/.test(v), { timeout: 15000, message: '#var-late to get its wash once its words are there' });
  await page.close();
});

test('a video or a canvas with words on it that we turned light is darkened too; one with white words of its own, or none, is not', async () => {
  const page = await openOvertext();
  for (const id of ['vid', 'cv']) {
    const b = brightness(await untilStyle(page, `#${id}`, 'filter', (f) => brightness(f) < 1, { timeout: 8000, message: `#${id} to be dimmed` }));
    assert.ok(b <= 0.6, `#${id}: ${b}`);
  }
  await page.locator('#cv').scrollIntoViewIfNeeded();
  const box = await page.locator('#cv').boundingBox();
  const behind = lum(await pixel(page, box.x + box.width - 8, box.y + box.height - 8));
  const text = luminance(await colorOf(page, '#cv-text', 'color'));
  assert.ok((text + 0.05) / (behind + 0.05) >= 3.5, `text ${text.toFixed(2)} on ${behind.toFixed(2)}`);
  assert.equal(await style(page, '#vid-light', 'filter'), 'none');
  assert.equal(await style(page, '#vid-alone', 'filter'), 'none');
  await page.close();
});

test('a dark logo shipped as a tall strip of animation frames is flipped to light like any other dark icon', async () => {
  const page = await openOvertext();
  for (const id of ['#strip', '#strip-xo']) {
    await untilStyle(page, id, 'background-image', (v) => /^url\("data:image\/png/.test(v), { timeout: 8000, message: `${id}: a light copy of the strip` });
    await page.locator(id).scrollIntoViewIfNeeded();
    const box = await page.locator(id).boundingBox();
    const mark = await pixel(page, box.x + 30, box.y + 30);
    assert.ok(mark[0] > 180, `${id}: the mark is light now, ${mark}`);
  }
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
