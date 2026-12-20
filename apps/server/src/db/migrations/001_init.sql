CREATE TABLE IF NOT EXISTS users (
  id UUID PRIMARY KEY,
  email TEXT UNIQUE NOT NULL,
  password_hash TEXT NOT NULL,
  name TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('fan', 'admin')) DEFAULT 'fan',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS matches (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  team_a TEXT NOT NULL,
  team_b TEXT NOT NULL,
  overs_limit INT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('live', 'completed')) DEFAULT 'live',
  current_cycle INT NOT NULL DEFAULT 1,
  current_innings INT NOT NULL DEFAULT 1,
  target_runs INT NULL,
  next_seq INT NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS balls (
  id BIGSERIAL PRIMARY KEY,
  match_id TEXT NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
  cycle INT NOT NULL,
  seq INT NOT NULL,
  innings INT NOT NULL CHECK (innings IN (1, 2)),
  over_num INT NOT NULL,
  ball_in_over INT NOT NULL,
  is_legal BOOLEAN NOT NULL,
  runs_bat INT NOT NULL,
  extras INT NOT NULL,
  extra_type TEXT NOT NULL CHECK (extra_type IN ('none', 'wide', 'noball', 'bye', 'legbye')),
  total_runs INT NOT NULL,
  is_wicket BOOLEAN NOT NULL DEFAULT false,
  wicket_kind TEXT NULL,
  dismissed_player TEXT NULL,
  striker TEXT NOT NULL,
  non_striker TEXT NOT NULL,
  bowler TEXT NOT NULL,
  commentary TEXT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (match_id, seq)
);

CREATE INDEX IF NOT EXISTS idx_balls_match_cycle_seq
  ON balls (match_id, cycle, innings, over_num, seq);

CREATE TABLE IF NOT EXISTS predictions (
  id UUID PRIMARY KEY,
  match_id TEXT NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
  cycle INT NOT NULL,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  innings INT NOT NULL CHECK (innings IN (1, 2)),
  over_num INT NOT NULL,
  bucket TEXT NOT NULL CHECK (bucket IN ('0-5', '6-10', '11+')),
  points_awarded INT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (match_id, cycle, user_id, innings, over_num)
);

CREATE TABLE IF NOT EXISTS chat_messages (
  id UUID PRIMARY KEY,
  match_id TEXT NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  user_name TEXT NOT NULL,
  text TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_chat_match_created
  ON chat_messages (match_id, created_at DESC);

CREATE TABLE IF NOT EXISTS push_subscriptions (
  id UUID PRIMARY KEY,
  user_id UUID NULL REFERENCES users(id) ON DELETE SET NULL,
  endpoint TEXT UNIQUE NOT NULL,
  p256dh TEXT NOT NULL,
  auth TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
