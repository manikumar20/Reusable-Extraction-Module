/**
 * Local hashed embeddings — no external embedding API required.
 * Combined with PostgreSQL FTS for hybrid retrieval.
 */

export const EMBEDDING_DIM = 256;

const tokenize = (text: string) =>
  text
    .toLowerCase()
    .replace(/[^a-z0-9_\s.-]+/g, " ")
    .split(/\s+/)
    .filter((token) => token.length > 1);

/** Fast non-crypto hash → bucket in [0, EMBEDDING_DIM). */
const bucketOf = (token: string) => {
  let hash = 2166136261;
  for (let i = 0; i < token.length; i += 1) {
    hash ^= token.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return Math.abs(hash) % EMBEDDING_DIM;
};

export const embedText = (text: string): number[] => {
  const vector = new Array<number>(EMBEDDING_DIM).fill(0);
  const tokens = tokenize(text);
  if (!tokens.length) return vector;
  for (const token of tokens) {
    vector[bucketOf(token)]! += 1;
  }
  let norm = 0;
  for (const value of vector) norm += value * value;
  norm = Math.sqrt(norm) || 1;
  return vector.map((value) => Number((value / norm).toFixed(6)));
};

export const cosineSimilarity = (left: number[], right: number[]) => {
  const n = Math.min(left.length, right.length);
  let dot = 0;
  let leftNorm = 0;
  let rightNorm = 0;
  for (let i = 0; i < n; i += 1) {
    const a = left[i] ?? 0;
    const b = right[i] ?? 0;
    dot += a * b;
    leftNorm += a * a;
    rightNorm += b * b;
  }
  const denom = Math.sqrt(leftNorm) * Math.sqrt(rightNorm);
  return denom > 0 ? dot / denom : 0;
};
