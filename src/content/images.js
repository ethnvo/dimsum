// Images on a dark page. Each <img> that scrolls into view is measured once (a 48px
// thumbnail, see imagestats.js) and, if it needs it, gets a filter through a rule keyed on
// its own src attribute - again nothing is written to the element:
//   img[src="/shirt.png"] { filter: brightness(0.78) !important }
// Works the same whether we darkened the page or the site was dark already.
(() => {
  const D = (globalThis.Dimsum ||= {});
  const { scopes, imagestats, detect } = D;

  const NONE = { kind: 'none', amount: 0 };
  const MAX_RULES = 3000;
  const quote = (s) => s.replace(/["\\]/g, '\\$&').replace(/\n/g, '\\a ');

  let active = false;
  let strength = 0.28;
  let sheet = null;
  let io = null;
  let pen = null;
  const verdicts = new Map(); // image url -> verdict or Promise of one
  const applied = new Map(); // selector -> rule text
  const shown = new WeakSet(); // images that have been near the viewport

  function selectorFor(img) {
    const attr = img.hasAttribute('src') ? 'src' : img.hasAttribute('srcset') ? 'srcset' : null;
    const value = attr && img.getAttribute(attr);
    if (!value) return null;
    // data: urls can be megabytes; both ends are plenty to tell them apart
    if (value.length > 400) return `img[${attr}^="${quote(value.slice(0, 160))}"][${attr}$="${quote(value.slice(-80))}"]`;
    return `img[${attr}="${quote(value)}"]`;
  }

  function ruleFor(sel, verdict) {
    if (verdict.kind === 'glare') {
      // a fully white image loses `strength` of its brightness, a half-white one about 3/4 of that
      const b = Math.max(0.3, 1 - strength * (0.5 + 0.5 * verdict.amount));
      return `${sel}{filter:brightness(${+b.toFixed(2)}) !important}`;
    }
    return `${sel}{filter:invert(0.92) hue-rotate(180deg) !important}`;
  }

  function rebuild() {
    sheet.replaceSync([...applied.values()].join('\n'));
  }

  function apply(img, sel, verdict) {
    if (!active || verdict.kind === 'none') return;
    const size = Math.max(img.width, img.height);
    if (verdict.kind === 'glare' && size < 24) return;
    // Flip a dark glyph only if what is behind it is dark; on a white card it is fine as it is.
    if (verdict.kind === 'glyph' && !(detect.backdropOf(img, D.engine.isActive()) < 0.45)) return;
    const rule = ruleFor(sel, verdict);
    if (applied.get(sel) === rule) return;
    if (applied.size >= MAX_RULES) applied.clear();
    const fresh = !applied.has(sel);
    applied.set(sel, rule);
    if (fresh) {
      try {
        sheet.insertRule(rule, sheet.cssRules.length);
        return;
      } catch {
        /* fall through to a full rebuild */
      }
    }
    rebuild();
  }

  function measureHere(source, w0, h0) {
    const [w, h] = imagestats.fit(w0, h0);
    pen ||= new OffscreenCanvas(w, h).getContext('2d', { willReadFrequently: true });
    pen.canvas.width = w;
    pen.canvas.height = h;
    pen.drawImage(source, 0, 0, w, h);
    try {
      return imagestats.measure(pen.getImageData(0, 0, w, h).data, w, h);
    } catch (e) {
      pen = null; // the canvas is tainted for good; start a new one next time
      throw e;
    }
  }

  async function fromSvgText(text) {
    try {
      const im = new Image();
      im.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(text)}`;
      await im.decode();
      return imagestats.classify(measureHere(im, im.naturalWidth || 96, im.naturalHeight || 96));
    } catch {
      return NONE;
    }
  }

  // The page can read pixels of its own images; for the rest the worker fetches and measures.
  function analyze(img, url) {
    try {
      return imagestats.classify(measureHere(img, img.naturalWidth || img.width, img.naturalHeight || img.height));
    } catch {
      if (!/^https?:/i.test(url)) return NONE;
      return D.bridge.analyze(url).then((r) => {
        if (!r) return NONE;
        if (r.stats) return imagestats.classify(r.stats);
        return r.svg ? fromSvgText(r.svg) : NONE;
      });
    }
  }

  function consider(img) {
    if (!active || !img.isConnected || !img.complete || !(img.naturalWidth || img.width)) return;
    const url = img.currentSrc || img.src;
    const sel = url && selectorFor(img);
    if (!sel || Math.max(img.width, img.height) < 10) return;
    let v = verdicts.get(url);
    if (!v) {
      v = analyze(img, url);
      if (verdicts.size > 5000) verdicts.clear();
      verdicts.set(url, v);
    }
    if (typeof v.then === 'function') {
      v.then((result) => {
        verdicts.set(url, result);
        apply(img, sel, result);
      });
    } else apply(img, sel, v);
  }

  function watch(img) {
    if (shown.has(img)) return consider(img);
    io.observe(img);
  }

  function scan(node) {
    if (node.nodeType === 1 && node.localName === 'img') watch(node);
    if (node.firstElementChild) for (const img of node.querySelectorAll('img')) watch(img);
  }

  const listening = new WeakSet();
  scopes.addProvider(() => (active ? [sheet] : null));
  scopes.onScope((scope) => {
    if (!listening.has(scope)) {
      listening.add(scope);
      scope.addEventListener('load', (ev) => {
        const t = ev.target;
        if (active && t && t.localName === 'img' && shown.has(t)) consider(t);
      }, true);
    }
    if (active) scan(scope);
  });
  scopes.onMutations((records) => {
    if (!active) return;
    for (const r of records) {
      if (r.type === 'childList') {
        for (const n of r.addedNodes) if (n.nodeType === 1) scan(n);
      } else if (r.type === 'attributes' && r.target.localName === 'img' && (r.attributeName === 'src' || r.attributeName === 'srcset')) {
        if (shown.has(r.target)) consider(r.target);
      }
    }
  });

  function start() {
    active = true;
    sheet ||= scopes.createSheet();
    io ||= new IntersectionObserver((entries) => {
      for (const e of entries) {
        if (!e.isIntersecting) continue;
        io.unobserve(e.target);
        shown.add(e.target);
        consider(e.target);
      }
    }, { rootMargin: '400px' });
    scopes.all().forEach(scan);
    scopes.applyAll();
  }

  function stop() {
    active = false;
    applied.clear();
    if (sheet) sheet.replaceSync('');
    scopes.applyAll();
  }

  // Forget what was applied and look again: the page's own darkness changed under us.
  function reset() {
    if (!active) return;
    applied.clear();
    sheet.replaceSync('');
    scopes.all().forEach(scan);
  }

  // on: whether images should be handled right now. strength: 0..1.
  function configure(on, nextStrength) {
    const changed = nextStrength !== strength;
    strength = nextStrength;
    if (on && !active) start();
    else if (!on && active) stop();
    else if (on && changed) reset();
  }

  D.images = { configure, reset, isActive: () => active };
})();
