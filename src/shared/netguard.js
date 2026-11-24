// Which addresses the background worker may fetch on a page's behalf. The worker is not
// bound by the page's same-origin rules, so it must not become a way for a public web page
// to read things that only exist inside the user's own network.
(() => {
  const D = (globalThis.Dimsum ||= {});

  function isPrivateHost(hostname) {
    const h = String(hostname || '').toLowerCase().replace(/\.$/, '');
    if (!h) return true;
    if (h[0] === '[') {
      const v6 = h.slice(1, -1);
      return v6 === '::1' || v6 === '::' || /^f[cd]/.test(v6) || /^fe[89ab]/.test(v6);
    }
    const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(h);
    if (v4) {
      const [a, b] = [Number(v4[1]), Number(v4[2])];
      return a === 10 || a === 127 || a === 0 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254);
    }
    if (h === 'localhost' || h.endsWith('.localhost')) return true;
    if (/\.(local|internal|lan|intranet|corp|home\.arpa)$/.test(h)) return true;
    return !h.includes('.'); // a bare machine name
  }

  // May the worker fetch `target` for the page at `page`? Public pages get public targets only;
  // a page that is itself on the private network (local development) may fetch anything.
  function mayFetch(page, target) {
    let t;
    let p;
    try {
      t = new URL(target);
      p = new URL(page);
    } catch {
      return false;
    }
    if (t.protocol !== 'http:' && t.protocol !== 'https:') return false;
    return !isPrivateHost(t.hostname) || isPrivateHost(p.hostname) || p.protocol === 'file:';
  }

  D.netguard = { isPrivateHost, mayFetch };
})();
