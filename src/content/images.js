// Images on a dark page. Each <img> that scrolls into view is measured once (a small
// thumbnail, see imagestats.js) and, if it needs it, gets a filter through a rule keyed on
// its own src attribute - again nothing is written to the element:
//   img[src="/shirt.png"] { filter: var(--dimsum-dim-60) !important }
// A picture with a glaring white background has its whites and grays taken down and its
// colors left alone (imagestats.dimFilter); where the page's Content-Security-Policy does not
// allow that filter, or text sits on the picture, plain brightness() is used instead.
// A glaring picture that turns out to be a screenshot of a light app (or a document, a table)
// is turned dark instead of dimmed: paper dark, lettering light, colors kept
// (imagestats.flipFilter) - under the same two conditions.
// Works the same whether we darkened the page or the site was dark already.
(() => {
  const D = (globalThis.Dimsum ||= {});
  const { scopes, imagestats, detect } = D;

  const NONE = { kind: 'none', amount: 0, light: 0 };
  const PAPER = 'rgb(199, 199, 199)'; // light enough for black lettering, not so light that it glares
  // an svg (or a bitmap rendered from one, as Wikipedia serves them) is a drawing, whatever it looks like
  const hintsFor = (url) => ({ drawing: /\.svg(?![a-z0-9])/i.test(url) });
  const MAX_RULES = 3000;
  // for use inside a double-quoted CSS string: quotes, backslashes and every control character
  const quote = (s) => s.replace(/["\\]/g, '\\$&').replace(/[\x00-\x1f\x7f]/g, (ch) => `\\${ch.charCodeAt(0).toString(16)} `);

  let active = false;
  let strength = 0.28;
  let textLightness = 0.93; // the lightest that text we converted comes out (the theme's text setting)
  let surfaceLightness = 0.205; // what white backgrounds become (the theme's background setting)
  let svgOk; // may the color-keeping svg filter be used on this page? undefined: not known yet
  let asked = false;
  const levels = new Map(); // white level (percent) -> the rule defining its filter
  let sheet = null;
  let io = null;
  let pen = null;
  let closePen = null;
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

  function ruleFor(sel, verdict, underText) {
    if (verdict.kind === 'glare') {
      // a screenshot: white becomes the page's dark surface, black the color of text
      if (verdict.screen && svgOk && !underText) {
        if (!levels.has('flip')) {
          const def = `:root{--dimsum-flip:${imagestats.flipFilter(D.color.fromOklch(surfaceLightness, 0, 0), D.color.fromOklch(textLightness, 0, 0))}}`;
          levels.set('flip', def);
          try {
            sheet.insertRule(def, sheet.cssRules.length);
          } catch {
            /* the sheet is rebuilt from `levels` sooner or later */
          }
        }
        return `${sel}{filter:var(--dimsum-flip) !important}`;
      }
      // a fully white image is dimmed the most, a half-white one about 3/4 of that
      const share = 0.5 + 0.5 * verdict.amount;
      if (svgOk && !underText) {
        // whites and grays go down to `white`, in steps so that pictures share filters
        const white = Math.max(25, Math.round((1 - 1.45 * strength * share) * 50) * 2);
        if (!levels.has(white)) {
          const def = `:root{--dimsum-dim-${white}:${imagestats.dimFilter(white / 100)}}`;
          levels.set(white, def);
          try {
            sheet.insertRule(def, sheet.cssRules.length);
          } catch {
            /* the sheet is rebuilt from `levels` sooner or later */
          }
        }
        return `${sel}{filter:var(--dimsum-dim-${white}) !important}`;
      }
      // everything in the picture loses the same share of its brightness; with text laid
      // over it, enough for (now light) text to read
      let b = Math.max(0.3, 1 - strength * share);
      if (underText) b = Math.min(b, 0.38);
      return `${sel}{filter:brightness(${+b.toFixed(2)}) !important}`;
    }
    // a drawing with nothing behind it and black lettering on it: light paper, as it was drawn for
    if (verdict.kind === 'paper') return `${sel}{background-color:${PAPER} !important}`;
    // a logo: its dark, colorless ink in the color of text, its colors as they are
    if (verdict.kind === 'lift') {
      if (!levels.has('lift')) {
        const def = `:root{--dimsum-lift:${imagestats.liftFilter(D.color.fromOklch(textLightness, 0, 0))}}`;
        levels.set('lift', def);
        try {
          sheet.insertRule(def, sheet.cssRules.length);
        } catch {
          /* the sheet is rebuilt from `levels` sooner or later */
        }
      }
      return `${sel}{filter:var(--dimsum-lift) !important}`;
    }
    return `${sel}{filter:invert(0.92) hue-rotate(180deg) !important}`;
  }

  function rebuild() {
    sheet.replaceSync([...levels.values(), ...applied.values()].join('\n'));
  }
  function forget() {
    applied.clear();
    levels.clear();
    if (sheet) sheet.replaceSync('');
  }

  // May data: images be used here? The headers are known to the worker (see csp.js); a policy
  // in a <meta> tag is in the page.
  async function askPolicy() {
    // (a policy in a <meta> tag sits in the head: wait until the head has been read)
    if (!document.body) {
      await new Promise((resolve) => {
        const mo = new MutationObserver(() => {
          if (!document.body) return;
          mo.disconnect();
          resolve();
        });
        mo.observe(document, { childList: true, subtree: true });
      });
    }
    const metas = () => [...document.querySelectorAll('meta[http-equiv="content-security-policy" i]')].map((m) => m.content);
    if (!D.csp.allowsDataImages(metas())) return false;
    const fromHeaders = location.protocol === 'file:' ? true : await Promise.race([D.bridge.csp(), new Promise((r) => setTimeout(r, 800, null))]);
    return fromHeaders === true && D.csp.allowsDataImages(metas());
  }

  function apply(img, sel, verdict) {
    if (!active) return;
    if (verdict.kind === 'none') {
      // An ordinary picture is left alone - unless it is bright and text we turned light now
      // sits on it: then it has to go dark enough to read that text.
      if (!(verdict.light >= 0.5) || !D.engine.isActive()) return;
      const over = textOver(img);
      if (over !== null && over < 0.6) return again(img);
      if (!isOurs(over)) return over === null && roomForText(img) ? again(img) : undefined;
      return put(sel, `${sel}{filter:brightness(${+Math.max(0.3, Math.min(0.7, 0.34 / verdict.light)).toFixed(2)}) !important}`);
    }
    const size = Math.max(img.width, img.height);
    if (verdict.kind === 'glare' && size < 24) return;
    // Flip a dark glyph only if what is behind it is dark; on a white card it is fine as it is.
    // The same goes for the paper under a diagram - and that only for pictures of some size:
    // a gray tile behind every icon and logo would be worse than what it cures.
    if (verdict.kind === 'paper' && (img.width < 120 || img.height < 60)) return;
    // A site that is dark by its own design has chosen to show its cut-outs on dark: only
    // what a dark page makes unreadable (a diagram's lettering) is ours to mend there.
    if (verdict.kind === 'paper' && verdict.why === 'dark' && !D.engine.isActive()) return;
    if ((verdict.kind === 'glyph' || verdict.kind === 'paper' || verdict.kind === 'lift') && !(detect.backdropOf(img, D.engine.isActive()) < 0.45)) return;
    // A logo's dark lettering is lifted with a filter that only an svg can describe: where the
    // page does not allow that, the logo stays as it is (flipping it would change its colors).
    // And only logos: at the size of a picture, black ink is hair and jackets as often as letters.
    if (verdict.kind === 'lift' && (!svgOk || img.height > 140 || img.width > 520)) return;
    // Text laid over a picture decides how far the picture may go:
    //  - dark text (on a site we are not converting) needs its picture light: hands off;
    //  - text that was light to begin with was placed there by the site to be read as it is;
    //  - text we turned from dark to light needs the picture properly dark.
    let underText = false;
    if (verdict.kind === 'glare') {
      const over = textOver(img);
      if (over !== null && over < 0.6) {
        if (applied.delete(sel)) rebuild();
        return again(img);
      }
      underText = D.engine.isActive() && isOurs(over);
      // (no words on it - yet: a page still putting itself together may lay some over it in a
      // moment, so a picture big enough to carry words is looked at again a few times)
      if (over === null && roomForText(img)) again(img);
    }
    put(sel, ruleFor(sel, verdict, underText));
  }

  function put(sel, rule) {
    if (applied.get(sel) === rule) return;
    if (applied.size >= MAX_RULES) forget();
    if (applied.has(sel)) {
      applied.set(sel, rule);
      return rebuild(); // same image, different treatment
    }
    try {
      sheet.insertRule(rule, sheet.cssRules.length);
      applied.set(sel, rule);
    } catch {
      /* a selector the parser will not take: this image goes without, the others are unaffected */
    }
  }

  // Text inside something with its own solid background (a tooltip, a button, a caption chip)
  // is readable whatever is behind that.
  function hasOwnBacking(el, stopAt) {
    for (let n = el; n && n !== stopAt; n = n.parentElement) {
      const bg = detect.parseComputed(getComputedStyle(n).backgroundColor);
      if (bg && bg[3] >= 0.5) return true;
    }
    return false;
  }

  // Does this element hold any text at all? (Stops at the first bit found.)
  function hasText(el) {
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(), seen = 0; n && seen < 200; n = walker.nextNode(), seen++) {
      if (n.nodeValue.trim()) return true;
    }
    return false;
  }

  // How light the words are that sit on the rectangle `r`, among those inside `root` (0..1, by
  // amount of text) - or null when none do. Geometry is enough: text whose box lies inside the
  // rectangle is either over it or hidden. Words that bring their own backing do not count.
  function toneOfText(root, r) {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    const range = document.createRange();
    let chars = 0;
    let light = 0;
    for (let n = walker.nextNode(), seen = 0; n && seen < 400 && chars < 60; n = walker.nextNode(), seen++) {
      const text = n.nodeValue.trim();
      if (text.length < 2) continue;
      range.selectNodeContents(n);
      const t = range.getBoundingClientRect();
      if (!t.width || !t.height) continue;
      const overlap = Math.max(0, Math.min(t.right, r.right) - Math.max(t.left, r.left)) * Math.max(0, Math.min(t.bottom, r.bottom) - Math.max(t.top, r.top));
      if (overlap < 0.5 * t.width * t.height || hasOwnBacking(n.parentElement, root)) continue;
      const c = detect.parseComputed(getComputedStyle(n.parentElement).color);
      if (!c || c[3] < 0.3) continue;
      chars += text.length;
      light += text.length * detect.lightness(c);
    }
    return chars >= 6 ? light / chars : null;
  }

  // Is text laid out on top of this picture (a hero banner, a card with a caption over it)?
  // Returns how light that text is, or null when there is none.
  function textOver(img) {
    const r = img.getBoundingClientRect();
    if (r.width < 160 || r.height < 80) return null;
    // climb past wrappers that hold only the picture (<picture>, media containers) to the
    // nearest block that has any text in it
    let box = img.parentElement;
    for (let hops = 0; box && hops < 8 && !hasText(box); hops++) box = box.parentElement;
    return box ? toneOfText(box, r) : null;
  }
  // The same for an element whose own background is the picture.
  const textWithin = (el) => toneOfText(el, el.getBoundingClientRect());
  // Words we turned from dark to light: no lighter than the theme's text, and light. (Words that
  // were light to begin with were put on their picture by the site, to be read as they are.)
  const isOurs = (tone) => tone !== null && tone >= 0.6 && tone <= textLightness + 0.03;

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
      return imagestats.classify(measureHere(im, im.naturalWidth || 96, im.naturalHeight || 96), { drawing: true });
    } catch {
      return NONE;
    }
  }

  // A second look at a glaring picture, at full size: is it a screenshot? (see imagestats.detail)
  function looksLikeScreen(source, w0, h0) {
    try {
      const details = [];
      for (const [sx, sy, sw, sh] of imagestats.bands(w0, h0)) {
        closePen ||= new OffscreenCanvas(sw, sh).getContext('2d', { willReadFrequently: true });
        closePen.canvas.width = sw;
        closePen.canvas.height = sh;
        closePen.drawImage(source, sx, sy, sw, sh, 0, 0, sw, sh);
        details.push(imagestats.detail(closePen.getImageData(0, 0, sw, sh).data, sw, sh));
      }
      return imagestats.screenlike(details);
    } catch {
      closePen = null;
      return false;
    }
  }

  // And one at a flat dark shape: has it the grain of a photo (see imagestats.shaded)?
  function looksShaded(source, w0, h0) {
    const size = imagestats.closeUp(w0, h0);
    if (!size) return false;
    try {
      closePen ||= new OffscreenCanvas(size[0], size[1]).getContext('2d', { willReadFrequently: true });
      closePen.canvas.width = size[0];
      closePen.canvas.height = size[1];
      closePen.drawImage(source, 0, 0, size[0], size[1]);
      return imagestats.shaded(closePen.getImageData(0, 0, size[0], size[1]).data, size[0], size[1]);
    } catch {
      closePen = null;
      return false;
    }
  }

  // The page can read pixels of its own images; for the rest the worker fetches and measures.
  function analyze(img, url) {
    try {
      const w = img.naturalWidth || img.width;
      const h = img.naturalHeight || img.height;
      const stats = measureHere(img, w, h);
      const hints = hintsFor(url);
      const first = hints.drawing ? null : imagestats.classify(stats, hints).kind;
      if (first === 'glare') stats.screen = looksLikeScreen(img, w, h);
      if (first === 'glyph') stats.shaded = looksShaded(img, w, h);
      return imagestats.classify(stats, hints);
    } catch {
      if (!/^https?:/i.test(url)) return NONE;
      return D.bridge.analyze(url).then((r) => {
        if (!r) return NONE;
        if (r.stats) return imagestats.classify(r.stats, hintsFor(url));
        return r.svg ? fromSvgText(r.svg) : NONE;
      });
    }
  }

  // The verdict for an image we have no element for (a CSS background).
  function judgeUrl(url) {
    let v = verdicts.get(url);
    if (!v) {
      v = (async () => {
        const im = new Image();
        im.src = url;
        await im.decode();
        return analyze(im, url);
      })().catch(() => NONE);
      if (verdicts.size > 5000) verdicts.clear();
      verdicts.set(url, v);
      v.then((result) => verdicts.set(url, result));
    }
    return Promise.resolve(v);
  }

  function consider(img) {
    if (!active || svgOk === undefined || !img.isConnected || !img.complete || !(img.naturalWidth || img.width)) return;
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

  // ---- videos and canvases ---------------------------------------------------------------------
  // What they show cannot be measured (or changes by the frame). But words on top of them tell:
  // if the site put dark words there - words we have since turned light - then what is under
  // them is light, and has to be darkened for those words to be read.
  function mediaSelector(el) {
    const tag = el.localName;
    if (el.id) return `${tag}#${CSS.escape(el.id)}`;
    for (const attr of ['src', 'poster']) {
      const value = el.getAttribute(attr);
      if (value && value.length <= 400) return `${tag}[${attr}="${quote(value)}"]`;
    }
    const classes = [...el.classList].slice(0, 8);
    return classes.length ? `${tag}.${classes.map((c) => CSS.escape(c)).join('.')}` : null;
  }
  function considerMedia(el) {
    if (!active || !el.isConnected) return;
    const sel = mediaSelector(el);
    if (!sel) return;
    const over = D.engine.isActive() ? textOver(el) : null;
    if (over !== null && over < 0.6) return again(el); // still dark: conversion may be on its way
    if (!isOurs(over)) {
      if (applied.delete(sel)) rebuild();
      return;
    }
    // how bright it is right now, where that can be read off (a 2d canvas, a video from the
    // same site); a middling guess where it cannot
    let b = 0.45;
    try {
      const w = el.videoWidth || el.width || 0;
      const h = el.videoHeight || el.height || 0;
      const stats = w && h ? measureHere(el, w, h) : null;
      if (stats && stats.ink > 30 && stats.transparentFrac < 0.5) b = Math.max(0.3, Math.min(0.7, 0.34 / Math.max(stats.meanL, 0.01)));
    } catch {
      /* not ours to read */
    }
    put(sel, `${sel}{filter:brightness(${+b.toFixed(2)}) !important}`);
  }

  // Text over a picture that is still dark although we are converting the page: its stylesheet
  // may simply not have been converted yet. Look again a little later, a few times.
  const tries = new WeakMap();
  const roomForText = (img) => {
    const r = img.getBoundingClientRect();
    return r.width >= 160 && r.height >= 80;
  };
  function again(el) {
    const n = tries.get(el) || 0;
    if (n >= 3 || !D.engine.isActive()) return;
    tries.set(el, n + 1);
    setTimeout(() => (el.localName === 'img' ? consider(el) : considerMedia(el)), 1500);
  }

  const isMedia = (el) => el.localName === 'video' || el.localName === 'canvas';
  const look = (el) => (isMedia(el) ? considerMedia(el) : consider(el));
  function watch(el) {
    if (shown.has(el)) return look(el);
    io.observe(el);
  }

  function scan(node) {
    if (node.nodeType === 1 && (node.localName === 'img' || isMedia(node))) watch(node);
    if (node.firstElementChild) for (const el of node.querySelectorAll('img, video, canvas')) watch(el);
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
        look(e.target);
      }
    }, { rootMargin: '400px' });
    scopes.all().forEach(scan);
    scopes.applyAll();
    if (!asked) {
      // nothing is filtered until it is known which filter may be used (a moment, once per page)
      asked = true;
      askPolicy().catch(() => false).then((ok) => {
        svgOk = ok;
        reset();
      });
    }
  }

  function stop() {
    active = false;
    forget();
    scopes.applyAll();
  }

  // Forget what was applied and look again: the page's own darkness changed under us.
  function reset() {
    if (!active) return;
    forget();
    scopes.all().forEach(scan);
  }

  // on: whether images should be handled right now. strength: 0..1. text, surface: the theme's
  // text and background lightness.
  function configure(on, nextStrength, text = 0.93, surface = 0.205) {
    const changed = nextStrength !== strength || text !== textLightness || surface !== surfaceLightness;
    strength = nextStrength;
    textLightness = text;
    surfaceLightness = surface;
    if (on && !active) start();
    else if (!on && active) stop();
    else if (on && changed) reset();
  }

  D.images = {
    configure,
    reset,
    judgeUrl,
    // does this element have words on its own background that we turned from dark to light?
    hasOurText: (el) => isOurs(textWithin(el)),
    isActive: () => active,
  };
})();
