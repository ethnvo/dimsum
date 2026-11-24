import test from 'node:test';
import assert from 'node:assert/strict';
import '../../src/shared/netguard.js';

const { netguard } = globalThis.Dimsum;

test('recognises addresses that only exist inside a private network', () => {
  for (const h of ['localhost', 'app.localhost', '127.0.0.1', '127.9.9.9', '10.0.0.5', '172.16.0.1', '172.31.255.255', '192.168.1.1', '169.254.10.10', '[::1]', '[fd00::1]', '[fe80::1]', 'printer.local', 'wiki.internal', 'nas.lan', 'router.home.arpa', 'intranet', '0.0.0.0']) {
    assert.equal(netguard.isPrivateHost(h), true, h);
  }
  for (const h of ['example.com', 'cdn.example.co.uk', '8.8.8.8', '172.32.0.1', '172.15.0.1', '192.169.1.1', '11.0.0.1', '[2606:4700::1111]', 'localhost.example.com']) {
    assert.equal(netguard.isPrivateHost(h), false, h);
  }
});

test('a public page may not make the worker fetch from a private network; anything else may', () => {
  const ok = (page, target) => netguard.mayFetch(page, target);
  assert.equal(ok('https://evil.example/page', 'http://192.168.1.1/admin.css'), false);
  assert.equal(ok('https://evil.example/page', 'http://intranet/app.css'), false);
  assert.equal(ok('https://evil.example/page', 'http://localhost:3000/dev.css'), false);
  assert.equal(ok('https://site.example/', 'https://cdn.example.net/site.css'), true);
  assert.equal(ok('http://localhost:5173/', 'http://localhost:3000/dev.css'), true, 'local development: private page, private target');
  assert.equal(ok('http://app.localhost:8080/', 'http://cdn.localhost:8080/x.css'), true);
  assert.equal(ok('http://192.168.1.20/', 'https://fonts.example.com/f.css'), true);
});

test('only http(s) targets, and unparseable input is refused', () => {
  assert.equal(netguard.mayFetch('https://a.example/', 'file:///etc/passwd'), false);
  assert.equal(netguard.mayFetch('https://a.example/', 'chrome-extension://abc/x.css'), false);
  assert.equal(netguard.mayFetch('https://a.example/', 'not a url'), false);
  assert.equal(netguard.mayFetch(undefined, 'https://cdn.example.net/site.css'), false);
});
