import { z } from 'zod';

export interface AppConfig {
  nodeEnv: 'development' | 'test' | 'production';
  port: number;
  databaseUrl: string;
  redisUrl: string;
  jwtSecret: string;
  seedAdminPassword: string;
  seedFanPassword: string;
  moderationFailMode: 'local-fallback' | 'strict';
  geminiApiKey: string;
  geminiModel: string;
  llmFallbackUrl: string;
  llmFallbackKey: string;
  llmFallbackModel: string;
  aiCommentaryMode: 'all' | 'high-signal';
  simIntervalMs: number;
  instanceId: string;
  vapidPublicKey: string;
  vapidPrivateKey: string;
  vapidSubject: string;
  corsOrigins: string[];
  cookieSecure: boolean;
}

const DISALLOWED_PROD_SECRETS = new Set([
  'dev-only-jwt-secret-key',
  'change-me-to-a-long-random-secret',
  'change-me-admin-12chars',
  'change-me-fan-12chars',
  'AdminPass123!',
  'FanPass123!',
]);

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(4000),
  DATABASE_URL: z
    .string()
    .url()
    .refine((u) => u.startsWith('postgres://') || u.startsWith('postgresql://'), 'Must be postgres URL')
    .default('postgres://krikbuzz:krikbuzz@localhost:5432/krikbuzz'),
  REDIS_URL: z
    .string()
    .url()
    .refine((u) => u.startsWith('redis://') || u.startsWith('rediss://'), 'Must be redis URL')
    .default('redis://localhost:6379'),
  JWT_SECRET: z.string().optional(),
  SEED_ADMIN_PASSWORD: z.string().optional(),
  SEED_FAN_PASSWORD: z.string().optional(),
  MODERATION_FAIL_MODE: z.enum(['local-fallback', 'strict']).default('local-fallback'),
  GEMINI_API_KEY: z.string().default(''),
  GEMINI_MODEL: z.string().default('gemini-3.5-flash-lite'),
  LLM_FALLBACK_URL: z.string().default(''),
  LLM_FALLBACK_KEY: z.string().default(''),
  LLM_FALLBACK_MODEL: z.string().default('llama-3.1-8b-instant'),
  AI_COMMENTARY_MODE: z.enum(['all', 'high-signal']).default('all'),
  SIM_INTERVAL_MS: z.coerce.number().int().min(500).max(3000).default(2500),
  INSTANCE_ID: z.string().optional(),
  HOSTNAME: z.string().optional(),
  VAPID_PUBLIC_KEY: z.string().default(''),
  VAPID_PRIVATE_KEY: z.string().default(''),
  VAPID_SUBJECT: z.string().default('mailto:admin@krikbuzz.local'),
  CORS_ORIGINS: z.string().optional(),
  COOKIE_SECURE: z.enum(['true', 'false']).optional(),
});

/**
 * Parses and validates environment variables into a typed AppConfig.
 */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const parsed = envSchema.parse(env);
  const isProd = parsed.NODE_ENV === 'production';

  const jwtSecret = parsed.JWT_SECRET || (isProd ? '' : 'dev-only-jwt-secret-key');
  if (isProd && (jwtSecret.length < 32 || DISALLOWED_PROD_SECRETS.has(jwtSecret))) {
    throw new Error('JWT_SECRET must be explicitly set to a strong >=32 char secret in production');
  }

  const seedAdminPassword = parsed.SEED_ADMIN_PASSWORD || (isProd ? '' : 'AdminPass123!');
  const seedFanPassword = parsed.SEED_FAN_PASSWORD || (isProd ? '' : 'FanPass123!');
  if (isProd) {
    if (seedAdminPassword.length < 12 || DISALLOWED_PROD_SECRETS.has(seedAdminPassword)) {
      throw new Error('SEED_ADMIN_PASSWORD must be explicitly set (>=12 chars) in production');
    }
    if (seedFanPassword.length < 12 || DISALLOWED_PROD_SECRETS.has(seedFanPassword)) {
      throw new Error('SEED_FAN_PASSWORD must be explicitly set (>=12 chars) in production');
    }
  }

  const corsOrigins = (parsed.CORS_ORIGINS ?? '')
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean);
  const cookieSecure = parsed.COOKIE_SECURE !== undefined ? parsed.COOKIE_SECURE === 'true' : isProd;

  return {
    nodeEnv: parsed.NODE_ENV,
    port: parsed.PORT,
    databaseUrl: parsed.DATABASE_URL,
    redisUrl: parsed.REDIS_URL,
    jwtSecret,
    seedAdminPassword,
    seedFanPassword,
    moderationFailMode: parsed.MODERATION_FAIL_MODE,
    geminiApiKey: parsed.GEMINI_API_KEY,
    geminiModel: parsed.GEMINI_MODEL || 'gemini-3.5-flash-lite',
    llmFallbackUrl: parsed.LLM_FALLBACK_URL,
    llmFallbackKey: parsed.LLM_FALLBACK_KEY,
    llmFallbackModel: parsed.LLM_FALLBACK_MODEL,
    aiCommentaryMode: parsed.AI_COMMENTARY_MODE,
    simIntervalMs: parsed.SIM_INTERVAL_MS,
    instanceId: parsed.INSTANCE_ID || parsed.HOSTNAME || `api-${process.pid}`,
    vapidPublicKey: parsed.VAPID_PUBLIC_KEY,
    vapidPrivateKey: parsed.VAPID_PRIVATE_KEY,
    vapidSubject: parsed.VAPID_SUBJECT,
    corsOrigins,
    cookieSecure,
  };
}
