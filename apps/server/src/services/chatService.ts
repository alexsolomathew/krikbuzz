import crypto from 'node:crypto';
import type { Pool } from 'pg';
import type { EventBus } from '../realtime/eventBus.js';

export interface ChatMessageRecord {
  id: string;
  match_id: string;
  user_id: string;
  userName: string;
  text: string;
  createdAt: string;
}

export interface ChatHistoryItem {
  id: string;
  userName: string;
  text: string;
  createdAt: string;
}

function toIsoTimestamp(value: unknown): string {
  return value instanceof Date ? value.toISOString() : String(value);
}

/** Persists a fan chat message and broadcasts a `chat_message` event to the match room. */
export async function postChatMessage(
  pool: Pool,
  bus: EventBus,
  matchId: string,
  userId: string,
  userName: string,
  text: string
): Promise<ChatMessageRecord> {
  const id = crypto.randomUUID();
  const res = await pool.query<{
    id: string;
    match_id: string;
    user_id: string;
    userName: string;
    text: string;
    createdAt: Date | string;
  }>(
    `INSERT INTO chat_messages (id, match_id, user_id, user_name, text)
     VALUES ($1, $2, $3, $4, $5)
     RETURNING id, match_id, user_id, user_name AS "userName", text, created_at AS "createdAt"`,
    [id, matchId, userId, userName, text]
  );
  const row = res.rows[0];
  const message: ChatMessageRecord = {
    ...row,
    createdAt: toIsoTimestamp(row.createdAt),
  };

  await bus.publish(matchId, {
    type: 'chat_message',
    matchId,
    message: {
      id: message.id,
      userName: message.userName,
      text: message.text,
      createdAt: message.createdAt,
    },
  });
  return message;
}

/** Lists the most recent chat messages for a match in ascending chronological order. */
export async function listChatMessages(pool: Pool, matchId: string, limit = 50): Promise<ChatHistoryItem[]> {
  const res = await pool.query<{
    id: string;
    userName: string;
    text: string;
    createdAt: Date | string;
  }>(
    `SELECT id, user_name AS "userName", text, created_at AS "createdAt"
     FROM chat_messages WHERE match_id = $1 ORDER BY created_at DESC LIMIT $2`,
    [matchId, limit]
  );
  return res.rows.reverse().map((row) => ({
    ...row,
    createdAt: toIsoTimestamp(row.createdAt),
  }));
}
