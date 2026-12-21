import crypto from 'node:crypto';
import { Router, type Response } from 'express';
import type { Pool } from 'pg';
import { z } from 'zod';
import { asyncHandler } from '../middleware/asyncHandler.js';
import { requireAuth } from '../middleware/auth.js';
import { hashPassword, signToken, verifyPassword, type AuthUser } from '../services/authService.js';

const signupSchema = z.object({
  email: z.string().email().max(255),
  password: z.string().min(6).max(128),
  name: z.string().trim().min(1).max(80),
});

const loginSchema = z.object({
  email: z.string().email(),
  password: z.string().min(1),
});

function authCookieOptions(cookieSecure: boolean) {
  return {
    httpOnly: true,
    sameSite: 'lax' as const,
    secure: cookieSecure,
    path: '/',
  };
}

function setAuthCookie(res: Response, token: string, cookieSecure: boolean): void {
  res.cookie('kb_token', token, {
    ...authCookieOptions(cookieSecure),
    maxAge: 7 * 24 * 60 * 60 * 1000,
  });
}

function sendAuthSession(res: Response, user: AuthUser, jwtSecret: string, cookieSecure: boolean, status = 200): void {
  const token = signToken(user, jwtSecret);
  setAuthCookie(res, token, cookieSecure);
  res.status(status).json({ token, user });
}

/** Creates the `/api/auth` router for signup, login, demo-fan, logout, and session lookup. */
export function createAuthRouter(pool: Pool, jwtSecret: string, cookieSecure?: boolean): Router {
  const router = Router();
  const isCookieSecure =
    cookieSecure ?? (process.env.NODE_ENV === 'production' && process.env.COOKIE_SECURE !== 'false');

  router.post(
    '/signup',
    asyncHandler(async (req, res) => {
      const parsed = signupSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Invalid signup payload', details: parsed.error.flatten() });
        return;
      }
      const email = parsed.data.email.toLowerCase();
      const id = crypto.randomUUID();
      const passwordHash = await hashPassword(parsed.data.password);

      try {
        await pool.query(
          `INSERT INTO users (id, email, password_hash, name, role) VALUES ($1, $2, $3, $4, 'fan')`,
          [id, email, passwordHash, parsed.data.name]
        );
        const user: AuthUser = { id, email, name: parsed.data.name, role: 'fan' };
        sendAuthSession(res, user, jwtSecret, isCookieSecure, 201);
      } catch (err: unknown) {
        const code = (err as { code?: string })?.code;
        if (code === '23505') {
          res.status(409).json({ error: 'Email already registered' });
          return;
        }
        throw err;
      }
    })
  );

  router.post(
    '/login',
    asyncHandler(async (req, res) => {
      const parsed = loginSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Invalid login payload' });
        return;
      }
      const email = parsed.data.email.toLowerCase();
      const result = await pool.query(
        `SELECT id, email, password_hash, name, role FROM users WHERE email = $1`,
        [email]
      );
      const row = result.rows[0];
      if (!row || !(await verifyPassword(parsed.data.password, row.password_hash))) {
        res.status(401).json({ error: 'Invalid email or password' });
        return;
      }
      const user: AuthUser = { id: row.id, email: row.email, name: row.name, role: row.role };
      sendAuthSession(res, user, jwtSecret, isCookieSecure);
    })
  );

  router.post(
    '/demo-fan',
    asyncHandler(async (_req, res) => {
      const result = await pool.query(
        `SELECT id, email, name, role FROM users WHERE email = 'fan@krikbuzz.local' LIMIT 1`
      );
      const row = result.rows[0];
      if (!row) {
        res.status(404).json({ error: 'Demo fan account unavailable' });
        return;
      }
      const user: AuthUser = { id: row.id, email: row.email, name: row.name, role: row.role };
      sendAuthSession(res, user, jwtSecret, isCookieSecure);
    })
  );

  router.post('/logout', (_req, res) => {
    res.clearCookie('kb_token', authCookieOptions(isCookieSecure));
    res.json({ ok: true });
  });

  router.get('/me', requireAuth(jwtSecret), (req, res) => {
    res.json({ user: req.user });
  });

  return router;
}
