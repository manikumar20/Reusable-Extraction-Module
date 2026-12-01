-- Persist extraction usage so the upload queue can show size/tokens/cost after
-- in-memory staged rows are cleared (e.g. cloud scheduler completions).
ALTER TABLE documents ADD COLUMN IF NOT EXISTS original_size_bytes BIGINT;
ALTER TABLE documents ADD COLUMN IF NOT EXISTS input_tokens INTEGER;
ALTER TABLE documents ADD COLUMN IF NOT EXISTS output_tokens INTEGER;
ALTER TABLE documents ADD COLUMN IF NOT EXISTS token_cost_usd DOUBLE PRECISION;
