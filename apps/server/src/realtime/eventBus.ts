import { EventEmitter } from 'node:events';
import type { BallRow, MatchScorecard } from '../domain/cricketEngine.js';

export type MatchEvent =
  | { type: 'ball'; matchId: string; seq: number; ball: BallRow; scorecard?: MatchScorecard }
  | { type: 'ball_commentary'; matchId: string; seq: number; commentary: string; commentarySource?: 'ai' | 'template' }
  | {
      type: 'chat_message';
      matchId: string;
      message: { id: string; userName: string; text: string; createdAt: string };
    }
  | {
      type: 'leaderboard_update';
      matchId: string;
      leaderboard: Array<{ userId: string; name: string; points: number; exactHits: number }>;
    }
  | { type: 'innings_summary'; matchId: string; innings: number; highlights: string[] };

export interface EventBus {
  publish(matchId: string, event: MatchEvent): Promise<void>;
  subscribe(matchId: string, handler: (event: MatchEvent) => void): () => void;
  close(): Promise<void>;
}

/**
 * Single-process EventBus backed by Node's EventEmitter.
 */
export class InMemoryEventBus implements EventBus {
  private emitter = new EventEmitter();

  constructor() {
    this.emitter.setMaxListeners(0);
  }

  async publish(matchId: string, event: MatchEvent): Promise<void> {
    this.emitter.emit(`match:${matchId}`, event);
  }

  subscribe(matchId: string, handler: (event: MatchEvent) => void): () => void {
    const channel = `match:${matchId}`;
    this.emitter.on(channel, handler);
    return () => this.emitter.off(channel, handler);
  }

  async close(): Promise<void> {
    this.emitter.removeAllListeners();
  }
}
