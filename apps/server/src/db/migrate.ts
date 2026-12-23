import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import type { Pool } from 'pg';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

function hashSeedPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

const DISALLOWED_PROD_SEED_PASSWORDS = new Set([
  'change-me-admin-12chars',
  'change-me-fan-12chars',
  'AdminPass123!',
  'FanPass123!',
]);

function isValidProdSeedPassword(password: string): boolean {
  return password.length >= 12 && !DISALLOWED_PROD_SEED_PASSWORDS.has(password);
}

export async function runMigrationsAndSeed(pool: Pool): Promise<void> {
  const client = await pool.connect();
  try {
    // Serialize concurrent container startups (api-1, api-2, simulator)
    await client.query('SELECT pg_advisory_lock(88421)');
    const migrationsDir = path.join(__dirname, 'migrations');
    const migrationFiles = (await fs.readdir(migrationsDir)).filter((f) => f.endsWith('.sql')).sort();
    for (const file of migrationFiles) {
      const sql = await fs.readFile(path.join(migrationsDir, file), 'utf8');
      await client.query(sql);
    }

    await client.query(
      `INSERT INTO matches (id, title, team_a, team_b, overs_limit, status)
       VALUES ('demo', 'India vs Australia · T20 Live', 'IND', 'AUS', 20, 'live')
       ON CONFLICT (id) DO NOTHING`
    );

    const isProd = process.env.NODE_ENV === 'production';
    const adminPw = process.env.SEED_ADMIN_PASSWORD || (isProd ? '' : 'AdminPass123!');
    const fanPw = process.env.SEED_FAN_PASSWORD || (isProd ? '' : 'FanPass123!');
    if (isProd && (!isValidProdSeedPassword(adminPw) || !isValidProdSeedPassword(fanPw))) {
      throw new Error('Explicit secure SEED_ADMIN_PASSWORD and SEED_FAN_PASSWORD (>=12 chars) are required in production');
    }

    const adminHash = hashSeedPassword(adminPw);
    const fanHash = hashSeedPassword(fanPw);

    await client.query(
      `INSERT INTO users (id, email, password_hash, name, role)
       VALUES ($1, 'admin@krikbuzz.local', $2, 'Match Admin', 'admin')
       ON CONFLICT (email) DO NOTHING`,
      [crypto.randomUUID(), adminHash]
    );

    await client.query(
      `INSERT INTO users (id, email, password_hash, name, role)
       VALUES ($1, 'fan@krikbuzz.local', $2, 'Demo Fan', 'fan')
       ON CONFLICT (email) DO NOTHING`,
      [crypto.randomUUID(), fanHash]
    );
  } finally {
    await client.query('SELECT pg_advisory_unlock(88421)').catch(() => {});
    client.release();
  }
}
