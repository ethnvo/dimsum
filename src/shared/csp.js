// Reads Content-Security-Policy headers for the one thing Dimsum needs to know: may this page
// load images from data: urls? (The filter that dims the white of a picture but keeps its
// colors is an svg in a data: url, and a page's policy treats that as an image. Where the
// policy says no, trying anyway would do nothing except report a violation to the site.)
(() => {
  const D = (globalThis.Dimsum ||= {});

  // `headers`: the values of every Content-Security-Policy (and -Report-Only) header or meta
  // tag that applies. One header may hold several policies, separated by commas; every one
  // of them has to agree.
  function allowsDataImages(headers) {
    for (const header of headers) {
      for (const policy of String(header || '').split(',')) {
        let img = null;
        let fallback = null;
        for (const directive of policy.split(';')) {
          const parts = directive.trim().split(/\s+/);
          const name = parts[0].toLowerCase();
          // (a directive given twice: the first one counts)
          if (name === 'img-src') img ||= parts.slice(1);
          else if (name === 'default-src') fallback ||= parts.slice(1);
        }
        const sources = img || fallback;
        // the wildcard * does not cover data: - it has to be named
        if (sources && !sources.some((s) => s.toLowerCase() === 'data:')) return false;
      }
    }
    return true;
  }

  D.csp = { allowsDataImages };
})();
