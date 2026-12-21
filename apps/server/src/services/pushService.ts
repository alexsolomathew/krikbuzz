import crypto from 'node:crypto';
import net from 'node:net';
import type { Pool } from 'pg';
import webpush from 'web-push';
import type { BallRow } from '../domain/cricketEngine.js';

let configured = false;

const DEFAULT_PUSH_EXACT_HOSTS = new Set([
  'fcm.googleapis.com',
  'updates.push.services.mozilla.com',
  'wpush.opera.com',
]);

const DEFAULT_PUSH_SUFFIXES = [
  '.push.services.mozilla.com',
  '.notify.windows.com',
  '.push.apple.com',
  '.push.samsungosp.com',
];

function isAllowedPushHost(host: string): boolean {
  if (DEFAULT_PUSH_EXACT_HOSTS.has(host)) return true;
  if (DEFAULT_PUSH_SUFFIXES.some((suffix) => host.endsWith(suffix) && host.length > suffix.length)) {
    return true;
  }
  const extra = process.env.PUSH_ALLOWED_HOSTS;
  if (!extra) return false;
  for (const rawEntry of extra.split(',')) {
    const entry = rawEntry.trim().toLowerCase().replace(/\.$/, '');
    if (!entry) continue;
    if (entry.startsWith('*.')) {
      const suffix = entry.slice(1);
      if (suffix.length > 1 && host.endsWith(suffix) && host.length > suffix.length) return true;
    } else if (host === entry) {
      return true;
    }
  }
  return false;
}

/**
 * Returns true only for HTTPS browser Web Push endpoints without credentials,
 * IP literals, private/reserved CIDRs, or hosts outside the push allowlist.
 */
export function isSafePushEndpoint(urlStr: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(urlStr);
  } catch {
    return false;
  }

  if (parsed.protocol !== 'https:') return false;
  if (parsed.username || parsed.password) return false;

  const rawHost = parsed.hostname.toLowerCase().replace(/\.$/, '');
  const host = rawHost.startsWith('[') && rawHost.endsWith(']') ? rawHost.slice(1, -1) : rawHost;
  if (!host) return false;

  // Reject all IPv6 literals (loopback, ULA, link-local, IPv4-mapped, etc.)
  if (net.isIPv6(host) || host.includes(':')) return false;

  if (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal')
  ) {
    return false;
  }

  if (net.isIPv4(host)) {
    const [a, b, c] = host.split('.').map(Number);
    if (a === 0 || a === 10 || a === 127) return false;
    if (a === 100 && b >= 64 && b <= 127) return false;
    if (a === 169 && b === 254) return false;
    if (a === 172 && b >= 16 && b <= 31) return false;
    if (a === 192 && b === 0 && (c === 0 || c === 2)) return false;
    if (a === 192 && b === 168) return false;
    if (a === 198 && (b === 18 || b === 19)) return false;
    if (a === 198 && b === 51 && c === 100) return false;
    if (a === 203 && b === 0 && c === 113) return false;
    if (a >= 224) return false; // multicast + reserved
    return false; // disallow raw IPv4 literals altogether
  }

  // Reject single-label internal hostnames (e.g. redis, postgres, api-1)
  if (!host.includes('.')) return false;

  return isAllowedPushHost(host);
}

/** Configures VAPID credentials for Web Push notifications when keys are present. */
export function configureWebPush(cfg: { publicKey: string; privateKey: string; subject: string }): void {
  if (cfg.publicKey && cfg.privateKey) {
    webpush.setVapidDetails(cfg.subject, cfg.publicKey, cfg.privateKey);
    configured = true;
  }
}

/** Inserts or updates a browser push subscription keyed by endpoint. */
export async function savePushSubscription(
  pool: Pool,
  sub: { endpoint: string; keys: { p256dh: string; auth: string } },
  userId?: string
): Promise<void> {
  await pool.query(
    `INSERT INTO push_subscriptions (id, user_id, endpoint, p256dh, auth)
     VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT (endpoint) DO UPDATE SET p256dh = EXCLUDED.p256dh, auth = EXCLUDED.auth, user_id = COALESCE(EXCLUDED.user_id, push_subscriptions.user_id)`,
    [crypto.randomUUID(), userId ?? null, sub.endpoint, sub.keys.p256dh, sub.keys.auth]
  );
}

/** Sends Web Push notifications for wicket balls and removes expired (404/410) subscriptions. */
export async function notifyWicketSubscribers(pool: Pool, matchId: string, ball: BallRow): Promise<void> {
  if (!configured || !ball.is_wicket) return;
  const subs = await pool.query<{ endpoint: string; p256dh: string; auth: string }>(
    `SELECT endpoint, p256dh, auth FROM push_subscriptions`
  );
  const payload = JSON.stringify({
    title: `WICKET! ${ball.dismissed_player ?? ball.striker} OUT`,
    body: `${ball.bowler} strikes (${ball.wicket_kind ?? 'out'}) in ${matchId.toUpperCase()}`,
    url: '/',
  });

  await Promise.allSettled(
    subs.rows.map(async (s) => {
      if (!isSafePushEndpoint(s.endpoint)) return;
      try {
        await webpush.sendNotification({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, payload);
      } catch (err: unknown) {
        const statusCode = (err as { statusCode?: number })?.statusCode;
        if (statusCode === 404 || statusCode === 410) {
          await pool.query(`DELETE FROM push_subscriptions WHERE endpoint = $1`, [s.endpoint]);
        }
      }
    })
  );
}
