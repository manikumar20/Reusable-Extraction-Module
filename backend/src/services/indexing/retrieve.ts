import {
  listChunksForStagedKey,
  searchChunksByKeyword,
  type DocumentChunkRow,
} from "../../db/documents/documentIndexDb.js";
import type { CatalogField } from "../extract/engine/shared/fields.js";
import { cosineSimilarity, embedText } from "./embedder.js";

const DEFAULT_TOP_K = 12;
const MAX_RETRIEVED_CHARS = 48_000;

export type RetrievalQuery = {
  stagedKey: string;
  /** Template / catalog fields that drive retrieval. */
  fields: { key: string; label: string; description?: string }[];
  topK?: number;
  maxChars?: number;
};

const buildQueryText = (fields: RetrievalQuery["fields"]) => {
  const parts = fields.flatMap((field) =>
    [field.label, field.key.replace(/_/g, " "), field.description ?? ""]
      .map((part) => part.trim())
      .filter(Boolean),
  );
  return [...new Set(parts)].join(" ");
};

const mergeRanked = (
  keywordHits: DocumentChunkRow[],
  vectorHits: { chunk: DocumentChunkRow; score: number }[],
  topK: number,
) => {
  const scores = new Map<number, { chunk: DocumentChunkRow; score: number }>();
  keywordHits.forEach((chunk, order) => {
    const bonus = Math.max(0.15, 1 - order * 0.05) + Number(chunk.rank ?? 0);
    scores.set(chunk.id, { chunk, score: bonus });
  });
  for (const hit of vectorHits) {
    const prior = scores.get(hit.chunk.id);
    if (prior) prior.score += hit.score;
    else scores.set(hit.chunk.id, { chunk: hit.chunk, score: hit.score });
  }
  return [...scores.values()]
    .sort((left, right) => right.score - left.score || left.chunk.chunk_index - right.chunk.chunk_index)
    .slice(0, topK)
    .map((entry) => entry.chunk);
};

const packChunks = (chunks: DocumentChunkRow[], maxChars: number) => {
  const selected: DocumentChunkRow[] = [];
  let used = 0;
  const ordered = [...chunks].sort((a, b) => a.chunk_index - b.chunk_index);
  for (const chunk of ordered) {
    if (used && used + chunk.content.length > maxChars) continue;
    selected.push(chunk);
    used += chunk.content.length + 2;
    if (used >= maxChars) break;
  }
  // If nothing fit the budget, keep the highest-ranked single chunk truncated.
  if (!selected.length && chunks[0]) {
    selected.push({
      ...chunks[0],
      content: chunks[0].content.slice(0, maxChars),
    });
  }
  return selected;
};

/**
 * Retrieve the most relevant indexed chunks for the selected template fields.
 * Hybrid: Postgres FTS keyword rank + local embedding cosine similarity.
 */
export const retrieveChunksForTemplate = async (input: RetrievalQuery) => {
  const topK = input.topK ?? DEFAULT_TOP_K;
  const maxChars = input.maxChars ?? MAX_RETRIEVED_CHARS;
  const queryText = buildQueryText(input.fields);
  const all = await listChunksForStagedKey(input.stagedKey);

  if (!all.length) {
    return { chunks: [] as DocumentChunkRow[], queryText, mode: "empty" as const };
  }

  // Tiny docs: send everything (still indexed, not a raw unparsed dump).
  const totalChars = all.reduce((sum, chunk) => sum + chunk.content.length, 0);
  if (totalChars <= maxChars && all.length <= topK) {
    return { chunks: all, queryText, mode: "full" as const };
  }

  const keywordHits = queryText
    ? await searchChunksByKeyword({
        stagedKey: input.stagedKey,
        query: queryText,
        limit: Math.max(topK * 2, 20),
      })
    : [];

  const queryEmbedding = embedText(queryText || all.map((chunk) => chunk.content).join(" ").slice(0, 2000));
  const vectorHits = all
    .map((chunk) => ({
      chunk,
      score: cosineSimilarity(queryEmbedding, chunk.embedding),
    }))
    .filter((hit) => hit.score > 0.05)
    .sort((left, right) => right.score - left.score)
    .slice(0, Math.max(topK * 2, 20));

  const merged = mergeRanked(keywordHits, vectorHits, topK);
  // Still index-only: if hybrid rankers miss, take the top indexed chunks by order — never raw unindexed text.
  const ranked =
    merged.length > 0 ? merged : all.slice(0, Math.min(topK, all.length));
  const packed = packChunks(ranked, maxChars);

  if (!packed.length) {
    throw new Error("Template retrieval returned no indexed chunks.");
  }

  return {
    chunks: packed,
    queryText,
    mode: merged.length ? ("hybrid" as const) : ("indexed" as const),
  };
};

export const formatRetrievedContext = (chunks: DocumentChunkRow[]) => {
  if (!chunks.length) return "";
  return chunks
    .map((chunk) => {
      const loc = [
        typeof chunk.page === "number" ? `page ${chunk.page}` : "",
        chunk.sheet ? `sheet ${chunk.sheet}` : "",
        `chunk ${chunk.chunk_index + 1}`,
      ]
        .filter(Boolean)
        .join(", ");
      return `### Source (${loc})\n${chunk.content}`;
    })
    .join("\n\n");
};

export const fieldsFromCatalog = (fields: CatalogField[]) =>
  fields.map((field) => ({
    key: field.key,
    label: field.label,
    description: field.description,
  }));
