import crypto from 'node:crypto';
import type { Pool } from 'pg';
import webpush from 'web-push';
import type { BallRow } from '../domain/cricketEngine.js';

let configured = false;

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
