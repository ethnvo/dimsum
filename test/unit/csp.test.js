import test from 'node:test';
import assert from 'node:assert/strict';
import '../../src/shared/csp.js';

const { allowsDataImages } = globalThis.Dimsum.csp;

test('no policy at all allows data: images', () => {
  assert.equal(allowsDataImages([]), true);
  assert.equal(allowsDataImages(['']), true);
});

test('a policy that says nothing about images or defaults allows them', () => {
  assert.equal(allowsDataImages(["script-src 'self'; object-src 'none'"]), true);
  assert.equal(allowsDataImages(['upgrade-insecure-requests']), true);
});

test('img-src decides, and has to name data: itself', () => {
  assert.equal(allowsDataImages(["img-src 'self' data: https:"]), true);
  assert.equal(allowsDataImages(["img-src 'self' DATA:"]), true);
  assert.equal(allowsDataImages(["img-src 'self' https:"]), false);
  assert.equal(allowsDataImages(['img-src *']), false, 'the wildcard does not cover data:');
  assert.equal(allowsDataImages(["img-src 'none'"]), false);
  assert.equal(allowsDataImages(['img-src https://data.example.com']), false, 'a host that merely contains the word');
});

test('default-src stands in when there is no img-src, and only then', () => {
  assert.equal(allowsDataImages(["default-src 'self'"]), false);
  assert.equal(allowsDataImages(["default-src 'self' data:"]), true);
  assert.equal(allowsDataImages(["default-src 'none'; img-src data: 'self'"]), true);
  assert.equal(allowsDataImages(["default-src data:; img-src 'self'"]), false);
});

test('every policy has to agree: several headers, or several in one header', () => {
  assert.equal(allowsDataImages(["img-src 'self' data:", "img-src 'self'"]), false);
  assert.equal(allowsDataImages(["img-src data:, default-src 'self'"]), false);
  assert.equal(allowsDataImages(["img-src data:, script-src 'self'"]), true);
});

test('directive names are case-insensitive and only the first of a kind counts', () => {
  assert.equal(allowsDataImages(["IMG-SRC 'self'"]), false);
  assert.equal(allowsDataImages(["img-src 'self'; img-src data:"]), false);
});
