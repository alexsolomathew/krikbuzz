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
  });
});
