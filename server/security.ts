/**
 * Local-only access control.
 *
 * Vactory can start Claude Code with the person's credentials, so any web page
 * open in their browser must not be able to drive it.
 *  - Host header must be 127.0.0.1/localhost on our port (blocks DNS rebinding).
 *  - Origin, when present, must be our own origin (blocks cross-site requests).
 *  - Every API call and the WebSocket need a per-launch random token that is
 *    only delivered inside our own HTML (unreadable cross-origin).
 *  - The page may not be framed (blocks clickjacking of Allow buttons).
 */
import type { IncomingMessage } from 'node:http';
import { timingSafeEqual } from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';

export function allowedHosts(port: number) {
  return new Set([`127.0.0.1:${port}`, `localhost:${port}`]);
}
export function allowedOrigins(port: number) {
  return new Set([`http://127.0.0.1:${port}`, `http://localhost:${port}`]);
}

export function tokenMatches(expected: string, provided: unknown): boolean {
  if (typeof provided !== 'string') return false;
  const a = Buffer.from(expected);
  const b = Buffer.from(provided);
  return a.length === b.length && timingSafeEqual(a, b);
}

export function checkUpgrade(req: IncomingMessage, port: number, token: string): boolean {
  const url = new URL(req.url ?? '/', 'http://localhost');
  return (
    allowedHosts(port).has(req.headers.host ?? '') &&
    allowedOrigins(port).has(req.headers.origin ?? '') && // browsers always send Origin on WebSocket upgrades
    tokenMatches(token, url.searchParams.get('token'))
  );
}

/** Applies to every request, including the HTML shell and Vite's dev assets. */
export function hostGuard(port: number) {
  const hosts = allowedHosts(port);
  const origins = allowedOrigins(port);
  return (req: Request, res: Response, next: NextFunction) => {
    if (!hosts.has(req.headers.host ?? '')) return res.status(403).type('text').send('Forbidden host');
    const origin = req.headers.origin;
    if (origin && !origins.has(origin)) return res.status(403).type('text').send('Forbidden origin');
    const site = req.headers['sec-fetch-site'];
    if (site && site !== 'same-origin' && site !== 'none' && req.method !== 'GET') {
      return res.status(403).type('text').send('Forbidden cross-site request');
    }
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
    next();
  };
}

/** API calls must carry the launch token in a custom header (which also forces CORS preflight cross-origin). */
export function apiGuard(token: string) {
  return (req: Request, res: Response, next: NextFunction) => {
    if (!tokenMatches(token, req.headers['x-factory-token'])) {
      return res.status(401).json({ error: 'Vactory was restarted or the request is not from Vactory. Reload the page.' });
    }
    next();
  };
}

/** Scripts must come from our origin or carry the per-launch nonce (Vite's dev preamble does). */
export function contentSecurityPolicy(port: number, nonce: string) {
  const ws = `ws://127.0.0.1:${port} ws://localhost:${port}`;
  return [
    "default-src 'self'",
    `script-src 'self' 'nonce-${nonce}'`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data:",
    "font-src 'self' data:",
    `connect-src 'self' ${ws}`,
    "object-src 'none'",
    "base-uri 'none'",
    "frame-ancestors 'none'",
    "form-action 'none'",
  ].join('; ');
}
