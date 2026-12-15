'use strict';

// The files a browser may fetch, and nothing else. Until 2026-12-15 the server served its whole
// folder, which on vps004 included the database backups (backups/*.sql.gz), the source code and the
// local docker-compose.yml. Serve an allowlist instead: a new public file must be added here.

const path = require('path');
const express = require('express');

const PAGES = ['index', 'admin', 'invite', 'leaderboard'];
const DIRS = ['css', 'js', 'data'];

function mount(app, root, { maxAge = '5m' } = {}) {
  for (const dir of DIRS) {
    app.use('/' + dir, express.static(path.join(root, dir), { maxAge, dotfiles: 'ignore', index: false }));
  }
  for (const page of PAGES) {
    const file = path.join(root, page + '.html');
    const routes = page === 'index' ? ['/', '/index.html'] : ['/' + page, '/' + page + '.html'];
    app.get(routes, (req, res) => res.sendFile(file, { maxAge }));
  }
}

module.exports = { mount, PAGES, DIRS };
