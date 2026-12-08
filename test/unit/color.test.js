import test from 'node:test';
import assert from 'node:assert/strict';
import '../../src/shared/color.js';

const { color } = globalThis.Dimsum;
const theme = color.makeTheme();

const hex = (h) => [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16), 1];
const tx = (kind, h) => color.transform(kind, hex(h), theme);

// WCAG relative luminance, written out here so expectations don't lean on the code under test.
const lin = (v) => { const c = v / 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
const lum = ([r, g, b]) => 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
const contrast = (a, b) => { const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x); return (hi + 0.05) / (lo + 0.05); };

test('converts sRGB primaries to their published OKLCH values', () => {
  const cases = [
    [[255, 0, 0], [0.628, 0.2577, 29.23]],
    [[0, 255, 0], [0.8664, 0.2948, 142.5]],
    [[0, 0, 255], [0.452, 0.3132, 264.05]],
  ];
  for (const [rgb, want] of cases) {
    const [L, C, H] = color.toOklch(...rgb);
    assert.ok(Math.abs(L - want[0]) < 0.002, `L of ${rgb}: ${L}`);
    assert.ok(Math.abs(C - want[1]) < 0.002, `C of ${rgb}: ${C}`);
    assert.ok(Math.abs(H - want[2]) < 0.5, `H of ${rgb}: ${H}`);
  }
});

test('OKLCH round trip returns the same 8-bit color', () => {
  for (let r = 0; r <= 255; r += 51) for (let g = 0; g <= 255; g += 51) for (let b = 0; b <= 255; b += 51) {
    const back = color.fromOklch(...color.toOklch(r, g, b)).map(Math.round);
    assert.deepEqual(back, [r, g, b]);
  }
});

test('parses the literal color syntaxes a stylesheet serializes to', () => {
  assert.deepEqual(color.parse('rgb(255, 128, 0)'), [255, 128, 0, 1]);
  assert.deepEqual(color.parse('rgba(10, 20, 30, 0.5)'), [10, 20, 30, 0.5]);
  assert.deepEqual(color.parse('rgb(10 20 30 / 25%)'), [10, 20, 30, 0.25]);
  assert.deepEqual(color.parse('#fff'), [255, 255, 255, 1]);
  assert.deepEqual(color.parse('#1a73e880'), [26, 115, 232, 128 / 255]);
  assert.deepEqual(color.parse('rebeccapurple'), [102, 51, 153, 1]);
  assert.deepEqual(color.parse('RED'), [255, 0, 0, 1]);
  assert.deepEqual(color.parse('hsl(120, 100%, 50%)'), [0, 255, 0, 1]);
  assert.deepEqual(color.parse('hsl(0 0% 50% / 0.5)').map((v) => Math.round(v * 100) / 100), [127.5, 127.5, 127.5, 0.5]);
});

test('parses oklch() and oklab() literals (what modern design tokens are written in)', () => {
  const near = (got, want) => got && got.length === 4 && got.every((v, i) => Math.abs(v - want[i]) <= (i === 3 ? 0.005 : 1));
  assert.ok(near(color.parse('oklch(1 0 0)'), [255, 255, 255, 1]), String(color.parse('oklch(1 0 0)')));
  assert.ok(near(color.parse('oklch(62.8% 0.2577 29.23)'), [255, 0, 0, 1]), String(color.parse('oklch(62.8% 0.2577 29.23)')));
  assert.ok(near(color.parse('oklch(0.452 0.3132 264.05deg / 50%)'), [0, 0, 255, 0.5]), String(color.parse('oklch(0.452 0.3132 264.05deg / 50%)')));
  assert.ok(near(color.parse('oklab(0.628 0.2249 0.1258 / 0.25)'), [255, 0, 0, 0.25]), String(color.parse('oklab(0.628 0.2249 0.1258 / 0.25)')));
  for (const v of ['oklch(0.7 0.1 none)', 'oklch(from red l c h)', 'oklch(var(--l) 0.1 20)', 'oklch(0.7 0.1)']) assert.equal(color.parse(v), null, v);
});

