import express from 'express';
import request from 'supertest';
import webpush from 'web-push';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { runMigrationsAndSeed } from '../src/db/migrate.js';
import { createPool } from '../src/db/pool.js';
import { RedisEventBus } from '../src/realtime/redisEventBus.js';
import { createPushRouter } from '../src/routes/push.js';
import {
  configureWebPush,
  isSafePushEndpoint,
  notifyWicketSubscribers,
  savePushSubscription,
} from '../src/services/pushService.js';
import type { BallRow } from '../src/domain/cricketEngine.js';

const redisUrl = process.env.REDIS_URL ?? 'redis://localhost:6379';
const dbUrl = process.env.DATABASE_URL ?? 'postgres://krikbuzz:krikbuzz@localhost:5432/krikbuzz';
const JWT_SECRET = 'test-push-secret-123456';

describe('RedisEventBus cross-instance Pub/Sub', () => {
  const busA = new RedisEventBus(redisUrl);
  const busB = new RedisEventBus(redisUrl);

  afterAll(async () => {
    await busA.close();
    await busB.close();
  });

  it('delivers events published on instance A to subscribers on instance B', async () => {
    await busB.ready();
    const received = new Promise<number>((resolve) => {
      busB.subscribe('demo', (ev) => {
        if (ev.type === 'ball') resolve(ev.seq);
      });
    });

    // Small settle delay for Redis psubscribe
    await new Promise((r) => setTimeout(r, 100));
    await busA.publish('demo', { type: 'ball', matchId: 'demo', seq: 99, ball: { seq: 99 } as never });
    expect(await received).toBe(99);
  });

  it('supports unsubscribe and 12+ concurrent subscribers without max-listener warnings', async () => {
    await busA.ready();
    await busB.ready();

    const warnings: string[] = [];
    const onWarning = (w: Error) => warnings.push(w.name);
    process.on('warning', onWarning);

    const unsubs: Array<() => void> = [];
    let count = 0;
    for (let i = 0; i < 12; i++) {
      const unsub = busB.subscribe('demo-many', () => {
        count += 1;
      });
      unsubs.push(unsub);
    }

    // Unsubscribe one before publishing
    unsubs[0]();

    await busA.publish('demo-many', {
      type: 'ball_commentary',
      matchId: 'demo-many',
      seq: 1,
      commentary: 'Test delivery',
    });

    await new Promise((r) => setTimeout(r, 150));

    for (let i = 1; i < unsubs.length; i++) {
      unsubs[i]();
    }
    process.off('warning', onWarning);

    expect(count).toBe(11);
    expect(warnings).not.toContain('MaxListenersExceededWarning');
  });
});

