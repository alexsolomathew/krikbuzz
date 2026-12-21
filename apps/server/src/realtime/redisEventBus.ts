import { EventEmitter } from 'node:events';
import { Redis } from 'ioredis';
import type { EventBus, MatchEvent } from './eventBus.js';

/**
 * Multi-instance EventBus backed by Redis Pub/Sub (`match:*:events`).
 */
export class RedisEventBus implements EventBus {
  private pub: Redis;
  private sub: Redis;
  private emitter = new EventEmitter();
  private readyPromise: Promise<void>;

  constructor(redisUrl: string) {
    this.emitter.setMaxListeners(0);
    this.pub = new Redis(redisUrl, { commandTimeout: 2000 });
    this.sub = new Redis(redisUrl);
    this.pub.on('error', (err) => console.error('[redisEventBus]', err));
    this.sub.on('error', (err) => console.error('[redisEventBus]', err));
    this.readyPromise = new Promise<void>((resolve, reject) => {
      this.sub.psubscribe('match:*:events', (err) => {
        if (err) reject(err);
        else resolve();
      });
    });

    this.sub.on('pmessage', (_pattern, channel, raw) => {
      try {
        const event = JSON.parse(raw) as MatchEvent;
        this.emitter.emit(channel, event);
      } catch {
        // Ignore malformed message
      }
    });
  }

  /** Resolves once the underlying Redis pattern subscription is active. */
  async ready(): Promise<void> {
    await this.readyPromise;
  }

  /** Publishes a match event to the Redis channel for cross-instance delivery. */
  async publish(matchId: string, event: MatchEvent): Promise<void> {
    await this.pub.publish(`match:${matchId}:events`, JSON.stringify(event));
  }

  /** Subscribes a local listener to events for `matchId` and returns an unsubscribe handle. */
  subscribe(matchId: string, handler: (event: MatchEvent) => void): () => void {
    const channel = `match:${matchId}:events`;
    this.emitter.on(channel, handler);
    return () => this.emitter.off(channel, handler);
  }

  /** Clears local listeners and closes both Redis pub/sub connections. */
  async close(): Promise<void> {
    this.emitter.removeAllListeners();
    await Promise.all([this.pub.quit(), this.sub.quit()]);
  }
}
