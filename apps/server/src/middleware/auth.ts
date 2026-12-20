import type { RequestHandler } from 'express';
import { verifyToken, type AuthUser, type UserRole } from '../services/authService.js';

declare global {
  namespace Express {
    interface Request {
      user?: AuthUser;
    }
  }
}

function extractToken(req: { headers: { authorization?: string; cookie?: string } }): string | null {
  const header = req.headers.authorization;
  if (header) {
    const [scheme, token] = header.split(' ');
    if (scheme === 'Bearer' && token) return token;
  }
  const cookieHeader = req.headers.cookie;
  if (cookieHeader) {
    for (const part of cookieHeader.split(';')) {
      const [k, ...rest] = part.trim().split('=');
      if (k === 'kb_token') {
        try {
          const val = decodeURIComponent(rest.join('='));
          if (val) return val;
        } catch {
          return null;
        }
      }
    }
  }
  return null;
}

/** Rejects requests without a valid Bearer token or `kb_token` cookie (401). */
export function requireAuth(jwtSecret: string): RequestHandler {
  return (req, res, next) => {
    const token = extractToken(req);
    if (!token) {
      res.status(401).json({ error: 'Authentication required' });
      return;
    }
    try {
      req.user = verifyToken(token, jwtSecret);
      next();
    } catch {
      res.status(401).json({ error: 'Invalid or expired token' });
    }
  };
}

/** Attaches `req.user` when a valid token is present, otherwise proceeds unauthenticated. */
export function optionalAuth(jwtSecret: string): RequestHandler {
  return (req, _res, next) => {
    const token = extractToken(req);
    if (token) {
      try {
        req.user = verifyToken(token, jwtSecret);
      } catch {
        // Ignore invalid optional token
      }
    }
    next();
  };
}

/** Enforces that `req.user` is present (401) and holds the required role (403). */
export function requireRole(role: UserRole): RequestHandler {
  return (req, res, next) => {
    if (!req.user) {
      res.status(401).json({ error: 'Authentication required' });
      return;
    }
    if (req.user.role !== role) {
      res.status(403).json({ error: 'Forbidden' });
      return;
    }
    next();
  };
}