test('refuses values it cannot resolve without the page', () => {
  for (const v of ['var(--x)', 'rgb(var(--r), 0, 0)', 'currentcolor', 'transparent', 'color-mix(in srgb, red, blue)', 'notacolor', '12px', '', 'rgb(calc(1 + 2) 0 0)']) {
    assert.equal(color.parse(v), null, v);
  }
});

test('a white background becomes the dark surface color', () => {
  assert.equal(color.format(tx('bg', '#ffffff')), 'rgb(23, 23, 23)');
});

test('black text becomes soft white', () => {
  assert.equal(color.format(tx('fg', '#000000')), 'rgb(232, 232, 232)');
});

test('a white border becomes a visible step above the surface', () => {
  assert.equal(color.format(tx('border', '#ffffff')), 'rgb(42, 42, 42)');
});

test('backgrounds that are already dark are left exactly as they are', () => {
  for (const h of ['#000000', '#0d1117', '#161b22', '#1e1e1e', '#202124', '#2b2d31', '#1a1a2e', '#3c1053']) {
    assert.deepEqual(tx('bg', h), hex(h), h);
  }
});

test('text that is already light is left exactly as it is', () => {
  for (const h of ['#ffffff', '#e6edf3', '#c9d1d9', '#ffd700', '#8ab4f8', '#f28b82']) {
    assert.deepEqual(tx('fg', h), hex(h), h);
  }
});

test('lighter light-gray backgrounds come out darker, so white stays the base surface', () => {
  const out = ['#ffffff', '#f6f8fa', '#eeeeee', '#dddddd', '#cccccc'].map((h) => lum(tx('bg', h)));
  for (let i = 1; i < out.length; i++) assert.ok(out[i] > out[i - 1], `step ${i}: ${out}`);
});

test('alpha is carried through unchanged', () => {
  assert.equal(color.format(color.transform('bg', [255, 255, 255, 0.5], theme)), 'rgba(23, 23, 23, 0.5)');
  assert.equal(color.format(color.transform('fg', [0, 0, 0, 0.87], theme)), 'rgba(232, 232, 232, 0.87)');
});

test('brand colors keep their hue', () => {
  for (const h of ['#1a73e8', '#d93025', '#2da44e', '#ff9900', '#ffd814', '#8250df', '#1d9bf0']) {
    const before = color.toOklch(...hex(h));
    for (const kind of ['bg', 'fg', 'border']) {
      const after = color.toOklch(...tx(kind, h));
      const dh = Math.abs(((after[2] - before[2] + 540) % 360) - 180);
      assert.ok(dh < 6, `${kind} ${h}: hue moved ${dh.toFixed(1)}°`);
      assert.ok(after[1] > 0.05, `${kind} ${h}: went gray (C=${after[1].toFixed(3)})`);
    }
  }
});

test('a vivid mid-tone button stays vivid instead of collapsing to the surface', () => {
  const [L, C] = color.toOklch(...tx('bg', '#1a73e8'));
  assert.ok(L > 0.4 && L < 0.52, `L=${L}`);
  assert.ok(C > 0.14, `C=${C}`);
});

test('dark link colors are lifted enough to read on the dark surface', () => {
  const surface = tx('bg', '#ffffff');
  for (const h of ['#0000ee', '#0645ad', '#551a8b', '#0969da', '#b00020', '#1a7f37']) {
    assert.ok(contrast(tx('fg', h), surface) >= 4.5, `${h}: ${contrast(tx('fg', h), surface).toFixed(2)}`);
  }
});

test('gray text that met AA on a gray background still meets AA after both are converted', () => {
  let worst = { after: Infinity };
  for (let b = 0; b <= 255; b += 5) for (let f = 0; f <= 255; f += 5) {
    const bg = [b, b, b, 1], fg = [f, f, f, 1];
    const before = contrast(fg, bg);
    if (before < 4.5) continue;
    const after = contrast(color.transform('fg', fg, theme), color.transform('bg', bg, theme));
    if (after < worst.after) worst = { after, before, b, f };
  }
  assert.ok(worst.after >= 4.5, `worst: gray ${worst.f} on gray ${worst.b}: ${worst.before.toFixed(2)} → ${worst.after.toFixed(2)}`);
});

