// Documents v1B — turns a document's extracted text into stored, embedded
// chunks so it can be retrieved during chat.
//
// Ties together: documentService (metadata + extracted text),
// documentChunker (pure splitting), embeddingProvider (vectors), the Ollama
// scheduler (BACKGROUND priority — indexing is never something a chat reply
// waits on) and documentChunkStore (persistence).
//
// Indexing is serialized through one in-process queue: documents are
// indexed one at a time, and the same document is never indexed twice
// concurrently. A request to index a document that is already queued or
// running is coalesced into the existing job.

import { EMBEDDING_MODEL, embedTexts, EmbeddingRequestError, EmbeddingResponseError } from "../providers/embeddingProvider";
import { scheduleOllamaTask, OllamaPriority } from "../perf/ollamaScheduler";
import { chunkText, CHUNKER_CONFIG } from "./documentChunker";
import { readChunkFile, writeChunkFile, StoredChunk } from "./documentChunkStore";
import {
  getDocumentById,
  getDocumentContent,
  listDocuments,
  setDocumentIndexState,
  PublicDocumentRecord,
} from "./documentService";

/** Chunks per embedding request. Measured live on CPU inference (Intel
 *  Mac): 16 chunks of ~1,200 chars per request exceeded 5s, so batches are
 *  kept small. Smaller batches also mean a chat request that preempts
 *  indexing loses less in-flight work. */
const EMBED_BATCH_SIZE = 4;

/** Per-request timeout for indexing batches. Background work, never on a
 *  user's critical path — generous so slow hardware still completes. */
const EMBED_TIMEOUT_MS = 60_000;

export type IndexOutcome = "indexed" | "failed" | "skipped";

// Injection point for tests (offline, deterministic vectors). Production
// always uses the real provider through the scheduler.
type EmbedFn = (texts: string[]) => Promise<number[][]>;

const defaultEmbed: EmbedFn = (texts) =>
  scheduleOllamaTask("document-embed", OllamaPriority.BACKGROUND, (signal) => embedTexts(texts, signal, { timeoutMs: EMBED_TIMEOUT_MS }), {
    retryOnPreempt: true,
  });

let embed: EmbedFn = defaultEmbed;

/**
 * True when a ready document's stored chunks are missing or were built with
 * a different embedding model, chunker version, or content. Documents that
 * aren't "ready" (still processing, or extraction failed) have nothing to
 * index and are never considered stale.
 */
export function isDocumentIndexStale(record: PublicDocumentRecord): boolean {
  if (record.status !== "ready") return false;

  const file = readChunkFile(record.id);
  if (!file) return true;

  return (
    file.embeddingModel !== EMBEDDING_MODEL ||
    file.chunkerVersion !== CHUNKER_CONFIG.VERSION ||
    file.contentHash !== record.contentHash
  );
}

// ------------------------------------------------------------
// Serialized queue
// ------------------------------------------------------------

const pending = new Map<string, Promise<IndexOutcome>>();
let tail: Promise<unknown> = Promise.resolve();

/**
 * Runs an indexing job through the shared serialized queue. Jobs with the
 * same key are coalesced while queued/running. Never throws. Also used for
 * project-instruction indexing (projects/projectInstructionsIndex), so all
 * chunk embedding work runs one job at a time.
 */
export function enqueueIndexJob(key: string, run: () => Promise<IndexOutcome>): Promise<IndexOutcome> {
  const existing = pending.get(key);
  if (existing) return existing;

  const job = tail
    .catch(() => undefined)
    .then(run)
    .catch((error: unknown): IndexOutcome => {
      console.error(`[documents] unexpected indexing error for ${key.slice(0, 16)}:`, error);
      return "failed";
    })
    .finally(() => {
      pending.delete(key);
    });

  pending.set(key, job);
  tail = job;
  return job;
}

/** Queues a document for indexing. Never throws; resolves with the outcome. */
export function indexDocument(documentId: string): Promise<IndexOutcome> {
  return enqueueIndexJob(documentId, () => runIndexJob(documentId));
}

