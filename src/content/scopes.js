// Scopes: the document plus every shadow root in it. Everything Dimsum adds to a page is a
// constructed stylesheet adopted into those scopes - no elements, no attributes, no inline
// styles. This file finds the scopes, keeps our sheets adopted (after the page's own, in a
// fixed order) and fans DOM mutations out to whoever is listening.
(() => {
  const D = (globalThis.Dimsum ||= {});

  const ours = new WeakSet(); // every sheet we ever created (weak: unused ones just go away)
  const roots = new Set(); // known shadow roots
  const observers = new Map(); // scope -> MutationObserver
  const providers = []; // (scope) => sheets[], in cascade order
  const scopeListeners = [];
  const mutationListeners = [];
  const dropListeners = [];
  const undefinedHosts = new Set(); // custom elements not upgraded yet
  let running = false;
  let rescanTimer = 0;
  let touched = false;
  let withoutUsDepth = 0;

  // style/legacy/svg attrs for inline colors, src/srcset for images, the rest for stylesheets
  const WATCHED = ['style', 'bgcolor', 'background', 'text', 'link', 'vlink', 'alink', 'color', 'fill', 'stroke', 'src', 'srcset', 'disabled', 'media', 'href', 'rel'];

  function createSheet(cssText = '') {
    const sheet = new CSSStyleSheet({ media: 'screen', baseURL: document.baseURI });
    if (cssText) sheet.replaceSync(cssText);
    ours.add(sheet);
    return sheet;
  }
  // Switched on only while withoutUs is looking: no transition may start then (see there).
  let quiet = null;
  function wanted(scope) {
    quiet ||= createSheet('*,*::before,*::after{transition-duration:0s !important;transition-delay:0s !important}');
    if (!withoutUsDepth) quiet.disabled = true;
    const list = [quiet];
    for (const p of providers) {
      const sheets = p(scope);
      if (sheets) for (const s of sheets) if (s) list.push(s);
    }
    return list;
  }

  // Makes scope.adoptedStyleSheets = [...the page's own, ...ours in order]. Cheap when already so.
  function apply(scope) {
    let current;
    try {
      current = scope.adoptedStyleSheets;
    } catch {
      return;
    }
    const want = running ? wanted(scope) : [];
    const page = [];
    for (const s of current) if (!ours.has(s)) page.push(s);
    let same = current.length === page.length + want.length;
    for (let i = 0; same && i < page.length; i++) same = current[i] === page[i];
    for (let i = 0; same && i < want.length; i++) same = current[page.length + i] === want[i];
    if (same) return;
    try {
      scope.adoptedStyleSheets = page.concat(want);
    } catch {
      /* scope went away */
    }
  }
  const all = () => [document, ...roots];
  const applyAll = () => all().forEach(apply);

  function rootOf(el) {
    if (el.shadowRoot) return el.shadowRoot;
    if (el.localName.includes('-')) {
      try {
        return chrome.dom.openOrClosedShadowRoot(el);
      } catch {
        return null;
      }
    }
    return null;
  }

  function check(el) {
    const root = rootOf(el);
    if (root) addRoot(root);
    else if (el.localName.includes('-') && !el.matches(':defined')) undefinedHosts.add(el);
  }

  // Looks for shadow roots on `node` and everything under it.
  function discover(node) {
    if (node.nodeType === 1) check(node);
    else if (node.nodeType !== 9 && node.nodeType !== 11) return;
    if (!node.firstElementChild) return;
    for (const el of node.querySelectorAll('*')) check(el);
  }

  function addRoot(root) {
    if (roots.has(root)) return;
    roots.add(root);
    observe(root);
    for (const cb of scopeListeners) cb(root);
    apply(root);
    discover(root);
  }

  function observe(scope) {
    if (observers.has(scope)) return;
    const mo = new MutationObserver((records) => {
      touched = true;
      for (const r of records) {
        if (r.type === 'childList') for (const n of r.addedNodes) if (n.nodeType === 1) discover(n);
      }
      for (const cb of mutationListeners) cb(records, scope);
    });
    mo.observe(scope, { subtree: true, childList: true, attributes: true, attributeFilter: WATCHED, characterData: true });
    observers.set(scope, mo);
  }

  // Safety net for things no mutation announces: roots attached to elements already in the
  // page, late custom-element upgrades, and pages that reassign adoptedStyleSheets.
  function rescan() {
    if (!running) return;
    if (undefinedHosts.size) {
      for (const el of [...undefinedHosts]) {
        if (!el.isConnected) undefinedHosts.delete(el);
        else if (el.matches(':defined')) {
          undefinedHosts.delete(el);
          check(el);
        }
      }
    }
    if (touched && document.documentElement) {
      touched = false;
      discover(document.documentElement);
      for (const r of [...roots]) {
        if (!r.host || !r.host.isConnected) {
          roots.delete(r);
          observers.get(r)?.disconnect();
          observers.delete(r);
          for (const cb of dropListeners) cb(r); // everyone must let go of it, or its whole subtree stays alive
        }
      }
    }
    applyAll();
  }

  function start() {
    if (running) return;
    running = true;
    observe(document);
    for (const cb of scopeListeners) cb(document);
    if (document.documentElement) discover(document.documentElement);
    applyAll();
    rescanTimer = setInterval(rescan, 2000);
  }

  function stop() {
    if (!running) return;
    running = false;
    clearInterval(rescanTimer);
    for (const mo of observers.values()) mo.disconnect();
    observers.clear();
    applyAll(); // running is false: strips our sheets everywhere
    roots.clear();
    undefinedHosts.clear();
  }

  // Brings every style in the page up to date, here and now. (Asking for one element's computed
  // style only settles that element; laying the page out settles them all.)
  const flush = () => void (document.documentElement && document.documentElement.offsetWidth);

  // Runs fn - something that changes colors all over the page at once - without any of the
  // page's transitions starting because of it. Colors changing under a page that animates color
  // changes would otherwise fade (some of them, each at its own pace) and the page would be
  // told about transitions it never asked for. Durations are forced to zero for the moment,
  // which leaves transitions that are already running alone; styles are settled before and
  // after, so that the page's own pending changes still animate as it meant them to.
  function quietly(fn) {
    if (withoutUsDepth || !quiet || !running) return fn();
    withoutUsDepth++;
    flush();
    quiet.disabled = false;
    try {
      return fn();
    } finally {
      flush();
      quiet.disabled = true;
      withoutUsDepth--;
    }
  }

  // Runs fn with every sheet of ours switched off, so it sees the page as the site styled it.
  // Switching them off and on changes colors: done quietly (see above), or fn would read the
  // first frame of a fade - our own color.
  function withoutUs(fn) {
    if (withoutUsDepth) return fn();
    const on = [];
    for (const scope of all()) {
      for (const s of scope.adoptedStyleSheets) {
        if (ours.has(s) && !s.disabled && s !== quiet) on.push(s);
      }
    }
    if (!on.length) return fn(); // nothing of ours is styling the page
    return quietly(() => {
      for (const s of on) s.disabled = true;
      try {
        return fn();
      } finally {
        for (const s of on) s.disabled = false;
      }
    });
  }

  D.scopes = {
    start,
    stop,
    all,
    apply,
    applyAll,
    createSheet,
    withoutUs,
    quietly,
    isOurs: (sheet) => ours.has(sheet),
    rootOf, // an element's shadow root, open or closed, or null
    isRunning: () => running,
    addProvider: (fn) => void (providers.includes(fn) || providers.push(fn)),
    onScope: (cb) => void scopeListeners.push(cb),
    onMutations: (cb) => void mutationListeners.push(cb),
    onDrop: (cb) => void dropListeners.push(cb),
  };
})();
