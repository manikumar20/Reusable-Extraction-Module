import { getPool } from "../_shared/client.js";

export type DocumentIndexRow = {
  id: number;
  staged_key: string;
  document_id: number | null;
  file_name: string;
  mime_type: string;
  status: "pending" | "indexing" | "ready" | "failed";
  chunk_count: number;
  error_message: string | null;
};

export type DocumentChunkRow = {
  id: number;
  index_id: number;
  document_id: number | null;
  staged_key: string;
  chunk_index: number;
  content: string;
  page: number | null;
  sheet: string | null;
  char_start: number | null;
  char_end: number | null;
  token_estimate: number;
  embedding: number[];
  metadata: Record<string, unknown>;
  rank?: number;
};

const parseEmbedding = (value: unknown): number[] => {
  if (Array.isArray(value)) return value.map((entry) => Number(entry) || 0);
  if (typeof value === "string") {
    try {
      const parsed = JSON.parse(value) as unknown;
      return Array.isArray(parsed) ? parsed.map((entry) => Number(entry) || 0) : [];
    } catch {
      return [];
    }
  }
  return [];
};

export const findIndexByStagedKey = async (stagedKey: string) => {
  const { rows } = await getPool().query<DocumentIndexRow>(
    `SELECT id, staged_key, document_id, file_name, mime_type, status, chunk_count, error_message
     FROM document_indexes WHERE staged_key = $1`,
    [stagedKey],
  );
  return rows[0] ?? null;
};

export const upsertIndexingRow = async (input: {
  stagedKey: string;
  fileName: string;
  mimeType: string;
  status: DocumentIndexRow["status"];
  errorMessage?: string | null;
}) => {
  const { rows } = await getPool().query<DocumentIndexRow>(
    `
      INSERT INTO document_indexes (staged_key, file_name, mime_type, status, error_message, updated_at)
      VALUES ($1, $2, $3, $4, $5, NOW())
      ON CONFLICT (staged_key) DO UPDATE SET
        file_name = EXCLUDED.file_name,
        mime_type = EXCLUDED.mime_type,
        status = EXCLUDED.status,
        error_message = EXCLUDED.error_message,
        updated_at = NOW()
      RETURNING id, staged_key, document_id, file_name, mime_type, status, chunk_count, error_message
    `,
    [input.stagedKey, input.fileName, input.mimeType, input.status, input.errorMessage ?? null],
  );
  return rows[0]!;
};

export const replaceChunks = async (input: {
  indexId: number;
  stagedKey: string;
  chunks: {
    chunkIndex: number;
    content: string;
    page: number | null;
    sheet: string | null;
    charStart: number;
    charEnd: number;
    tokenEstimate: number;
    embedding: number[];
    metadata: Record<string, unknown>;
  }[];
}) => {
  const client = await getPool().connect();
  try {
    await client.query("BEGIN");
    await client.query(`DELETE FROM document_chunks WHERE index_id = $1`, [input.indexId]);
    for (const chunk of input.chunks) {
      await client.query(
        `
          INSERT INTO document_chunks (
            index_id, staged_key, chunk_index, content, page, sheet,
            char_start, char_end, token_estimate, embedding, metadata, search_vector
          )
          VALUES (
            $1, $2, $3, $4, $5, $6,
            $7, $8, $9, $10::jsonb, $11::jsonb,
            to_tsvector('english', coalesce($4, ''))
          )
        `,
        [
          input.indexId,
          input.stagedKey,
          chunk.chunkIndex,
          chunk.content,
          chunk.page,
          chunk.sheet,
          chunk.charStart,
          chunk.charEnd,
          chunk.tokenEstimate,
          JSON.stringify(chunk.embedding),
          JSON.stringify(chunk.metadata),
        ],
      );
    }
    await client.query(
      `
        UPDATE document_indexes
        SET status = 'ready', chunk_count = $2, error_message = NULL, updated_at = NOW()
        WHERE id = $1
      `,
      [input.indexId, input.chunks.length],
    );
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
};

export const markIndexFailed = async (stagedKey: string, message: string) => {
  await getPool().query(
    `
      UPDATE document_indexes
      SET status = 'failed', error_message = $2, updated_at = NOW()
      WHERE staged_key = $1
    `,
    [stagedKey, message.slice(0, 2000)],
  );
};

export const attachIndexToDocument = async (stagedKey: string, documentId: number) => {
  const client = await getPool().connect();
  try {
    await client.query("BEGIN");
    const { rows } = await client.query<{ id: number }>(
      `
        UPDATE document_indexes
        SET document_id = $2, updated_at = NOW()
        WHERE staged_key = $1
        RETURNING id
      `,
      [stagedKey, documentId],
    );
    const indexId = rows[0]?.id ?? null;
    if (indexId != null) {
      await client.query(`UPDATE document_chunks SET document_id = $2 WHERE index_id = $1`, [
        indexId,
        documentId,
      ]);
      await client.query(
        `UPDATE documents SET index_status = 'ready', index_id = $2 WHERE id = $1`,
        [documentId, indexId],
      );
    }
    await client.query("COMMIT");
    return indexId;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
};

/** Keyword candidates via Postgres FTS. */
export const searchChunksByKeyword = async (input: {
  stagedKey: string;
  query: string;
  limit: number;
}) => {
  const trimmed = input.query.trim();
  if (!trimmed) return [] as DocumentChunkRow[];
  const { rows } = await getPool().query<
    Omit<DocumentChunkRow, "embedding" | "metadata"> & {
      embedding: unknown;
      metadata: unknown;
      rank: number;
    }
  >(
    `
      SELECT
        id, index_id, document_id, staged_key, chunk_index, content, page, sheet,
        char_start, char_end, token_estimate, embedding, metadata,
        ts_rank_cd(search_vector, plainto_tsquery('english', $2)) AS rank
      FROM document_chunks
      WHERE staged_key = $1
        AND search_vector @@ plainto_tsquery('english', $2)
      ORDER BY rank DESC, chunk_index ASC
      LIMIT $3
    `,
    [input.stagedKey, trimmed, input.limit],
  );
  return rows.map((row) => ({
    ...row,
    embedding: parseEmbedding(row.embedding),
    metadata:
      row.metadata && typeof row.metadata === "object"
        ? (row.metadata as Record<string, unknown>)
        : {},
  }));
};

export const listChunksForStagedKey = async (stagedKey: string) => {
  const { rows } = await getPool().query<
    Omit<DocumentChunkRow, "embedding" | "metadata"> & {
      embedding: unknown;
      metadata: unknown;
    }
  >(
    `
      SELECT
        id, index_id, document_id, staged_key, chunk_index, content, page, sheet,
        char_start, char_end, token_estimate, embedding, metadata
      FROM document_chunks
      WHERE staged_key = $1
      ORDER BY chunk_index ASC
    `,
    [stagedKey],
  );
  return rows.map((row) => ({
    ...row,
    embedding: parseEmbedding(row.embedding),
    metadata:
      row.metadata && typeof row.metadata === "object"
        ? (row.metadata as Record<string, unknown>)
        : {},
  }));
};
