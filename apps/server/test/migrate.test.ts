import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createPool } from '../src/db/pool.js';
import { runMigrationsAndSeed } from '../src/db/migrate.js';

const dbUrl = process.env.DATABASE_URL ?? 'postgres://krikbuzz:krikbuzz@localhost:5432/krikbuzz';

describe('runMigrationsAndSeed', () => {
  const pool = createPool(dbUrl);

  afterAll(async () => {
    await pool.end();
  });

  it('creates schema and seeds demo match, admin, and fan idempotently', async () => {
    await runMigrationsAndSeed(pool);
    await runMigrationsAndSeed(pool);

    const matchRes = await pool.query(`SELECT id, status, overs_limit FROM matches WHERE id = 'demo'`);
    expect(matchRes.rows).toHaveLength(1);
    expect(matchRes.rows[0].status).toBe('live');

    const usersRes = await pool.query(`SELECT email, role FROM users ORDER BY email`);
    const emails = usersRes.rows.map((r) => `${r.email}:${r.role}`);
    expect(emails).toContain('admin@krikbuzz.local:admin');
    expect(emails).toContain('fan@krikbuzz.local:fan');

    const colRes = await pool.query(
      `SELECT column_name FROM information_schema.columns WHERE table_name = 'balls' AND column_name = 'commentary_source'`
    );
    expect(colRes.rows).toHaveLength(1);
  });
});
