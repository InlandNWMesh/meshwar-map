'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const express = require('express');
const request = require('supertest');
const { mount } = require('../lib/public_files');

// A fake deploy folder holding the kind of files that used to leak.
let root, app;
beforeAll(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'wd-public-'));
  const put = (f, body = f) => {
    fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true });
    fs.writeFileSync(path.join(root, f), body);
  };
  for (const f of ['index.html', 'admin.html', 'invite.html', 'leaderboard.html', 'index-old.html',
    'css/style.css', 'js/app.js', 'data/population-geohash7.json', 'js/.secret',
    'backups/wardrive_20261215_154832.sql.gz', 'wardrive_20260516_133032.sql.gz', 'server.js',
    'routes/auth.js', 'lib/db.js', 'package.json', 'docker-compose.yml',
    'docker-compose.yml.bak-20261214-ntfy', 'deploy.sh', '.env', 'db/migrations/001.sql']) put(f);
  app = express();
  mount(app, root);
});
afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

test.each([
  ['/', 'index.html'], ['/index.html', 'index.html'], ['/admin', 'admin.html'],
  ['/admin.html', 'admin.html'], ['/leaderboard', 'leaderboard.html'], ['/invite.html', 'invite.html'],
  ['/css/style.css', 'css/style.css'], ['/js/app.js', 'js/app.js'],
  ['/data/population-geohash7.json', 'data/population-geohash7.json'],
])('serves %s', async (url, body) => {
  const res = await request(app).get(url).buffer(true).parse((r, cb) => {
    let d = ''; r.on('data', (c) => { d += c; }); r.on('end', () => cb(null, d));
  });
  expect(res.status).toBe(200);
  expect(res.body).toBe(body);
});

test.each([
  '/backups/wardrive_20261215_154832.sql.gz', '/wardrive_20260516_133032.sql.gz', '/server.js',
  '/routes/auth.js', '/lib/db.js', '/package.json', '/docker-compose.yml',
  '/docker-compose.yml.bak-20261214-ntfy', '/deploy.sh', '/.env', '/db/migrations/001.sql',
  '/index-old.html', '/js/.secret', '/js/', '/js/../server.js', '/css/..%2fserver.js',
  '/%2e%2e/server.js',
])('does not serve %s', async (url) => {
  const res = await request(app).get(url);
  expect(res.status).toBe(404);
});
