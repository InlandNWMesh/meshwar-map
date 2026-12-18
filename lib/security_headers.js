'use strict';

// Security response headers (INWW-24 / pen test INWW-32, 2026-12-15). Added after a pen test
// found none were set. One configured helmet middleware for the whole app.
//
// CSP note: the pages use ~86 inline event handlers (onclick/onchange) and inline <script> blocks
// of real app logic, plus inline style= attributes. Removing those is a separate UI refactor
// (tracked on INWW-24); until then script-src and style-src keep 'unsafe-inline'. The CSP still
// blocks framing (clickjacking), object/embed, base-tag hijacking, cross-origin form posts, and
// loading script from any origin other than self + unpkg (Leaflet). Map tiles are img-src only.

const helmet = require('helmet');

// Cloudflare Web Analytics (prod only; Cloudflare auto-injects its beacon on proxied responses).
// Kept on by choice (2026-12-15), so the CSP must allow its script and its reporting endpoint.
// The beacon loads from static.cloudflareinsights.com and POSTs RUM data to cloudflareinsights.com.
const CF_ANALYTICS_SCRIPT = 'https://static.cloudflareinsights.com';
const CF_ANALYTICS_CONNECT = 'https://cloudflareinsights.com';

// Tile/basemap hosts the map draws from (img-src). {s} subdomains need a wildcard.
const TILE_HOSTS = [
  'https://*.basemaps.cartocdn.com',        // Carto dark_all basemap
  'https://tile.openstreetmap.org',
  'https://*.tile.openstreetmap.org',
  'https://*.tile.opentopomap.org',
  'https://unpkg.com',                      // Leaflet marker images referenced from its CSS
];

function securityHeaders() {
  return helmet({
    contentSecurityPolicy: {
      useDefaults: false,
      directives: {
        defaultSrc: ["'self'"],
        // 'unsafe-inline' is interim — see the note above (INWW-24).
        scriptSrc: ["'self'", "'unsafe-inline'", 'https://unpkg.com', CF_ANALYTICS_SCRIPT],
        styleSrc: ["'self'", "'unsafe-inline'", 'https://unpkg.com'],
        imgSrc: ["'self'", 'data:', 'blob:', ...TILE_HOSTS],
        // app.js fetches only same-origin /api/*; the extra host is the CF analytics beacon's report endpoint.
        connectSrc: ["'self'", CF_ANALYTICS_CONNECT],
        fontSrc: ["'self'", 'data:'],
        objectSrc: ["'none'"],
        baseUri: ["'self'"],
        formAction: ["'self'"],
        // The community website (inlandnwmesh.org) embeds this map at /wardrive; allow it plus
        // same-origin, block everything else (clickjacking). This governs framing instead of
        // X-Frame-Options, which is disabled below.
        frameAncestors: ["'self'", 'https://inlandnwmesh.org', 'https://www.inlandnwmesh.org'],
        upgradeInsecureRequests: [],
      },
    },
    // TLS is terminated at the edge (Cloudflare on prod, Caddy on wardrive-dev); the header still
    // reaches the browser. 180 days, this host only (no subdomains under it), no preload.
    hsts: { maxAge: 15552000, includeSubDomains: false, preload: false },
    referrerPolicy: { policy: 'strict-origin-when-cross-origin' },
    // Disabled on purpose: X-Frame-Options can't allow a cross-origin embedder, and a DENY/
    // SAMEORIGIN header would override CSP frame-ancestors and block the community-site embed.
    // frame-ancestors (above) is the clickjacking guard.
    xFrameOptions: false,
    // helmet also sets X-Content-Type-Options: nosniff and removes X-Powered-By.
    // Turn off headers that don't apply to this app.
    crossOriginEmbedderPolicy: false,       // would break cross-origin tile images
    crossOriginResourcePolicy: false,       // CoreScope reads our public API cross-origin
    originAgentCluster: false,
  });
}

module.exports = { securityHeaders, TILE_HOSTS };