test('any readable text/background pair, however colorful, keeps at least 3:1', () => {
  const steps = [0, 51, 102, 153, 204, 255];
  let worst = { after: Infinity };
  for (const br of steps) for (const bg of steps) for (const bb of steps) {
    for (const fr of steps) for (const fg of steps) for (const fb of steps) {
      const b = [br, bg, bb, 1], f = [fr, fg, fb, 1];
      const before = contrast(f, b);
      if (before < 4.5) continue;
      const after = contrast(color.transform('fg', f, theme), color.transform('bg', b, theme));
      if (after < worst.after) worst = { after, before, b, f };
    }
  }
  assert.ok(worst.after >= 3, `worst: text ${worst.f} on ${worst.b}: ${worst.before.toFixed(2)} → ${worst.after.toFixed(2)}`);
});

test('converting an already-converted color changes nothing visible', () => {
  for (const kind of ['bg', 'fg', 'border']) {
    for (let r = 0; r <= 255; r += 51) for (let g = 0; g <= 255; g += 51) for (let b = 0; b <= 255; b += 51) {
      const once = color.transform(kind, [r, g, b, 1], theme).map(Math.round);
      const twice = color.transform(kind, once, theme).map(Math.round);
      for (let i = 0; i < 3; i++) assert.ok(Math.abs(once[i] - twice[i]) <= 3, `${kind} ${[r, g, b]}: ${once} → ${twice}`);
    }
  }
});

test('every output is a real displayable color', () => {
  for (const kind of ['bg', 'fg', 'border']) {
    for (let r = 0; r <= 255; r += 17) for (let g = 0; g <= 255; g += 17) for (let b = 0; b <= 255; b += 17) {
      const out = color.transform(kind, [r, g, b, 1], theme);
      for (let i = 0; i < 3; i++) assert.ok(out[i] >= 0 && out[i] <= 255, `${kind} ${[r, g, b]} → ${out}`);
    }
  }
});

test('the surface setting moves where white lands', () => {
  const darker = color.transform('bg', [255, 255, 255, 1], color.makeTheme({ surface: 0.15 }));
  const lighter = color.transform('bg', [255, 255, 255, 1], color.makeTheme({ surface: 0.26 }));
  assert.ok(lum(darker) < lum(tx('bg', '#ffffff')));
  assert.ok(lum(lighter) > lum(tx('bg', '#ffffff')));
});

test('the text setting moves where black lands', () => {
  const dimmer = color.transform('fg', [0, 0, 0, 1], color.makeTheme({ text: 0.85 }));
  assert.ok(lum(dimmer) < lum(tx('fg', '#000000')));
});

test('formats opaque and translucent colors the way CSS serializes them', () => {
  assert.equal(color.format([1.4, 2.6, 3, 1]), 'rgb(1, 3, 3)');
  assert.equal(color.format([1, 2, 3, 0.25]), 'rgba(1, 2, 3, 0.25)');
});

// Atlassian's border token is black at 14%, its hover tint navy at 6%: light gray over white.
test('a dark color you can see through is lifted instead of left to vanish', () => {
  const edge = color.transform('border', [11, 18, 14, 0.14], theme);
  assert.equal(edge[3], 0.14);
  assert.ok(lum(edge) > 0.5, `edge ${edge}`);
  const tint = color.transform('bg', [5, 21, 36, 0.06], theme);
  assert.equal(tint[3], 0.06);
  assert.ok(lum(tint) > 0.5, `tint ${tint}`);
});

test('a scrim, a solid dark edge and anything in a shadow stay dark', () => {
  assert.deepEqual(color.transform('bg', [0, 0, 0, 0.5], theme), [0, 0, 0, 0.5]);
  assert.deepEqual(tx('border', '#000000'), hex('#000000'));
  assert.deepEqual(color.transform('bg', [0, 0, 0, 0], theme), [0, 0, 0, 0]);
  for (const kind of ['shadow', 'glow']) assert.deepEqual(color.transform(kind, [0, 0, 0, 0.1], theme), [0, 0, 0, 0.1]);
  assert.equal(color.format(tx('shadow', '#ffffff')), 'rgb(42, 42, 42)');
  assert.equal(color.format(tx('glow', '#ffffff')), 'rgb(23, 23, 23)');
});
