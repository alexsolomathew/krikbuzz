ALTER TABLE balls
  ADD COLUMN IF NOT EXISTS commentary_source TEXT NULL CHECK (commentary_source IN ('ai', 'template'));
