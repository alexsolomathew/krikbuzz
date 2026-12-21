import express from 'express';
import jwt from 'jsonwebtoken';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createPool } from '../src/db/pool.js';
import { runMigrationsAndSeed } from '../src/db/migrate.js';
import { createAuthRouter } from '../src/routes/auth.js';
import { optionalAuth, requireAuth, requireRole } from '../src/middleware/auth.js';
import { hashPassword, signToken, verifyPassword, verifyToken } from '../src/services/authService.js';

const dbUrl = process.env.DATABASE_URL ?? 'postgres://krikbuzz:krikbuzz@localhost:5432/krikbuzz';
const SECRET = 'test-secret-123456';

describe('Auth service helpers', () => {
  it('hashes and verifies passwords with per-password salt', async () => {
    const hashA = await hashPassword('Secret123!');
    const hashB = await hashPassword('Secret123!');
    expect(hashA).not.toBe(hashB);
    expect(await verifyPassword('Secret123!', hashA)).toBe(true);
    expect(await verifyPassword('WrongPass!', hashA)).toBe(false);
    expect(await verifyPassword('Secret123!', 'malformed')).toBe(false);
  });

  it('signs and verifies JWT payloads', () => {
    const token = signToken(
      { id: 'u-1', email: 'admin@example.com', name: 'Admin', role: 'admin' },
      SECRET
    );
    const decoded = verifyToken(token, SECRET);
    expect(decoded).toEqual({
      id: 'u-1',
      email: 'admin@example.com',
      name: 'Admin',
      role: 'admin',
    });
    expect(() => verifyToken(token, 'wrong-secret')).toThrow();

    const badRoleToken = jwt.sign(
      { sub: 'u-2', email: 'x@example.com', name: 'X', role: 'superadmin' },
      SECRET,
      { algorithm: 'HS256' }
    );
    expect(() => verifyToken(badRoleToken, SECRET)).toThrow(/Invalid token payload/);

    const missingSub = jwt.sign({ email: 'x@example.com', name: 'X', role: 'fan' }, SECRET, {
      algorithm: 'HS256',
    });
    expect(() => verifyToken(missingSub, SECRET)).toThrow(/Invalid token payload/);
  });
});

describe('Auth routes and RBAC', () => {
  const pool = createPool(dbUrl);
  const app = express();
  app.use(express.json());
  app.use('/api/auth', createAuthRouter(pool, SECRET));
  app.get('/api/admin-check', requireAuth(SECRET), requireRole('admin'), (_req, res) => {
    res.json({ ok: true });
  });
  app.get('/api/role-only', requireRole('admin'), (_req, res) => {
    res.json({ ok: true });
  });
  app.get('/api/optional-check', optionalAuth(SECRET), (req, res) => {
    res.json({ user: req.user ?? null });
  });

  beforeAll(async () => {
    await runMigrationsAndSeed(pool);
  });

  afterAll(async () => {
    await pool.query(`DELETE FROM users WHERE email LIKE 'test-%@example.com'`);
    await pool.end();
  });

  it('signs up a fan (ignoring elevated role in body), logs in, and enforces admin role', async () => {
    const email = `test-${Date.now()}@example.com`;
    const signup = await request(app)
      .post('/api/auth/signup')
      .send({ email, password: 'Password123!', name: 'Virat Fan', role: 'admin' });

    expect(signup.status).toBe(201);
    expect(signup.body.token).toBeTypeOf('string');
    expect(signup.body.user.role).toBe('fan');

    const login = await request(app)
      .post('/api/auth/login')
      .send({ email, password: 'Password123!' });
    expect(login.status).toBe(200);
    expect(login.body.token).toBeTypeOf('string');

    const unauth = await request(app).get('/api/admin-check');
    expect(unauth.status).toBe(401);

    const forbidden = await request(app)
      .get('/api/admin-check')
      .set('Authorization', `Bearer ${login.body.token}`);
    expect(forbidden.status).toBe(403);
  });

  it('rejects duplicate email on signup with 409 and invalid payload with 400', async () => {
    const email = `test-dup-${Date.now()}@example.com`;
    const first = await request(app)
      .post('/api/auth/signup')
      .send({ email: email.toUpperCase(), password: 'Password123!', name: 'Dup Fan' });
    expect(first.status).toBe(201);
    expect(first.body.user.email).toBe(email);

    const duplicate = await request(app)
      .post('/api/auth/signup')
      .send({ email, password: 'Password123!', name: 'Dup Fan' });
    expect(duplicate.status).toBe(409);

    const invalid = await request(app)
      .post('/api/auth/signup')
      .send({ email: 'not-an-email', password: '123', name: '' });
    expect(invalid.status).toBe(400);
  });

  it('rejects invalid credentials on login and invalid tokens on requireAuth', async () => {
    const badLogin = await request(app)
      .post('/api/auth/login')
      .send({ email: 'nonexistent@example.com', password: 'Password123!' });
    expect(badLogin.status).toBe(401);

    const invalidPayload = await request(app)
      .post('/api/auth/login')
      .send({ email: 'bad', password: '' });
    expect(invalidPayload.status).toBe(400);

    const badToken = await request(app)
      .get('/api/auth/me')
      .set('Authorization', 'Bearer not.a.jwt');
    expect(badToken.status).toBe(401);
  });

  it('supports demo-fan login, cookie auth on /me, and logout', async () => {
    const demo = await request(app).post('/api/auth/demo-fan');
    expect(demo.status).toBe(200);
    expect(demo.body.user.email).toBe('fan@krikbuzz.local');
    expect(demo.body.user.role).toBe('fan');
    const cookies = demo.headers['set-cookie'];
    expect(cookies).toBeDefined();

    const meCookie = await request(app)
      .get('/api/auth/me')
      .set('Cookie', cookies);
    expect(meCookie.status).toBe(200);
    expect(meCookie.body.user.email).toBe('fan@krikbuzz.local');

    const logout = await request(app).post('/api/auth/logout');
    expect(logout.status).toBe(200);
    expect(logout.body).toEqual({ ok: true });
    expect(String(logout.headers['set-cookie'])).toContain('kb_token=;');
  });

  it('handles optionalAuth and admin role authorization', async () => {
    const anon = await request(app).get('/api/optional-check');
    expect(anon.status).toBe(200);
    expect(anon.body.user).toBeNull();

    const badOpt = await request(app)
      .get('/api/optional-check')
      .set('Authorization', 'Bearer invalid-token');
    expect(badOpt.status).toBe(200);
    expect(badOpt.body.user).toBeNull();

    const adminToken = signToken(
      { id: 'admin-1', email: 'admin@krikbuzz.local', name: 'Match Admin', role: 'admin' },
      SECRET
    );
    const optAdmin = await request(app)
      .get('/api/optional-check')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(optAdmin.status).toBe(200);
    expect(optAdmin.body.user.role).toBe('admin');

    const adminOk = await request(app)
      .get('/api/admin-check')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(adminOk.status).toBe(200);
    expect(adminOk.body).toEqual({ ok: true });

    const roleOnlyUnauth = await request(app).get('/api/role-only');
    expect(roleOnlyUnauth.status).toBe(401);
  });
});
