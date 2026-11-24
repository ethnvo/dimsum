import test from 'node:test';
import assert from 'node:assert/strict';
import '../../src/shared/color.js';
import '../../src/shared/imagestats.js';

const { imagestats } = globalThis.Dimsum;

// Paint a w*h RGBA bitmap from a per-pixel function, like a tiny canvas.
function bitmap(w, h, at) {
  const data = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const [r, g, b, a = 255] = at(x, y);
    data.set([r, g, b, a], (y * w + x) * 4);
  }
  return [data, w, h];
}
const box = (x, y, x0, y0, x1, y1) => x >= x0 && x < x1 && y >= y0 && y < y1;
const noise = (x, y) => ((x * 73856093) ^ (y * 19349663)) & 31;
const judge = (w, h, at) => imagestats.classify(imagestats.measure(...bitmap(w, h, at)));

test('a product photo on a white studio background is glare', () => {
  // navy garment covering the middle ~35% of the frame, pure white around it
  const r = judge(48, 48, (x, y) => (box(x, y, 12, 8, 36, 42) ? [28, 52, 140] : [255, 255, 255]));
  assert.equal(r.kind, 'glare');
  assert.ok(r.amount > 0.55 && r.amount < 0.75, `amount ${r.amount}`);
});

test('a white object on a white background is glare, at full strength', () => {
  const r = judge(48, 48, (x, y) => (box(x, y, 12, 8, 36, 42) ? [236, 236, 238] : [255, 255, 255]));
  assert.equal(r.kind, 'glare');
  assert.ok(r.amount > 0.95, `amount ${r.amount}`);
});

test('a scanned page - black text on white, no margin of pure white needed - is glare', () => {
  const r = judge(48, 48, (x, y) => (y % 6 === 2 && x > 4 && x < 44 ? [20, 20, 20] : [250, 250, 248]));
  assert.equal(r.kind, 'glare');
});

test('an ordinary photo is left alone', () => {
  assert.equal(judge(48, 36, (x, y) => [40 + noise(x, y), 70 + noise(y, x), 35 + (noise(x + 7, y) >> 1)]).kind, 'none');
});

test('a bright but colorful photo (sky, sand, snow at sunset) is left alone', () => {
  assert.equal(judge(48, 36, (x, y) => [120 + y + (noise(x, y) >> 2), 170 + (y >> 1), 235]).kind, 'none');
  assert.equal(judge(48, 36, (x, y) => [250, 225 - (y >> 1), 170 + (noise(x, y) >> 2)]).kind, 'none');
});

test('a subject that fills the frame, with only a sliver of white, is left alone', () => {
  assert.equal(judge(48, 48, (x, y) => (box(x, y, 2, 2, 46, 46) ? [150 + noise(x, y), 60, 40] : [255, 255, 255])).kind, 'none');
});

test('a dark glyph on a transparent background needs lightening', () => {
  assert.equal(judge(48, 24, (x, y) => (box(x, y, 5, 7, 43, 17) ? [12, 12, 12, 255] : [0, 0, 0, 0])).kind, 'glyph');
});

test('thin dark line art on transparency (a formula, a signature) needs lightening', () => {
  assert.equal(judge(48, 24, (x, y) => (y === 12 || x === 24 ? [0, 0, 0, 255] : [0, 0, 0, 0])).kind, 'glyph');
});

test('thin strokes that survive the thumbnail only as soft, half-transparent pixels are still a glyph', () => {
  // what a wordmark looks like once squeezed to 48x8: no fully opaque pixel left
  const r = judge(48, 8, (x, y) => ((x + y) % 3 === 0 ? [0, 0, 0, 95] : [0, 0, 0, 0]));
  assert.equal(r.kind, 'glyph');
});

test('light or colorful glyphs on transparency are already fine on a dark page', () => {
  assert.equal(judge(48, 24, (x, y) => (box(x, y, 5, 7, 43, 17) ? [250, 250, 250, 255] : [0, 0, 0, 0])).kind, 'none');
  assert.equal(judge(48, 24, (x, y) => (box(x, y, 5, 7, 43, 17) ? [230, 60, 40, 255] : [0, 0, 0, 0])).kind, 'none');
});

test('a multi-color logo with some dark parts is not inverted', () => {
  // dark wordmark next to a saturated mark: inverting would wreck the mark's color
  const r = judge(48, 24, (x, y) => (box(x, y, 4, 6, 20, 18) ? [230, 60, 40, 255] : box(x, y, 24, 6, 44, 18) ? [15, 15, 15, 255] : [0, 0, 0, 0]));
  assert.equal(r.kind, 'none');
});

test('a dark photo with transparent rounded corners is not mistaken for a glyph', () => {
  const r = judge(48, 48, (x, y) => ((x < 3 || x > 44) && (y < 3 || y > 44) ? [0, 0, 0, 0] : [30 + noise(x, y), 35 + noise(y, x), 40]));
  assert.equal(r.kind, 'none');
});