/** Embeds chunk texts in small batches (see EMBED_BATCH_SIZE) through the
 *  scheduler's BACKGROUND lane. Throws on failure. */
export async function embedChunkTexts(texts: string[]): Promise<number[][]> {
  const vectors: number[][] = [];

  for (let i = 0; i < texts.length; i += EMBED_BATCH_SIZE) {
    const batch = texts.slice(i, i + EMBED_BATCH_SIZE);
    const result = await embed(batch);

    if (result.length !== batch.length) {
      throw new Error(`embedding returned ${result.length} vectors for ${batch.length} chunks`);
    }

    vectors.push(...result);
  }

  return vectors;
}

/** Fire-and-forget wrapper for routes: logs, never rejects. */
export function indexDocumentAsync(documentId: string): void {
  void indexDocument(documentId);
}

async function runIndexJob(documentId: string): Promise<IndexOutcome> {
  const record = getDocumentById(documentId);
  if (!record || record.status !== "ready") return "skipped";

  const text = getDocumentContent(documentId);

  if (text === null) {
    setDocumentIndexState(documentId, { indexStatus: "failed", indexError: "Extracted text is missing." }, record.contentHash);
    return "failed";
  }

  setDocumentIndexState(documentId, { indexStatus: "pending" }, record.contentHash);

  const chunks = chunkText(text);
  const stored: StoredChunk[] = [];

  try {
    const vectors = await embedChunkTexts(chunks.map((c) => c.text));
    chunks.forEach((chunk, j) => stored.push({ ...chunk, embedding: vectors[j] }));
  } catch (error) {
    const reason = describeError(error);
    console.warn(`[documents] indexing failed for ${documentId.slice(0, 8)}: ${reason}`);
    setDocumentIndexState(documentId, { indexStatus: "failed", indexError: reason }, record.contentHash);
    return "failed";
  }

  // Re-check synchronously right before writing: if the document was
  // deleted (or replaced) while the embedding calls were in flight, drop
  // the result rather than writing orphaned chunks.
  const current = getDocumentById(documentId);
  if (!current || current.contentHash !== record.contentHash) return "skipped";

  const now = new Date().toISOString();

  writeChunkFile({
    documentId,
    contentHash: record.contentHash,
    embeddingModel: EMBEDDING_MODEL,
    chunkerVersion: CHUNKER_CONFIG.VERSION,
    createdAt: now,
    chunks: stored,
  });

  setDocumentIndexState(documentId, { indexStatus: "indexed", chunkCount: stored.length, indexedAt: now }, record.contentHash);
  console.log(`[documents] indexed ${documentId.slice(0, 8)} (${stored.length} chunk${stored.length === 1 ? "" : "s"})`);

  return "indexed";
}

export interface DocumentBackfillResult {
  queued: number;
  indexed: number;
  failed: number;
}

/**
 * Indexes every ready document whose chunks are missing or stale. Meant to
 * be called fire-and-forget at server startup (same pattern as
 * backfillMemoryEmbeddings); safe to call again at any time.
 */
export async function backfillDocumentIndex(): Promise<DocumentBackfillResult> {
  const stale = listDocuments().filter(isDocumentIndexStale);

  if (stale.length === 0) return { queued: 0, indexed: 0, failed: 0 };

  console.log(`[documents] indexing ${stale.length} document${stale.length === 1 ? "" : "s"} for retrieval...`);

  const outcomes = await Promise.all(stale.map((d) => indexDocument(d.id)));
  const result = {
    queued: stale.length,
    indexed: outcomes.filter((o) => o === "indexed").length,
    failed: outcomes.filter((o) => o === "failed").length,
  };

  console.log(`[documents] index backfill complete: ${result.indexed}/${result.queued} indexed, ${result.failed} failed`);
  return result;
}

function describeError(error: unknown): string {
  if (error instanceof EmbeddingRequestError || error instanceof EmbeddingResponseError) return error.message;
  return error instanceof Error ? error.message : String(error);
}

export function __setEmbedForTesting(fn: EmbedFn): void {
  embed = fn;
}

export function __resetEmbedForTesting(): void {
  embed = defaultEmbed;
}
