// Static file serving for the built SPA (web/dist) with SPA fallback.

import { createReadStream, statSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { extname, resolve, sep } from 'node:path';
import { SECURITY_HEADERS, sendError } from './http-utils.ts';

const MIME_TYPES: Readonly<Record<string, string>> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.txt': 'text/plain; charset=utf-8',
};

const IMMUTABLE = 'public, max-age=31536000, immutable';
const NO_CACHE = 'no-cache';

export function mimeTypeFor(filePath: string): string {
  return MIME_TYPES[extname(filePath).toLowerCase()] ?? 'application/octet-stream';
}

function isInside(root: string, candidate: string): boolean {
  return candidate === root || candidate.startsWith(root + sep);
}

function decodePath(pathname: string): string | null {
  try {
    return decodeURIComponent(pathname);
  } catch {
    return null;
  }
}

function sendFile(
  req: IncomingMessage,
  res: ServerResponse,
  filePath: string,
  cacheControl: string,
): boolean {
  let stats;
  try {
    stats = statSync(filePath);
  } catch {
    return false;
  }
  if (!stats.isFile()) return false;

  res.writeHead(200, {
    ...SECURITY_HEADERS,
    'Content-Type': mimeTypeFor(filePath),
    'Content-Length': String(stats.size),
    'Cache-Control': cacheControl,
    'Last-Modified': stats.mtime.toUTCString(),
  });
  if (req.method === 'HEAD') {
    res.end();
    return true;
  }
  const stream = createReadStream(filePath);
  stream.on('error', () => {
    res.destroy();
  });
  stream.pipe(res);
  return true;
}

export interface StaticHandler {
  /** Serve the request when it maps to the static directory; returns false otherwise. */
  handle(req: IncomingMessage, res: ServerResponse, pathname: string): boolean;
}

export function createStaticHandler(rootDir: string): StaticHandler {
  const root = resolve(rootDir);
  return {
    handle(req: IncomingMessage, res: ServerResponse, pathname: string): boolean {
      const decoded = decodePath(pathname);
      if (decoded === null) {
        sendError(res, 400, 'Ruta no válida');
        return true;
      }
      if (decoded.includes('\0')) {
        sendError(res, 404, 'No encontrado');
        return true;
      }

      const candidate = resolve(root, '.' + decoded);
      if (!isInside(root, candidate)) {
        sendError(res, 404, 'No encontrado');
        return true;
      }

      const isAsset = decoded.startsWith('/assets/');
      if (sendFile(req, res, candidate, isAsset ? IMMUTABLE : NO_CACHE)) return true;

      // A missing asset or file with an extension is a real 404 (never HTML for a .js URL);
      // any other path falls back to the SPA entry point.
      if (isAsset || extname(decoded) !== '') {
        sendError(res, 404, 'No encontrado');
        return true;
      }
      if (sendFile(req, res, resolve(root, 'index.html'), NO_CACHE)) return true;

      sendError(res, 404, 'No encontrado');
      return true;
    },
  };
}
