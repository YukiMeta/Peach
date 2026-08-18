/**
 * Static fixture server for Playwright tests — serves hostile-ish test pages
 * and assets on http://localhost:3123 so URL import / export have a real
 * origin to fetch (with PEACH_ALLOW_PRIVATE=1 on the dev server).
 */

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures');
const PORT = 3123;

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
};

// 1x1 transparent PNG
const PNG_1PX = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  'base64',
);

const server = http.createServer((req, res) => {
  const url = new URL(req.url, `http://localhost:${PORT}`);
  let filePath = path.join(ROOT, url.pathname === '/' ? 'index.html' : url.pathname);

  if (req.headers.host?.startsWith('blocked-host.')) {
    res.writeHead(403, { 'content-type': 'text/plain' });
    res.end('blocked');
    return;
  }

  fs.readFile(filePath, (err, data) => {
    if (err) {
      // Assets the fixtures reference that we generate on the fly.
      if (url.pathname === '/pixel.png') {
        res.writeHead(200, { 'content-type': 'image/png' });
        res.end(PNG_1PX);
        return;
      }
      res.writeHead(404, { 'content-type': 'text/plain' });
      res.end('not found: ' + url.pathname);
      return;
    }
    const ext = path.extname(filePath).toLowerCase();
    res.writeHead(200, { 'content-type': MIME[ext] || 'application/octet-stream' });
    res.end(data);
  });
});

server.listen(PORT, () => {
  console.log(`[fixture] listening on http://localhost:${PORT}`);
});
