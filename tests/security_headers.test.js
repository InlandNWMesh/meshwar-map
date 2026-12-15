'use strict';

const express = require('express');
const request = require('supertest');
const { securityHeaders } = require('../lib/security_headers');

function app() {
  const a = express();
  a.disable('x-powered-by');
  a.use(securityHeaders());
  a.get('/', (req, res) => res.send('ok'));
  return a;
}

test('sets the core security headers', async () => {
  const res = await request(app()).get('/');
  expect(res.headers['content-security-policy']).toBeTruthy();
  expect(res.headers['x-frame-options']).toBe('DENY');
  expect(res.headers['x-content-type-options']).toBe('nosniff');
  expect(res.headers['referrer-policy']).toBe('strict-origin-when-cross-origin');
  expect(res.headers['strict-transport-security']).toMatch(/max-age=\d+/);
  expect(res.headers['x-powered-by']).toBeUndefined();
});

test('CSP allows the map resources it must, and blocks framing', async () => {
  const res = await request(app()).get('/');
  const csp = res.headers['content-security-policy'];
  expect(csp).toMatch(/script-src[^;]*https:\/\/unpkg\.com/);
  expect(csp).toMatch(/img-src[^;]*basemaps\.cartocdn\.com/);
  expect(csp).toMatch(/img-src[^;]*tile\.openstreetmap\.org/);
  expect(csp).toMatch(/frame-ancestors 'none'/);
  expect(csp).toMatch(/object-src 'none'/);
  expect(csp).toMatch(/base-uri 'self'/);
  // connect-src must NOT be wide open
  expect(csp).toMatch(/connect-src 'self'/);
});

test('CSP allows the Cloudflare analytics beacon (kept on) but nothing wider', async () => {
  const res = await request(app()).get('/');
  const csp = res.headers['content-security-policy'];
  expect(csp).toMatch(/script-src[^;]*https:\/\/static\.cloudflareinsights\.com/);
  expect(csp).toMatch(/connect-src[^;]*https:\/\/cloudflareinsights\.com/);
  // the beacon host must not leak into other directives
  expect(csp).not.toMatch(/default-src[^;]*cloudflareinsights/);
});
