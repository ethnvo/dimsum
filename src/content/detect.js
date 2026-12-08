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
      // (a picture nobody can see - a slide waiting its turn at opacity 0 - hides nothing)
      if (MEDIA.has(el.localName)) {
        if (opacityOf(el, memo) <= 0.05) continue;
        return through > 0.5 ? null : finish();
      }
      const cs = getComputedStyle(el);
      const c = paintOf(cs);
      if (!c) {
        if (cs.backgroundImage.includes('url(') && opacityOf(el, memo) > 0.05) return through > 0.5 ? null : finish();
        continue;
      }
      const a = c[3] * opacityOf(el, memo);
      if (a <= 0.02) continue;
      if (note && through === 1) note.el = el; // the topmost thing painted here
      for (let i = 0; i < 3; i++) seen[i] += through * a * c[i];
      through *= 1 - a;
      if (through < 0.06) return finish();
    }
    return through === 1 ? undefined : finish();
  }

  // What a style paints behind its box, as one flat color: [r, g, b, a]. A gradient counts as
  // the average of its stops (see-through ones for as little as they cover), laid over the
  // background color it is painted on top of - a gray panel under a dark gradient is dark.
  // null when it paints nothing, or a picture nobody can judge from here.
  function paintOf(cs) {
    const base = parseComputed(cs.backgroundColor);
    const c = base && base[3] > 0.02 ? base : null;
    const image = cs.backgroundImage;
    if (!image || image === 'none' || !image.includes('gradient(')) return c;
    let a = 0;
    let n = 0;
    const sum = [0, 0, 0];
    for (const m of image.matchAll(/rgba?\([^)]*\)/g)) {
      const stop = color.parse(m[0]);
      if (!stop) continue;
      n++;
      a += stop[3];
      for (let i = 0; i < 3; i++) sum[i] += stop[i] * stop[3];
    }
    if (!n || a / n <= 0.02) return c;
    const veil = [sum[0] / a, sum[1] / a, sum[2] / a, a / n];
    if (c) {
      const alpha = veil[3] + c[3] * (1 - veil[3]);
      return [...[0, 1, 2].map((i) => (veil[i] * veil[3] + c[i] * c[3] * (1 - veil[3])) / alpha), alpha];
    }
    // over a picture, a thin veil says little about what is seen; a thick one says most of it
    return image.includes('url(') && veil[3] < 0.5 ? null : veil;
  }
  const over = (top, under) => [0, 1, 2].map((i) => top[3] * top[i] + (1 - top[3]) * under[i]);

  // Which side a surface of lightness `L` is on: -1 dark, 1 light, 0 neither.
  // A band of color that is neither dark nor light (a teal, a strong blue) is judged by what
  // is written on it: white words on teal are a dark surface as far as a dark theme goes -
  // the site has made it one - and dark words on it a light one. `el`: what is on top there.
  const INK_LIGHT = 0.75;
  const INK_DARK = 0.45;
  function sideOf(L, el) {
    if (L < DARK_BELOW) return -1;
    if (L > LIGHT_ABOVE) return 1;
    const ink = el ? parseComputed(getComputedStyle(el).color) : null;
    if (!ink || ink[3] < 0.4) return 0;
    const l = lightness(ink);
    return l >= INK_LIGHT ? -1 : l <= INK_DARK ? 1 : 0;
  }

  // ---- a backdrop pinned to the window ----------------------------------------------------------
  // Some pages paint nothing on <html> or <body> and get their color from one sheet fixed to
  // the window, behind the content that scrolls over it. Wherever the page paints nothing
  // else, that sheet is what shows - on the screens above and below this one too.
  //
  // What tells such a sheet from a popup's backdrop, which is also fixed and also fills the
  // window: it lies behind the page, not in front of it. Either it says so (a negative
  // z-index), or it takes no place in the stack of its own and the page's content is drawn
  // over it.
  const covers = (left, top, right, bottom, w, h) => left <= w * 0.05 && top <= h * 0.05 && right >= w * 0.95 && bottom >= h * 0.95;
  const layerOf = (cs) => (cs.zIndex === 'auto' ? 0 : parseInt(cs.zIndex, 10) || 0);

  // The paint of a pinned sheet that an element is, or null. (Asked once per element and look.)
  function pinOf(el, w, h, memo) {
    let pin = memo.get(el);
    if (pin !== undefined) return pin;
    pin = null;
    if (el.offsetParent === null && el !== document.body && el !== document.documentElement) {
      const cs = getComputedStyle(el);
      const r = cs.position === 'fixed' && layerOf(cs) <= 0 ? el.getBoundingClientRect() : null;
      if (r && covers(r.left, r.top, r.right, r.bottom, w, h)) {
        const paint = paintOf(cs);
        if (paint) {
          paint[3] *= opacityOf(el, new Map());
          if (paint[3] >= 0.5) pin = { paint, behind: layerOf(cs) < 0 };
        }
      }
    }
    memo.set(el, pin);
    return pin;
  }
  // Is this element (or something it sits in) fixed to the window?
  function isPinned(el) {
    for (let n = el; n && n !== document.body; n = above(n)) {
      if (n.offsetParent === null && getComputedStyle(n).position === 'fixed') return true;
    }
    return false;
  }
  // `stacks`: what is painted at each point looked at (topmost first).
  function pinnedSheet(stacks, w, h) {
    const memo = new Map();
    const tally = new Map(); // sheet -> { pin, seen, under }
    for (const els of stacks) {
      for (let i = els.length - 1; i >= 0; i--) {
        const pin = pinOf(els[i], w, h, memo);
        if (!pin) continue;
        const el = els[i];
        let t = tally.get(el);
        if (!t) tally.set(el, (t = { pin, seen: 0, under: 0 }));
        t.seen++;
        // page content drawn over it here?
        const top = els[0];
        if (top !== el && !el.contains(top) && !isPinned(top)) t.under++;
        break; // (the lowest one at this point; anything pinned above it is something else)
      }
    }
    for (const t of tally.values()) {
      if (t.seen * 4 < stacks.length * 3) continue;
      if (t.pin.behind || t.under * 4 >= t.seen) return t.pin.paint;
    }
    return null;
  }
  // The same sheet drawn as a pseudo-element of <body> or <html>, which no hit test finds.
  function pinnedPseudo(w, h) {
    for (const el of [document.body, document.documentElement]) {
      for (const which of ['::before', '::after']) {
        const cs = getComputedStyle(el, which);
        if (cs.position !== 'fixed' || cs.content === 'none' || cs.content === 'normal' || cs.display === 'none' || cs.visibility !== 'visible') continue;
        const layer = layerOf(cs);
        // (without a z-index of its own, only ::before lies under what the page puts on top)
        if (layer > 0 || (layer === 0 && which !== '::before')) continue;
        const left = parseFloat(cs.left) || 0;
        const top = parseFloat(cs.top) || 0;
        if (!covers(left, top, left + parseFloat(cs.width), top + parseFloat(cs.height), w, h)) continue;
        const paint = paintOf(cs);
        if (!paint) continue;
        paint[3] *= Math.min(1, parseFloat(cs.opacity) >= 0 ? parseFloat(cs.opacity) : 1) * opacityOf(el, new Map());
        if (paint[3] >= 0.5) return paint;
      }
    }
    return null;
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

  // Walking the whole document is the one costly part of a look (some milliseconds on a small
  // page, tens on a heavy one), and while nothing of ours is on a page it gets looked at
  // often: at every pause in scrolling, after every click and key. So the rows are remembered,
  // in document coordinates, and used again wherever the window has been scrolled to since:
  //  - for a few seconds whatever happens (longer while they keep coming out the same),
  //  - and for a good while longer on a page that reports no changes at all.
  const REST_MIN = 3000;
  const REST_MAX = 12000;
  const REST_KEEP = 20000;
  let rows = null; // { key, at, stamp, list: [{ y, dark, light, known, proof }] }
  let stamp = 0; // counts the changes to the page that we are told about
  let patience = REST_MIN;
  let walks = 0; // how many times the document has been walked (for debugging)

  // One row of points per `step`, all the way down the document. `scrolled`: where the window
  // is now. The rows inside the window are not walked: they get what the window itself showed
  // (`view`), which is the better answer anyway.
  function walkRows(step, height, scrolled, w, h, behind, fallback, memo, view) {
    walks++;
    const boxes = bigBoxes();
    const clips = new Map();
    const list = [];
    const inView = Math.max(1, Math.round(h / step));
    for (let y = step / 2; y < height; y += step) {
      const row = { y, dark: 0, light: 0, known: 0, proof: [] };
      list.push(row);
      const wy = y - scrolled; // the same row in window coordinates, where the boxes are
      if (wy >= 0 && wy < h) {
        row.dark = view.dark / inView;
        row.light = view.light / inView;
        row.known = view.known / inView;
        continue;
      }
      for (const fx of [0.12, 0.37, 0.63, 0.88]) {
        const x = w * fx;
        const stack = [];
        for (let i = boxes.length - 1; i >= 0; i--) {
          const box = boxes[i];
          const r = box.r;
          if (x < r.left || x >= r.right || wy < r.top || wy >= r.bottom) continue;
          if (box.shown === undefined) {
            box.shown = box.el.checkVisibility({ visibilityProperty: true, opacityProperty: true });
            box.clip = box.shown ? clipOf(above(box.el), clips) : null;
          }
          if (!box.shown) continue;
          const c = box.clip;
          if (c && (x < c[0] || wy < c[1] || x >= c[2] || wy >= c[3])) continue;
          stack.push(box.el);
        }
        const note = { el: null };
        let L = backgroundUnder(stack, behind, memo, note);
        if (L === null) continue;
        if (L === undefined) L = fallback;
        row.known++;
        const side = sideOf(L, note.el);
        if (side < 0) row.dark++;
        else {
          if (side > 0) row.light++;
          if (note.el) row.proof.push(new WeakRef(note.el));
        }
      }
    }
    return list;
  }
  const darkShare = (list) => {
    let dark = 0;
    let known = 0;
    for (const row of list) {
      dark += row.dark;
      known += row.known;
    }
    return known ? dark / known : 1;
  };

  // Samples the document outside the window. Returns { dark, light, known, screens } - how the
  // points came out and how much page (in window heights) they stand for - or null when there
  // is no page outside the window to speak of. `fresh`: take nothing from memory.
  function sampleRest(behind, fallback, memo, proof, view, fresh) {
    // Whichever of <html> and <body> holds the overflowing content is the page's scroller
    // (usually <html>; <body> on pages that scroll the body, and while a popup has scrolling
    // locked - the page under the popup still counts).
    const html = document.documentElement;
    const body = document.body;
    const root = body.scrollHeight - body.clientHeight > html.scrollHeight - html.clientHeight ? body : html;
    const w = innerWidth;
    const h = innerHeight;
    const scrolled = root.scrollTop;
    const height = root.scrollHeight;
    // the stretches of the document above and below the window
    const spans = [];
    if (scrolled > h * 0.2) spans.push([0, scrolled]);
    if (height - scrolled - h > h * 0.2) spans.push([scrolled + h, height]);
    const total = spans.reduce((sum, [a, b]) => sum + (b - a), 0);
    if (!total) return null;
    const key = `${root === body ? 'b' : 'h'}|${w}|${h}|${height}|${behind.map(Math.round)}`;
    const now = performance.now();
    const same = !!rows && rows.key === key;
    const age = same ? now - rows.at : Infinity;
    // (changes are only reported while the page is being watched)
    const quiet = same && D.scopes.isRunning() && rows.stamp === stamp;
    if (fresh || !(age < patience || (quiet && age < REST_KEEP))) {
      const list = walkRows(Math.max(h / 4, height / MAX_ROWS), height, scrolled, w, h, behind, fallback, memo, view);
      if (!fresh) patience = same && Math.abs(darkShare(list) - darkShare(rows.list)) < 0.05 ? Math.min(patience * 2, REST_MAX) : REST_MIN;
      rows = { key, at: now, stamp, list };
    }
    const out = { dark: 0, light: 0, known: 0, screens: total / h };
    for (const row of rows.list) {
      if (!spans.some(([a, b]) => row.y >= a && row.y < b)) continue;
      out.dark += row.dark;
      out.light += row.light;
      out.known += row.known;
      for (const ref of row.proof) {
        const el = ref.deref();
        if (el && el.isConnected) proof.add(el);
      }
    }
    for (const k of ['dark', 'light', 'known']) out[k] = Math.round(out[k] * 10) / 10;
    return out;
  }

  // ---- the page under a popup -------------------------------------------------------------------
  // Does this element float in front of the page: in the top layer (a modal dialog, an open
  // popover), or fixed to the window, itself or by something it sits in? (A sheet pinned
  // *behind* the page is the page's own backdrop, not a popup.)
  function floats(el, memo) {
    if (!el || el === document.body || el === document.documentElement) return false;
    let f = memo.get(el);
    if (f !== undefined) return f;
    f = false;
    try {
      f = el.matches(':modal, :popover-open');
    } catch {
      /* a browser that does not know one of these */
    }
    if (!f && el.offsetParent === null) {
      const cs = getComputedStyle(el);
      f = cs.position === 'fixed' && layerOf(cs) >= 0 && cs.display !== 'none';
    }
    if (!f) f = floats(above(el), memo);
    memo.set(el, f);
    return f;
  }

  // The window once more, from the page's boxes alone, leaving out everything that floats in
  // front. True when something does float there and the page beneath it is light. An app that
  // lives in one fixed sheet has no page beneath it: nothing is said about that one.
  function lightUnderPopups(w, h, behind, fallback, memo, proof) {
    const boxes = bigBoxes();
    const floating = new Map();
    const clips = new Map();
    let dark = 0;
    let known = 0;
    let covered = 0; // points with something floating over them
    let beneath = 0; // points where the page has a box of its own
    const lights = [];
    for (const fx of [0.12, 0.37, 0.63, 0.88]) {
      for (const fy of [0.1, 0.35, 0.6, 0.85]) {
        const x = w * fx;
        const y = h * fy;
        const stack = [];
        let over = false;
        for (let i = boxes.length - 1; i >= 0; i--) {
          const box = boxes[i];
          const r = box.r;
          if (x < r.left || x >= r.right || y < r.top || y >= r.bottom) continue;
          if (box.shown === undefined) {
            box.shown = box.el.checkVisibility({ visibilityProperty: true, opacityProperty: true });
            box.clip = box.shown ? clipOf(above(box.el), clips) : null;
          }
          if (!box.shown) continue;
          if (floats(box.el, floating)) {
            over = true;
            continue;
          }
          const c = box.clip;
          if (c && (x < c[0] || y < c[1] || x >= c[2] || y >= c[3])) continue;
          stack.push(box.el);
        }
        if (over) covered++;
        if (stack.length) beneath++;
        const note = { el: null };
        let L = backgroundUnder(stack, behind, memo, note);
        if (L === null) continue;
        if (L === undefined) L = fallback;
        known++;
        if (sideOf(L, note.el) < 0) dark++;
        else if (note.el) lights.push(note.el);
      }
    }
    if (covered < 4 || beneath < 4 || !known || dark / known >= DARK_SHARE) return false;
    for (const el of lights) proof.add(el);
    return true;
  }

  const describe = (el) => (el ? `${el.localName}${el.id ? `#${el.id}` : ''}${typeof el.className === 'string' && el.className ? `.${el.className.trim().split(/\s+/).slice(0, 2).join('.')}` : ''}`.slice(0, 60) : '-');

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
    // (for debugging: what each point of the window came out as, and by which element)
    const points = always === true ? [] : null;
    if (body && w >= 40 && h >= 40) {
      const stacks = [];
      for (const fx of [0.12, 0.37, 0.63, 0.88]) {
        for (const fy of [0.1, 0.35, 0.6, 0.85]) stacks.push(stackAt(w * fx, h * fy));
      }
      // A background given to <body> alone is handed to the canvas: it is painted under
      // everything, including what the page tucks behind its content with a negative z-index
      // (which a hit test lists below <body>).
      const html = document.documentElement;
      if (!paintOf(getComputedStyle(html)) && getComputedStyle(html).backgroundImage === 'none') {
        for (const els of stacks) {
          const at = els.indexOf(body);
          const end = els[els.length - 1] === html ? els.length - 2 : els.length - 1;
          if (at >= 0 && at < end) els.splice(end, 0, els.splice(at, 1)[0]);
        }
      }
      const sheet = pinnedSheet(stacks, w, h) || pinnedPseudo(w, h);
      pinned = null;
      if (sheet) {
        behind = over(sheet, behind);
        fallback = pinned = lightness(behind);
        painted++;
      }
      for (const els of stacks) {
        const note = { el: null };
        let L = backgroundUnder(els, behind, memo, note);
        if (points) points.push(`${L === null ? 'picture' : L === undefined ? `nothing (${fallback.toFixed(2)})` : L.toFixed(2)} ${describe(note.el || els[0])}`);
        if (L === null) {
          painted++;
          continue;
        }
        if (L === undefined) L = fallback;
        else painted++;
        known++;
        const side = sideOf(L, els[0] || note.el);
        if (side < 0) dark++;
        else {
          if (side > 0) light++;
          if (note.el) proof.add(note.el);
        }
        const top = els[0];
        if (top && hasOwnText(top)) {
          const c = parseComputed(getComputedStyle(top).color);
          if (c && c[3] >= 0.4) text.push(lightness(c));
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
      // (while our sheets are on, looks are rare and every one of them has to be right)
      rest = sampleRest(behind, fallback, memo, proof, { dark, light, known }, always === true || sticky === true);
      const need = sticky === true ? STICKY_SHARE : DARK_SHARE;
      if (verdict === 'dark' && rest && rest.known && (viewShare + (rest.dark / rest.known) * rest.screens) / (1 + rest.screens) < need) verdict = 'light';
    }
    // A popup is not the page. A photo enlarged over a dimmed page, a dialog, a full-window
    // viewer: the window is dark for as long as it is open, and the light page is still there
    // underneath. While we are darkening a page, a dark window is therefore asked once more,
    // without whatever floats in front of it.
    if (verdict === 'dark' && sticky === true && window === window.top && body && w >= 40 && h >= 40 && lightUnderPopups(w, h, behind, fallback, memo, proof)) verdict = 'light';
    // a spread of at most 32 of them, kept weakly: they are only ever asked "still there?"
    const all = [...proof];
    const stride = Math.ceil(all.length / 32) || 1;
    const evidence = all.filter((_, i) => i % stride === 0).map((el) => new WeakRef(el));
    last = { verdict, view: { dark, light, known }, rest, evidence, walks, ms: Math.round((performance.now() - began) * 10) / 10 };
    if (points) last.points = points;
    return verdict;
  }

  // Lightness of whatever is painted behind `el`: the nearest ancestor with a real background,
  // else the page canvas. null when an image sits behind it and we cannot tell.
  let pinned = null; // lightness of the page's pinned backdrop at the last look, if it has one
  function backdropOf(el, pageForcedDark) {
    for (let node = el.parentNode; node; node = node.parentNode || node.host) {
      if (node.nodeType !== 1) continue;
      const cs = getComputedStyle(node);
      const paint = paintOf(cs);
      if (paint && paint[3] >= 0.5) return lightness(paint);
      if (cs.backgroundImage.includes('url(')) return null;
    }
    return pageForcedDark ? 0.18 : (pinned ?? canvasLightness());
  }

  D.detect = {
    sample,
    parseComputed,
    lightness,
    backdropOf,
    last: () => last,
    // the page changed (as far as we are told)
    touched: () => void stamp++,
    // the page may be another page altogether now: nothing remembered about it holds
    forget: () => {
      rows = null;
      patience = REST_MIN;
    },
  };
})();