test('an empty or fully transparent image is left alone', () => {
  assert.equal(judge(8, 8, () => [0, 0, 0, 0]).kind, 'none');
});

// ---- turning dark glyph images light (CSS background icons) ------------------------------------

const { color } = globalThis.Dimsum;
const theme = color.makeTheme();
const INK = 'rgb(232, 232, 232)'; // black as text, see color.test.js

test('lighten: dark pixels become light, light ones and alpha are left alone', () => {
  const data = new Uint8ClampedArray([0, 0, 0, 255, 0, 0, 0, 128, 250, 250, 250, 255, 9, 9, 9, 0]);
  imagestats.lighten(data, theme);
  assert.deepEqual([...data], [232, 232, 232, 255, 232, 232, 232, 128, 250, 250, 250, 255, 9, 9, 9, 0]);
});

test('recolorSvg: dark paint attributes become light', () => {
  const out = imagestats.recolorSvg(`<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 16 16' fill='#000'><path stroke="black" d='M0 0h16v16H0z'/></svg>`, theme);
  assert.ok(out.includes(`fill='${INK}'`), out);
  assert.ok(out.includes(`stroke="${INK}"`), out);
});

test('recolorSvg: an svg that relies on the default black fill gets a light default', () => {
  const out = imagestats.recolorSvg(`<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 16 16'><path d='M0 0h16v16H0z'/></svg>`, theme);
  assert.match(out, new RegExp(`^<svg fill="${INK.replace(/[()]/g, '\\$&')}" `));
});

test('recolorSvg: paint set through style attributes and <style> blocks is converted too', () => {
  const out = imagestats.recolorSvg(`<svg xmlns="http://www.w3.org/2000/svg" fill="none"><style>.a{fill:#111;stroke:rgb(0, 0, 0)}</style><path class="a" style="fill: black" d="M0 0"/></svg>`, theme);
  assert.ok(!/#111|black|rgb\(0, 0, 0\)/.test(out), out);
  assert.ok(out.includes('fill="none"'), 'none stays none');
});

test('recolorSvg: leaves none, currentColor, gradients and already-light paint alone', () => {
  const src = `<svg xmlns="http://www.w3.org/2000/svg" fill="none"><path fill="currentColor" stroke="url(#g)" d="M0 0"/><path fill="#fff" d="M1 1"/></svg>`;
  assert.equal(imagestats.recolorSvg(src, theme), null, 'nothing to change is reported as null');
});

test('recolorSvg: does not mistake other attributes for paint', () => {
  const out = imagestats.recolorSvg(`<svg xmlns="http://www.w3.org/2000/svg" fill="#000" data-fill="#000" viewBox="0 0 1 1"><path fill-rule="evenodd" d="M0 0"/></svg>`, theme);
  assert.ok(out.includes('data-fill="#000"') && out.includes('fill-rule="evenodd"'), out);
});

test('recolorSvg: an svg that uses a mask or clip path is not rewritten (their black and white are not paint)', () => {
  assert.equal(imagestats.recolorSvg(`<svg xmlns="http://www.w3.org/2000/svg"><mask id="m"><rect fill="#fff"/><circle fill="#000"/></mask><rect fill="#000" mask="url(#m)"/></svg>`, theme), null);
  assert.equal(imagestats.recolorSvg(`<svg xmlns="http://www.w3.org/2000/svg"><clipPath id="c"><rect fill="#000"/></clipPath><rect fill="#000" clip-path="url(#c)"/></svg>`, theme), null);
});

// ---- bright, but not white ------------------------------------------------------------------------

test('a cut-out portrait on a pale illustrated background (white and pastel shapes) is glare', () => {
  // as on webmd.com: 40% white, 25% pale lavender, a subject in the middle, a little of it at the edge
  const r = judge(48, 48, (x, y) => {
    if (box(x, y, 14, 10, 36, 48)) return [150 + noise(x, y), 110 + noise(y, x), 100];
    return (x + y) % 5 < 2 ? [214, 218, 250] : [255, 255, 255];
  });
  assert.equal(r.kind, 'glare');
  assert.ok(r.amount >= 0.3 && r.amount < 0.7, `dimmed less than a pure white picture: ${r.amount}`);
});

test('a pale picture with no white in it at all (a pastel poster) is glare too, mildly', () => {
  const r = judge(48, 48, (x, y) => (box(x, y, 18, 18, 30, 30) ? [90, 60, 140] : [226, 222, 246]));
  assert.equal(r.kind, 'glare');
  assert.ok(r.amount <= 0.6, `amount ${r.amount}`);
});

test('a photo that is merely on the bright side is left alone', () => {
  // half pale sky-ish haze, half mid tones: no glare
  const r = judge(48, 48, (x, y) => (y < 20 ? [205 + (noise(x, y) >> 2), 215, 235] : [120 + noise(x, y), 130 + noise(y, x), 90]));
  assert.equal(r.kind, 'none');
});