describe('Web Push service and routes', () => {
  const pool = createPool(dbUrl);
  const vapid = webpush.generateVAPIDKeys();
  const app = express();
  app.use(express.json());
  app.use('/api/push', createPushRouter(pool, vapid.publicKey, JWT_SECRET));

  const testEndpoint = `https://fcm.googleapis.com/fcm/send/sub-${Date.now()}`;
  const staleEndpoint = `https://fcm.googleapis.com/fcm/send/stale-${Date.now()}`;

  beforeAll(async () => {
    await runMigrationsAndSeed(pool);
  });

  afterAll(async () => {
    await pool.query(`DELETE FROM push_subscriptions WHERE endpoint LIKE 'https://fcm.googleapis.com/fcm/send/%'`);
    await pool.end();
  });

  it('serves VAPID public key and validates/saves push subscriptions', async () => {
    const keyRes = await request(app).get('/api/push/public-key');
    expect(keyRes.status).toBe(200);
    expect(keyRes.body.publicKey).toBe(vapid.publicKey);

    const badRes = await request(app).post('/api/push/subscribe').send({ endpoint: 'not-a-url' });
    expect(badRes.status).toBe(400);

    const ssrfEndpoints = [
      'https://169.254.169.254.nip.io/push',
      'https://localtest.me/push',
      'https://evil.example.com/push',
      'http://169.254.169.254/latest/meta-data',
      'http://localhost:8080/push',
      'https://127.0.0.1/push',
      'https://redis:6379/',
      'https://[::1]/push',
      'https://user:pass@fcm.googleapis.com/fcm/send/sub',
      'https://100.64.0.1/push',
      'https://192.0.2.1/push',
      'https://198.18.0.1/push',
      'https://203.0.113.1/push',
    ];
    for (const endpoint of ssrfEndpoints) {
      const res = await request(app)
        .post('/api/push/subscribe')
        .send({ endpoint, keys: { p256dh: 'p256dh-val', auth: 'auth-val' } });
      expect(res.status, endpoint).toBe(400);
      expect(res.body, endpoint).toEqual({ error: 'Invalid or disallowed push endpoint' });
    }

    for (const validHost of [
      'https://fcm.googleapis.com/fcm/send/abc',
      'https://updates.push.services.mozilla.com/wpush/v2/abc',
      'https://wpush.opera.com/sub/abc',
      'https://wns2-bn3p.notify.windows.com/w/?token=abc',
      'https://web.push.apple.com/abc',
      'https://eu1.push.samsungosp.com/abc',
    ]) {
      expect(isSafePushEndpoint(validHost), validHost).toBe(true);
    }

    process.env.PUSH_ALLOWED_HOSTS = '*.custom-push.example, exact-push.example';
    try {
      expect(isSafePushEndpoint('https://sub.custom-push.example/send')).toBe(true);
      expect(isSafePushEndpoint('https://exact-push.example/send')).toBe(true);
      expect(isSafePushEndpoint('https://custom-push.example/send')).toBe(false);
    } finally {
      delete process.env.PUSH_ALLOWED_HOSTS;
    }

    const okRes = await request(app)
      .post('/api/push/subscribe')
      .send({
        endpoint: testEndpoint,
        keys: { p256dh: 'p256dh-val-1', auth: 'auth-val-1' },
      });
    expect(okRes.status).toBe(201);
    expect(okRes.body).toEqual({ ok: true });

    // Re-subscribing with updated keys upserts cleanly
    await savePushSubscription(pool, {
      endpoint: testEndpoint,
      keys: { p256dh: 'p256dh-val-2', auth: 'auth-val-2' },
    });

    const row = await pool.query<{ p256dh: string; auth: string }>(
      `SELECT p256dh, auth FROM push_subscriptions WHERE endpoint = $1`,
      [testEndpoint]
    );
    expect(row.rows).toEqual([{ p256dh: 'p256dh-val-2', auth: 'auth-val-2' }]);
  });

  it('notifies subscribers on wicket and deletes expired 410 subscriptions', async () => {
    await savePushSubscription(pool, {
      endpoint: staleEndpoint,
      keys: { p256dh: 'stale-key', auth: 'stale-auth' },
    });

    configureWebPush({
      publicKey: vapid.publicKey,
      privateKey: vapid.privateKey,
      subject: 'mailto:test@krikbuzz.local',
    });

    const sendSpy = vi
      .spyOn(webpush, 'sendNotification')
      .mockImplementation(async (sub) => {
        if (sub.endpoint === staleEndpoint) {
          const err = new Error('Gone') as Error & { statusCode?: number };
          err.statusCode = 410;
          throw err;
        }
        return { statusCode: 201, body: '', headers: {} };
      });

    const nonWicketBall: BallRow = {
      seq: 10,
      cycle: 1,
      innings: 1,
      over_num: 1,
      ball_in_over: 1,
      is_legal: true,
      runs_bat: 4,
      extras: 0,
      extra_type: 'none',
      total_runs: 4,
      is_wicket: false,
      wicket_kind: null,
      dismissed_player: null,
      striker: 'V. Kohli',
      non_striker: 'R. Sharma',
      bowler: 'M. Starc',
      commentary: 'Four!',
    };

    await notifyWicketSubscribers(pool, 'demo', nonWicketBall);
    expect(sendSpy).not.toHaveBeenCalled();

    const wicketBall: BallRow = {
      ...nonWicketBall,
      seq: 11,
      runs_bat: 0,
      total_runs: 0,
      is_wicket: true,
      wicket_kind: 'bowled',
      dismissed_player: 'V. Kohli',
    };

    await notifyWicketSubscribers(pool, 'demo', wicketBall);
    expect(sendSpy).toHaveBeenCalled();
    const sentEndpoints = sendSpy.mock.calls.map((c) => c[0].endpoint);
    expect(sentEndpoints).toContain(testEndpoint);
    expect(sentEndpoints).toContain(staleEndpoint);

    const remainingStale = await pool.query(
      `SELECT 1 FROM push_subscriptions WHERE endpoint = $1`,
      [staleEndpoint]
    );
    expect(remainingStale.rowCount).toBe(0);

    sendSpy.mockRestore();
  });
});
