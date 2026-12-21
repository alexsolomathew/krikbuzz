import { describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.js';

describe('loadConfig', () => {
  it('loads defaults and parses numeric ports', () => {
    const cfg = loadConfig({
      PORT: '4100',
      DATABASE_URL: 'postgres://user:pass@localhost:5432/krikbuzz',
      REDIS_URL: 'redis://localhost:6379',
      JWT_SECRET: 'test-secret-key-at-least-16',
    });
    expect(cfg.port).toBe(4100);
    expect(cfg.simIntervalMs).toBe(2500);
    expect(cfg.databaseUrl).toContain('krikbuzz');
  });

  it('throws if JWT_SECRET is missing in production', () => {
    expect(() =>
      loadConfig({
        NODE_ENV: 'production',
        DATABASE_URL: 'postgres://user:pass@localhost:5432/krikbuzz',
        REDIS_URL: 'redis://localhost:6379',
      })
    ).toThrow(/JWT_SECRET/);
  });

  it('rejects dev-default JWT_SECRET and weak seed passwords in production', () => {
    expect(() =>
      loadConfig({
        NODE_ENV: 'production',
        DATABASE_URL: 'postgres://user:pass@localhost:5432/krikbuzz',
        REDIS_URL: 'redis://localhost:6379',
        JWT_SECRET: 'dev-only-jwt-secret-key',
      })
    ).toThrow(/JWT_SECRET/);

    expect(() =>
      loadConfig({
        NODE_ENV: 'production',
        PORT: '4000',
        SIM_INTERVAL_MS: '5000',
        DATABASE_URL: 'postgres://user:pass@localhost:5432/krikbuzz',
        REDIS_URL: 'redis://localhost:6379',
        JWT_SECRET: 'a-very-long-production-jwt-secret-32chars',
        SEED_ADMIN_PASSWORD: 'StrongAdminPassword!123',
        SEED_FAN_PASSWORD: 'StrongFanPassword!123',
      })
    ).toThrow(/SIM_INTERVAL_MS/);

    const baseProd = {
      NODE_ENV: 'production',
      DATABASE_URL: 'postgres://user:pass@localhost:5432/krikbuzz',
      REDIS_URL: 'redis://localhost:6379',
      JWT_SECRET: 'a-very-long-production-jwt-secret-32chars',
      SEED_ADMIN_PASSWORD: 'StrongAdminPassword!123',
      SEED_FAN_PASSWORD: 'StrongFanPassword!123',
    };

    for (const badAdmin of ['', 'short', 'AdminPass123!', 'change-me-admin-12chars']) {
      expect(() => loadConfig({ ...baseProd, SEED_ADMIN_PASSWORD: badAdmin }), badAdmin).toThrow(
        /SEED_ADMIN_PASSWORD/
      );
    }
    for (const badFan of ['', 'short', 'FanPass123!', 'change-me-fan-12chars']) {
      expect(() => loadConfig({ ...baseProd, SEED_FAN_PASSWORD: badFan }), badFan).toThrow(
        /SEED_FAN_PASSWORD/
      );
    }

    const parsedProd = loadConfig({
      ...baseProd,
      CORS_ORIGINS: 'https://app.example.com, https://admin.example.com ',
      COOKIE_SECURE: 'false',
      INSTANCE_ID: '',
      HOSTNAME: 'pod-1',
    });
    expect(parsedProd.corsOrigins).toEqual(['https://app.example.com', 'https://admin.example.com']);
    expect(parsedProd.cookieSecure).toBe(false);
    expect(parsedProd.instanceId).toBe('pod-1');

    const devEmpty = loadConfig({
      JWT_SECRET: '',
      INSTANCE_ID: '',
      HOSTNAME: '',
    });
    expect(devEmpty.jwtSecret).toBe('dev-only-jwt-secret-key');
    expect(devEmpty.cookieSecure).toBe(false);
    expect(devEmpty.instanceId).toMatch(/^api-\d+$/);
    expect(devEmpty.aiCommentaryMode).toBe('all');

    const highSignalCfg = loadConfig({
      JWT_SECRET: 'test-secret-key-at-least-16',
      AI_COMMENTARY_MODE: 'high-signal',
    });
    expect(highSignalCfg.aiCommentaryMode).toBe('high-signal');
  });
});
