'use strict';
// The app page with a short fingerprint of each script's and style's contents after its address (?v=...).
// A browser keeps a fingerprinted file for a year and never asks for it again, so a return visit loads the
// app without re-checking some thirty files, and the page still loads during a server restart. The page
// itself is checked every time, and a changed file gets a new fingerprint, so an update still lands at once.
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const YEAR = 'public, max-age=31536000, immutable';
// the addresses the page loads, as written in it: /js/x.js, /shared/x.js, /addon/x.js and /css/x.css
const REF = /(<(?:script|link)\b[^>]*?\b(?:src|href)=")(\/(?:js|shared|addon|css)\/[a-z0-9-]+\.(?:js|css))(")/gi;

/**
 * roots maps each address prefix to its folder: { '/js/': dir, '/shared/': dir, '/addon/': dir, '/css/': dir }.
 * page() gives the app page with fingerprints; tag(req, res) marks a fingerprinted file as kept for a year.
 */
function createAssets({ pageFile, roots }) {
  const seen = new Map(); // file -> { key, hash }, worked out again only when the file changes
  const fileFor = (url) => {
    for (const [prefix, dir] of Object.entries(roots)) {
      if (dir && url.startsWith(prefix)) return path.join(dir, url.slice(prefix.length));
    }
    return null;
  };
  function fingerprint(url) {
    const file = fileFor(url);
    if (!file) return null;
    let st;
    try { st = fs.statSync(file); } catch { return null; }
    const key = st.mtimeMs + ':' + st.size;
    const had = seen.get(file);
    if (had && had.key === key) return had.hash;
    const hash = crypto.createHash('sha256').update(fs.readFileSync(file)).digest('base64url').slice(0, 10);
    seen.set(file, { key, hash });
    return hash;
  }
  let cached = null;
  function page() {
    const html = fs.readFileSync(pageFile, 'utf8');
    const out = html.replace(REF, (all, a, url, b) => { const v = fingerprint(url); return v ? `${a}${url}?v=${v}${b}` : all; });
    if (!cached || cached.out !== out) cached = { out, etag: `"${crypto.createHash('sha1').update(out).digest('base64url')}"` };
    return cached;
  }
  /** Serves the app page: checked on every visit, with a 304 when nothing changed. */
  function serve(req, res) {
    const p = page();
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('ETag', p.etag);
    if (req.headers['if-none-match'] === p.etag) { res.statusCode = 304; return res.end(); }
    res.end(req.method === 'HEAD' ? undefined : p.out);
  }
  /** A file asked for with its fingerprint is kept for a year; one asked for without it is checked each time. */
  const cacheFor = (req) => {
    const url = String(req.originalUrl || req.url || ''); // the full address, also inside a mounted folder
    const q = url.indexOf('?');
    return q > 0 && /(^|&)v=[\w-]+/.test(url.slice(q + 1)) && fileFor(url.slice(0, q)) ? YEAR : 'no-cache';
  };
  return { page, serve, cacheFor, fingerprint };
}

module.exports = { createAssets, YEAR };
