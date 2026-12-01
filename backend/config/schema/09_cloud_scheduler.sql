CREATE TABLE IF NOT EXISTS cloud_watched_folders (
  id BIGSERIAL PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  provider TEXT NOT NULL CHECK (provider IN ('onedrive', 'google')),
  folder_id TEXT NOT NULL,
  folder_name TEXT NOT NULL DEFAULT 'ExtractIQ',
  last_scan_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (user_id, provider)
);

CREATE TABLE IF NOT EXISTS cloud_scheduler_jobs (
  id UUID PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  provider TEXT NOT NULL CHECK (provider IN ('onedrive', 'google')),
  cloud_file_id TEXT NOT NULL,
  file_name TEXT NOT NULL,
  mime_type TEXT NOT NULL DEFAULT '',
  folder_id TEXT NOT NULL DEFAULT '',
  original_size_bytes BIGINT,
  compressed_size_bytes BIGINT,
  local_path TEXT,
  status TEXT NOT NULL DEFAULT 'detected'
    CHECK (status IN ('detected', 'scheduled', 'running', 'completed', 'failed', 'cancelled')),
  scheduled_at TIMESTAMPTZ,
  document_id INTEGER REFERENCES documents(id) ON DELETE SET NULL,
  error_message TEXT,
  detected_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  started_at TIMESTAMPTZ,
  completed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (provider, cloud_file_id)
);

CREATE INDEX IF NOT EXISTS cloud_scheduler_jobs_user_status_idx
  ON cloud_scheduler_jobs (user_id, status, scheduled_at);
CREATE INDEX IF NOT EXISTS cloud_scheduler_jobs_due_idx
  ON cloud_scheduler_jobs (status, scheduled_at)
  WHERE status = 'scheduled';
