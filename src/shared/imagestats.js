// Looks at a small RGBA thumbnail of an image and decides what, if anything, a dark page
// should do about it. Pure math: runs in pages (for images they may read) and in the
// background worker (for images on other origins).
//
//   glare - mostly near-white: a product shot on a studio background, a scanned page, a
//           light-UI screenshot. Gets dimmed, more so the more white it has.
//   glyph - dark, colorless shapes on transparency: a black logo, an icon, a formula.
//           Invisible on a dark page, so it gets flipped to light.
//   none  - photos, colorful art, anything already fine. Never touched.
(() => {
  const D = (globalThis.Dimsum ||= {});
  const { color } = D;

  const SIDE = 48; // thumbnails are at most SIDE px on their longer side

  function measure(data, w, h) {
    const total = w * h;
    let opaque = 0, transparent = 0, light = 0, dark = 0, sumL = 0, sumC = 0;
    let edge = 0, edgeLight = 0;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const i = (y * w + x) * 4;
        const a = data[i + 3];
        const onEdge = x === 0 || y === 0 || x === w - 1 || y === h - 1;
        if (onEdge) edge++;
        if (a < 30) {
          transparent++;
          continue;
        }
        if (a < 128) continue; // soft anti-aliased fringe: neither here nor there
        const [L, C] = color.toOklch(data[i], data[i + 1], data[i + 2]);
        opaque++;
        sumL += L;
        sumC += C;
        const isLight = L > 0.92 && C < 0.03;
        if (isLight) {
          light++;
          if (onEdge) edgeLight++;
        } else if (L < 0.4) dark++;
      }
    }
    return {
      total,
      opaque,
      transparentFrac: total ? transparent / total : 1,
      lightFrac: total ? light / total : 0,
      darkFrac: opaque ? dark / opaque : 0,
      meanL: opaque ? sumL / opaque : 0,
      meanC: opaque ? sumC / opaque : 0,
      edgeLight: edge ? edgeLight / edge : 0,
    };
  }

  function classify(s) {
    const none = { kind: 'none', amount: 0 };
    if (!s || s.opaque < 8) return none;
    if (s.transparentFrac >= 0.15) {
      return s.darkFrac >= 0.6 && s.meanL < 0.4 && s.meanC <= 0.08 ? { kind: 'glyph', amount: 1 } : none;
    }
    // White all around the frame with a real share of the picture, or simply mostly white.
    if ((s.edgeLight >= 0.6 && s.lightFrac >= 0.22) || s.lightFrac >= 0.5) return { kind: 'glare', amount: +s.lightFrac.toFixed(2) };
    return none;
  }

  // Thumbnail dimensions for a w*h image.
  function fit(w, h) {
    const k = Math.min(1, SIDE / Math.max(w, h, 1));
    return [Math.max(1, Math.round(w * k)), Math.max(1, Math.round(h * k))];
  }

  D.imagestats = { measure, classify, fit, SIDE };
})();
