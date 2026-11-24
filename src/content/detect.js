// Is this page already dark on its own? Looks at what is actually painted: a grid of points
// across the viewport, the background seen at each, and the text color on top - and, when the
// window looks dark, at the rest of the page above and below it, because a page is more than
// the screenful being shown.
// Must be called with our own stylesheets switched off (see scopes.withoutUs).
(() => {
  const D = (globalThis.Dimsum ||= {});
  const { color } = D;

  const MEDIA = new Set(['img', 'video', 'canvas', 'picture', 'iframe', 'embed', 'object', 'svg', 'image']);
  const DARK_BELOW = 0.42; // OKLCH lightness
  const LIGHT_ABOVE = 0.62;
  const DARK_SHARE = 0.7; // this much of what is looked at must be dark
  const STICKY_SHARE = 0.9; // ...and this much before a page we are darkening is let go
  let pen = null;
  let last = null; // what the latest look found, for debugging

  // Computed colors come back as rgb()/rgba() for old syntaxes and as oklch()/color()/lab()
  // for new ones; a 1x1 canvas resolves whatever the browser can paint.
  function parseComputed(text) {
    if (!text) return null;
    const direct = color.parse(text);
    if (direct) return direct;
    try {
      pen ||= new OffscreenCanvas(1, 1).getContext('2d', { willReadFrequently: true });
      pen.clearRect(0, 0, 1, 1);
      pen.fillStyle = '#000';
      pen.fillStyle = text;
      pen.fillRect(0, 0, 1, 1);
      const d = pen.getImageData(0, 0, 1, 1).data;
      return [d[0], d[1], d[2], d[3] / 255];
    } catch {
      return null;
    }
  }
  const lightness = (rgba) => color.toOklch(rgba[0], rgba[1], rgba[2])[0];

  // What an unpainted viewport shows: the browser's canvas color for the page's color scheme.
  function canvasLightness() {
    const scheme = (document.documentElement && getComputedStyle(document.documentElement).colorScheme) || 'normal';
    const dark = /\bdark\b/.test(scheme);
    const light = /\blight\b/.test(scheme);
    const prefersDark = matchMedia('(prefers-color-scheme: dark)').matches;
    return dark && (!light || prefersDark) ? 0.18 : 1;
  }

  // The element above `n`, shadow boundaries included.
  const above = (n) => n.parentElement || (n.parentNode && n.parentNode.host) || null;

  // Everything painted at a point of the window, topmost first. The document only answers
  // down to shadow hosts; what is drawn inside them is asked of each shadow root in turn
  // (whole apps live in there: a dark page background says little about those).
  function stackAt(x, y) {
    const out = [];
    const add = (root, depth) => {
      let els;
      try {
        els = root.elementsFromPoint(x, y);
      } catch {
        return;
      }
      for (const el of els) {
        if (out.length > 80) return;
        if (el.getRootNode() !== root) continue; // (a shadow root also answers with what lies outside it)
        const inner = depth < 5 ? D.scopes.rootOf(el) : null;
        if (inner) add(inner, depth + 1);
        out.push(el);
      }
    };
    add(document, 0);
    return out;
  }

  // How see-through an element is as a whole: its own opacity times its ancestors'.
  function opacityOf(el, memo) {
    let o = 1;
    for (let n = el; n && n.nodeType === 1 && o > 0.05; n = above(n)) {
      let own = memo.get(n);
      if (own === undefined) {
        own = parseFloat(getComputedStyle(n).opacity);
        if (!(own >= 0)) own = 1;
        memo.set(n, own);
      }
      o *= own;
    }
    return o;
  }

  // The color actually seen at a point, given the stack of elements there (top first):
  // layers are laid over one another the way the browser does it, so a see-through dark
  // backdrop over a white page comes out as the gray it looks like, not as "black".
  // Returns its lightness; null when something we cannot judge (a photo, a video) is in the
  // way; undefined when nothing at all is painted there. `note.el` is set to the topmost
  // element that paints there.
  function backgroundUnder(els, behind, memo, note) {
    const seen = [0, 0, 0];
    let through = 1; // how much of what lies underneath still shows
    const finish = () => lightness([seen[0] + through * behind[0], seen[1] + through * behind[1], seen[2] + through * behind[2]]);
    for (const el of els) {
      if (MEDIA.has(el.localName)) return through > 0.5 ? null : finish();
      const cs = getComputedStyle(el);
      let c = parseComputed(cs.backgroundColor);
      let a = c ? c[3] : 0;
      if (a <= 0.02) {
        const image = cs.backgroundImage;
        if (!image || image === 'none') continue;
        const stops = [...image.matchAll(/rgba?\([^)]*\)/g)].map((m) => color.parse(m[0])).filter((x) => x && x[3] >= 0.5);
        if (!stops.length) {
          if (image.includes('url(')) return through > 0.5 ? null : finish();
          continue;
        }
        c = [0, 1, 2].map((i) => stops.reduce((sum, x) => sum + x[i], 0) / stops.length);
        a = 1;
      }
      a *= opacityOf(el, memo);
      if (a <= 0.02) continue;
      if (note && through === 1) note.el = el; // the topmost thing painted here
      for (let i = 0; i < 3; i++) seen[i] += through * a * c[i];
      through *= 1 - a;
      if (through < 0.06) return finish();
    }
    return through === 1 ? undefined : finish();
  }

  // ---- the rest of the page -------------------------------------------------------------------
  // elementsFromPoint only answers for what is on screen. For the parts of the document above
  // and below the window, its big boxes are collected (in document order, which is close to
  // paint order) and each sample point is answered from the boxes that contain it.
  const BOX_W = 160;
  const BOX_H = 60;
  const MAX_VISITS = 6000;
  const MAX_BOXES = 1500;
  const MAX_ROWS = 40;

  function bigBoxes() {
    const boxes = [];
    let visits = 0;
    const walk = (parent) => {
      for (let el = parent.firstElementChild; el; el = el.nextElementSibling) {
        if (++visits > MAX_VISITS || boxes.length >= MAX_BOXES) return;
        const r = el.getBoundingClientRect();
        const big = r.width >= BOX_W && r.height >= BOX_H;
        if (big) {
          boxes.push({ el, r, clip: undefined, shown: undefined });
          if (el.firstElementChild && !MEDIA.has(el.localName)) walk(el);
        } else if ((!r.width || !r.height) && el.firstElementChild && getComputedStyle(el).display !== 'none') {
          walk(el); // no box of its own, but its children may be laid out elsewhere
        }
        // what a web component draws lives in its shadow root, whatever size the host itself is
        const inner = (big || el.localName.includes('-')) && !MEDIA.has(el.localName) ? D.scopes.rootOf(el) : null;
        if (inner && inner.firstElementChild) walk(inner);
      }
    };
    walk(document.body);
    return boxes;
  }

  // The region outside which what is inside `el` gets cut off (by el or anything above it),
  // as [left, top, right, bottom]; null when nothing clips.
  function clipOf(el, memo) {
    if (!el || el === document.body || el === document.documentElement) return null;
    let clip = memo.get(el);
    if (clip !== undefined) return clip;
    clip = clipOf(above(el), memo);
    const cs = getComputedStyle(el);
    const x = cs.overflowX !== 'visible';
    const y = cs.overflowY !== 'visible';
    if (x || y) {
      const r = el.getBoundingClientRect();
      const own = [x ? r.left : -Infinity, y ? r.top : -Infinity, x ? r.right : Infinity, y ? r.bottom : Infinity];
      clip = clip ? [Math.max(clip[0], own[0]), Math.max(clip[1], own[1]), Math.min(clip[2], own[2]), Math.min(clip[3], own[3])] : own;
    }
    memo.set(el, clip);
    return clip;
  }

  // Samples the document outside the window. Returns { dark, light, known, screens } - how the
  // points came out and how much page (in window heights) they stand for - or null when there
  // is no page outside the window to speak of.
  function sampleRest(behind, fallback, memo, proof) {
    // Whichever of <html> and <body> holds the overflowing content is the page's scroller
    // (usually <html>; <body> on pages that scroll the body, and while a popup has scrolling
    // locked - the page under the popup still counts).
    const html = document.documentElement;
    const body = document.body;
    const root = body.scrollHeight - body.clientHeight > html.scrollHeight - html.clientHeight ? body : html;
    const w = innerWidth;
    const h = innerHeight;
    const top = -root.scrollTop; // where the document starts and ends, in window coordinates
    const bottom = top + root.scrollHeight;
    const spans = [];
    if (top < -h * 0.2) spans.push([top, 0]);
    if (bottom > h * 1.2) spans.push([h, bottom]);
    const total = spans.reduce((sum, [a, b]) => sum + (b - a), 0);
    if (!total) return null;
    const step = Math.max(h / 4, total / MAX_ROWS);
    const boxes = bigBoxes();
    const clips = new Map();
    const out = { dark: 0, light: 0, known: 0, screens: total / h };
    for (const [a, b] of spans) {
      for (let y = a + step / 2; y < b; y += step) {
        for (const fx of [0.12, 0.37, 0.63, 0.88]) {
          const x = w * fx;
          const stack = [];
          for (let i = boxes.length - 1; i >= 0; i--) {
            const box = boxes[i];
            const r = box.r;
            if (x < r.left || x >= r.right || y < r.top || y >= r.bottom) continue;
            if (box.shown === undefined) {
              box.shown = box.el.checkVisibility({ visibilityProperty: true, opacityProperty: true });
              box.clip = box.shown ? clipOf(above(box.el), clips) : null;
            }
            if (!box.shown) continue;
            const c = box.clip;
            if (c && (x < c[0] || y < c[1] || x >= c[2] || y >= c[3])) continue;
            stack.push(box.el);
          }
          const note = { el: null };
          let L = backgroundUnder(stack, behind, memo, note);
          if (L === null) continue;
          if (L === undefined) L = fallback;
          out.known++;
          if (L < DARK_BELOW) out.dark++;
          else {
            if (L > LIGHT_ABOVE) out.light++;
            if (note.el) proof.add(note.el);
          }
        }
      }
    }
    return out;
  }

  // Only elements that actually show text tell us anything about the text color.
  function hasOwnText(el) {
    if (MEDIA.has(el.localName)) return false;
    for (let n = el.firstChild; n; n = n.nextSibling) {
      if (n.nodeType === 3 && n.nodeValue.trim()) return true;
    }
    return false;
  }

  // `always`: look at the rest of the page even when the window alone settles it (debugging).
  // `sticky`: the page is being darkened right now. Then it takes a thoroughly dark page to say
  // "dark": one with light parts worth mentioning would only flip back the moment the reader
  // scrolls to them.
  function sample(always, sticky) {
    const began = performance.now();
    const proof = new Set(); // what looks light, and so is our reason to be here
    const body = document.body;
    const canvas = canvasLightness();
    let dark = 0;
    let light = 0;
    let known = 0;
    const text = [];
    // the body's background fills the whole viewport even where the body box does not reach
    let behind = canvas < 0.5 ? [18, 18, 18] : [255, 255, 255]; // the browser's canvas color
    let fallback = canvas;
    let painted = 0; // how much of what we look at the page actually paints itself
    const memo = new Map();
    for (const el of [body, document.documentElement]) {
      if (!el) continue;
      const bg = parseComputed(getComputedStyle(el).backgroundColor);
      if (bg && bg[3] >= 0.5) {
        behind = bg.slice(0, 3);
        fallback = lightness(bg);
        painted++;
        break;
      }
    }
    const w = innerWidth;
    const h = innerHeight;
    if (body && w >= 40 && h >= 40) {
      for (const fx of [0.12, 0.37, 0.63, 0.88]) {
        for (const fy of [0.1, 0.35, 0.6, 0.85]) {
          const els = stackAt(w * fx, h * fy);
          const note = { el: null };
          let L = backgroundUnder(els, behind, memo, note);
          if (L === null) {
            painted++;
            continue;
          }
          if (L === undefined) L = fallback;
          else painted++;
          known++;
          if (L < DARK_BELOW) dark++;
          else {
            if (L > LIGHT_ABOVE) light++;
            if (note.el) proof.add(note.el);
          }
          const top = els[0];
          if (top && hasOwnText(top)) {
            const c = parseComputed(getComputedStyle(top).color);
            if (c && c[3] >= 0.4) text.push(lightness(c));
          }
        }
      }
    }
    // A frame that paints no background at all shows whatever its host page has behind it:
    // only the host knows whether that is dark.
    if (!painted && window !== window.top) return 'bare';
    const viewShare = known ? dark / known : fallback < DARK_BELOW ? 1 : 0;
    let verdict = viewShare >= DARK_SHARE ? 'dark' : 'light';
    // A dark backdrop with dark text on it is not a dark theme, it is an unreadable page.
    if (verdict === 'dark' && text.length) {
      text.sort((a, b) => a - b);
      if (text[text.length >> 1] < 0.55) verdict = 'light';
    }
    // A dark window on a page that is light elsewhere (a dark banner on top of a white site, the
    // dark footer of one) is not a dark page: the whole document has to be mostly dark, each
    // part counting for as much page as it covers.
    let rest = null;
    if ((verdict === 'dark' || always === true) && window === window.top) {
      rest = sampleRest(behind, fallback, memo, proof);
      const need = sticky === true ? STICKY_SHARE : DARK_SHARE;
      if (verdict === 'dark' && rest && rest.known && (viewShare + (rest.dark / rest.known) * rest.screens) / (1 + rest.screens) < need) verdict = 'light';
    }
    // a spread of at most 32 of them, kept weakly: they are only ever asked "still there?"
    const all = [...proof];
    const stride = Math.ceil(all.length / 32) || 1;
    const evidence = all.filter((_, i) => i % stride === 0).map((el) => new WeakRef(el));
    last = { verdict, view: { dark, light, known }, rest, evidence, ms: Math.round((performance.now() - began) * 10) / 10 };
    return verdict;
  }

  // Lightness of whatever is painted behind `el`: the nearest ancestor with a real background,
  // else the page canvas. null when an image sits behind it and we cannot tell.
  function backdropOf(el, pageForcedDark) {
    for (let node = el.parentNode; node; node = node.parentNode || node.host) {
      if (node.nodeType !== 1) continue;
      const cs = getComputedStyle(node);
      const bg = parseComputed(cs.backgroundColor);
      if (bg && bg[3] >= 0.5) return lightness(bg);
      const image = cs.backgroundImage;
      if (image && image !== 'none') {
        const stops = [...image.matchAll(/rgba?\([^)]*\)/g)].map((m) => color.parse(m[0])).filter((c) => c && c[3] >= 0.5);
        if (stops.length) return stops.reduce((sum, c) => sum + lightness(c), 0) / stops.length;
        return null;
      }
    }
    return pageForcedDark ? 0.18 : canvasLightness();
  }

  D.detect = { sample, parseComputed, lightness, backdropOf, last: () => last };
})();
