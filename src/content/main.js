// Boot and decisions for one frame: read the settings, work out whether this page needs us
// at all, and switch the engine on or off as the answer changes.
//
//   mode 'off'  - disabled globally or for this site: do nothing
//   mode 'on'   - the user said "always darken this site"
//   mode 'auto' - darken only if the page is not already dark by itself; keep checking,
//                 because sites switch themes without reloading
(() => {
  const D = globalThis.Dimsum;
  if (D.booted) return;
  D.booted = true;
  const { color, scopes, engine, detect, settings: S } = D;

  const isTop = window === window.top;
  const host = location.host;
  const topHost = (() => {
    if (isTop) return host;
    try {
      const ao = location.ancestorOrigins;
      if (ao && ao.length) return new URL(ao[ao.length - 1]).host;
    } catch {
      /* fall through */
    }
    return host;
  })();
  const SITE_KEY = S.siteKey(topHost);
  const VERDICT_KEY = host ? S.verdictKey(host) : null;
  const HINT_KEY = 'dimsum';

  let settings = S.DEFAULTS;
  let site = {};
  let cached = null; // stored verdict for this host
  let mode = 'off';
  let why = null; // when off: 'disabled' | 'site' | 'system'
  let theme = color.makeTheme();
  let active = false;
  let kind = null; // which engine is running: 'dynamic' | 'filter'
  let verdict = null;
  let veil = null;
  let veilTimer = 0;
  let loaded = document.readyState === 'complete';
  let flips = 0;
  let judgeTimer = 0;
  let lastReport = '';
  let lastJudge = -1e9;
  let judgeGap = 1200; // ms between unforced looks while our sheets are on
  let judgePending = false;
  let lastFlip = -1e9;
  let expected = false; // the site just visibly switched themes: a changed verdict is no surprise

  // ---- veil: an instant dark backdrop while the real work catches up ---------------------

  scopes.addProvider((scope) => (veil && scope === document ? [veil] : null));

  const veilCss = () => {
    const bg = color.format(color.transform('bg', [255, 255, 255, 1], theme));
    const fg = color.format(color.transform('fg', [0, 0, 0, 1], theme));
    return `:root{color-scheme:dark !important}html,body{background-color:${bg} !important;color:${fg} !important}`;
  };
  let veilKey = '';

  function showVeil() {
    if (veil) return;
    veil = scopes.createSheet(veilCss());
    veilKey = theme.key;
    if (!scopes.isRunning()) scopes.start();
    else scopes.apply(document);
    veilTimer = setTimeout(hideVeil, 3000);
  }
  // The veil may go up before the settings are in; repaint it once they are.
  function tintVeil() {
    if (veil && veilKey !== theme.key) {
      veil.replaceSync(veilCss());
      veilKey = theme.key;
    }
  }
  function hideVeil() {
    if (!veil) return;
    clearTimeout(veilTimer);
    veil = null;
    scopes.apply(document);
    idle();
  }

  // The veil comes off once the page's stylesheets are in and converted - not before: a slow
  // stylesheet (worse, one we must fetch a copy of) would otherwise get a moment of white.
  // Asked again at every milestone; the timer in showVeil is the backstop.
  function liftVeil() {
    if (!veil || document.readyState === 'loading' || linksPending()) return;
    setTimeout(() => {
      if (veil && !linksPending()) engine.whenSettled(() => !linksPending() && hideVeil());
    }, 0); // after the engine has seen the same event and queued its work
  }

  // ---- on / off ------------------------------------------------------------------------------

  function idle() {
    if (!active && !veil && !D.images.isActive() && scopes.isRunning()) scopes.stop();
  }

  // Images are handled whenever the page ends up dark - by our doing or its own.
  function syncImages(pageChanged) {
    const on = settings.images && mode !== 'off' && kind !== 'filter' && (active || verdict === 'dark');
    if (on && !scopes.isRunning()) scopes.start();
    D.images.configure(on, settings.imageStrength);
    if (on && pageChanged) D.images.reset();
    idle();
  }

  // ---- PDFs -------------------------------------------------------------------------------------
  // Chrome shows a PDF through a plugin no extension can style from inside, so all there is to
  // work with is the outside: invert the whole view (paper dark, ink light), then take the
  // edge off the viewer's own toolbar, which comes out light.
  const isPdf = document.contentType === 'application/pdf';
  let pdfSheet = null;
  scopes.addProvider((scope) => (kind === 'pdf' && scope === document ? [pdfSheet] : null));

  function syncPdf() {
    const on = mode !== 'off' && settings.pdf;
    if (on === active) return;
    active = on;
    kind = on ? 'pdf' : null;
    if (on) {
      pdfSheet ||= scopes.createSheet(`:root{filter:${D.filtermode.FLIP} brightness(0.85) !important}`);
      if (!scopes.isRunning()) scopes.start();
      else scopes.apply(document);
    } else {
      scopes.apply(document);
      idle();
    }
  }

  // Simple invert is a per-site choice, on by default for a few sites drawn on canvas.
  const wantsFilter = () => site.filter ?? S.FILTER_BY_DEFAULT.includes(topHost);

  function activate() {
    const want = wantsFilter() ? 'filter' : 'dynamic';
    if (active && kind !== want) deactivate();
    if (active) {
      if (kind === 'dynamic') {
        engine.setTheme(theme);
        D.inline.start(theme);
      }
      return;
    }
    active = true;
    kind = want;
    if (!scopes.isRunning()) scopes.start();
    if (kind === 'filter') {
      hideVeil(); // the veil is dark; inverted it would be a white flash
      D.filtermode.start();
    } else {
      if (document.readyState === 'loading') showVeil();
      engine.start(theme);
      D.inline.start(theme);
      liftVeil();
    }
    syncImages(true);
    report();
  }

  function deactivate() {
    if (!active) return;
    active = false;
    if (kind === 'filter') D.filtermode.stop();
    else {
      engine.stop();
      D.inline.stop();
    }
    kind = null;
    hideVeil();
    syncImages(true);
    report();
  }

  // ---- judging the page ----------------------------------------------------------------------

  // Stylesheets still on their way would make any page look white for a moment.
  function cssPending() {
    if (loaded) return false;
    return linksPending();
  }
  function linksPending() {
    for (const l of document.querySelectorAll('link[rel~="stylesheet" i]')) {
      if (!l.sheet && !l.disabled && l.href && !l.media.match(/^\s*print\s*$/i)) return true;
    }
    return false;
  }

  // Looking at the page "as the site styled it" means switching our sheets off for a moment,
  // which makes the browser restyle everything twice. Fine a few times per page, not on every
  // class change of a busy app: `force` is for moments that matter (load milestones), the
  // rest is rate limited, and backs off while the answer keeps coming out the same.
  function judge(force) {
    clearTimeout(judgeTimer);
    judgePending = false;
    if (isPdf || mode !== 'auto' || !document.body || flips > 6) return;
    if (cssPending()) return;
    const ours = active || veil;
    const now = performance.now();
    if (ours && !force && now - lastJudge < judgeGap) return judgeSoon(judgeGap - (now - lastJudge) + 20);
    lastJudge = now;
    const seen = ours ? scopes.withoutUs(detect.sample) : detect.sample();
    if (seen === 'bare') {
      // A frame with no background of its own shows its host page: do what the host is doing.
      // (Forcing dark colors on it while the host is not ours would make Chrome back the frame
      // with an opaque box.)
      D.bridge.top().then((top) => {
        if (mode === 'auto') conclude(top && top.active ? 'light' : 'dark', force, true);
      });
      return;
    }
    conclude(seen, force, false);
  }

  // `borrowed`: the answer came from the host page, it says nothing lasting about this site.
  function conclude(seen, force, borrowed) {
    if (verdict && verdict !== seen) {
      // A change right after the site visibly switched themes is the site's doing, as often as
      // the user likes. Changes out of nowhere (a popup, or the detector wavering) are capped,
      // but only if they come thick and fast.
      const now = performance.now();
      if (now - lastFlip > 60000) flips = 0;
      if (!expected) {
        flips++;
        lastFlip = now;
      }
      judgeGap = 1200;
    } else if (!force) {
      judgeGap = Math.min(judgeGap * 2, 30000);
    }
    expected = false;
    verdict = seen;
    if (seen === 'light') activate();
    else {
      deactivate();
      hideVeil();
    }
    syncImages(false);
    if (!borrowed) remember();
    report();
  }

  function judgeSoon(delay = 350) {
    clearTimeout(judgeTimer);
    judgePending = true;
    judgeTimer = setTimeout(judge, delay);
  }

  function remember() {
    if (!verdict || !loaded || !VERDICT_KEY || (cached && cached.v === verdict)) return;
    cached = { v: verdict, t: Date.now() };
    try {
      chrome.storage.local.set({ [VERDICT_KEY]: cached }).catch(() => {});
    } catch {
      /* extension reloaded */
    }
    try {
      localStorage.setItem(HINT_KEY, verdict === 'light' ? 'l' : 'd');
    } catch {
      /* storage blocked here */
    }
  }

  // ---- settings -> mode ------------------------------------------------------------------------

  function configure() {
    theme = color.makeTheme({ surface: settings.surface, text: settings.text });
    tintVeil();
    let next = 'auto';
    why = null;
    if (!settings.enabled) [next, why] = ['off', 'disabled'];
    else if (site.mode === 'off') [next, why] = ['off', 'site'];
    else if (settings.followSystem && !matchMedia('(prefers-color-scheme: dark)').matches) [next, why] = ['off', 'system'];
    else if (site.mode === 'on') next = 'on';
    mode = next;
    if (isPdf) {
      hideVeil();
      syncPdf();
      return report();
    }
    if (mode === 'off') {
      deactivate();
      hideVeil();
      verdict = null;
      if (why !== 'system') {
        // switched off for good: the next visit must not start with a dark backdrop
        try {
          localStorage.removeItem(HINT_KEY);
        } catch {
          /* storage blocked here */
        }
      }
    } else if (mode === 'on') {
      activate();
    } else if (active) {
      activate(); // already running: pick up a changed theme or engine choice
      judge(true);
    } else if (verdict === 'light' || (!verdict && cached && cached.v === 'light')) {
      activate(); // seen light before: start dark right away, the checks below still run
      judge(true);
    } else {
      hideVeil();
      judge(true);
    }
    syncImages(false);
    report();
  }

  function report() {
    if (!isTop) return;
    const state = { host: topHost, mode, why, active, verdict };
    const key = JSON.stringify(state);
    if (key === lastReport) return;
    lastReport = key;
    D.bridge.status(state);
  }
  const currentState = () => ({ host: topHost, mode, why, active, verdict, engine: kind, stats: kind === 'dynamic' ? engine.stats() : null });

  // ---- wiring ------------------------------------------------------------------------------------

  // The quickest possible hint, before settings arrive: did this origin need us last time?
  try {
    if (localStorage.getItem(HINT_KEY) === 'l') showVeil();
  } catch {
    /* storage blocked here */
  }

  const keys = [S.SETTINGS_KEY, SITE_KEY];
  if (VERDICT_KEY) keys.push(VERDICT_KEY);
  chrome.storage.local.get(keys).then((got) => {
    settings = S.merge(got[S.SETTINGS_KEY]);
    site = got[SITE_KEY] || {};
    cached = (VERDICT_KEY && got[VERDICT_KEY]) || null;
    configure();
  }).catch(() => {});

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local') return;
    let touched = false;
    if (changes[S.SETTINGS_KEY]) {
      settings = S.merge(changes[S.SETTINGS_KEY].newValue);
      touched = true;
    }
    if (changes[SITE_KEY]) {
      site = changes[SITE_KEY].newValue || {};
      touched = true;
    }
    if (touched) configure();
  });

  // Moments worth a look: the body appearing, stylesheets arriving, the page finishing, and
  // anything that smells like a theme switch (attributes changing on <html> or <body>).
  // A theme switch nearly always shows up as a class or attribute on <html> or <body> with a
  // telling name. Anything else changing there (modal-open, scroll states...) is probably
  // noise: still worth a look, but only once in a long while.
  const THEMEISH = /dark|light|night|theme|mode|scheme|black|dim|contrast|invert/i;
  const themeWatch = new MutationObserver((records) => {
    let likely = false;
    for (const r of records) {
      const name = r.attributeName || '';
      const now = r.target.getAttribute(name) || '';
      const was = r.oldValue || '';
      if (name === 'class') {
        const a = new Set(was.split(/\s+/));
        const b = new Set(now.split(/\s+/));
        for (const t of b) if (!a.has(t) && THEMEISH.test(t)) likely = true;
        for (const t of a) if (!b.has(t) && THEMEISH.test(t)) likely = true;
      } else if (name === 'style') {
        likely ||= /background|color/i.test(was + now);
      } else {
        likely ||= THEMEISH.test(name) || THEMEISH.test(was) || THEMEISH.test(now);
      }
    }
    if (likely) {
      expected = true;
      judgeSoon();
    } else if (!judgePending) {
      judgeSoon(Math.max(1000, 10000 - (performance.now() - lastJudge)));
    }
  });
  const watchTheme = () => {
    themeWatch.observe(document.documentElement, { attributes: true, attributeOldValue: true });
    themeWatch.observe(document.body, { attributes: true, attributeOldValue: true });
  };
  const early = new MutationObserver(() => {
    if (!document.body) return;
    early.disconnect();
    watchTheme();
    judge(true);
  });
  if (document.body) watchTheme();
  else early.observe(document, { childList: true, subtree: true });
  document.addEventListener('load', (ev) => {
    if (!ev.target || ev.target.nodeName !== 'LINK') return;
    if (!loaded && !verdict) judge(true);
    liftVeil();
  }, true);
  document.addEventListener('error', (ev) => {
    if (ev.target && ev.target.nodeName === 'LINK') liftVeil();
  }, true);
  document.addEventListener('DOMContentLoaded', () => {
    judge(!verdict);
    liftVeil();
  }, { once: true });
  const onLoad = () => {
    loaded = true;
    judge(!verdict);
    liftVeil();
    setTimeout(() => judge(!verdict), 2000); // apps that paint after load
  };
  if (loaded) onLoad();
  else window.addEventListener('load', onLoad, { once: true });
  matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => configure());
  // Pages change under us without announcing it: a popup's backdrop goes away, an app paints
  // its real (dark or light) face after a splash. So keep looking, cheaply: while we are not
  // styling the page a look costs next to nothing; while we are, judge() rations itself.
  setInterval(() => {
    if (document.visibilityState === 'visible' && mode === 'auto' && !judgePending) judge();
  }, 3000);

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (!msg || !isTop) return false;
    if (msg.type === 'dimsum:state') sendResponse(currentState());
    else if (msg.type === 'dimsum:builds') sendResponse(engine.builds()); // per-stylesheet timings, for debugging
    return false;
  });
})();
