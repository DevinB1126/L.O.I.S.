import fs from "fs";
import path from "path";

// Documents v1B — persistence for a document's chunks and their embedding
// vectors: one JSON file per document at data/documents/chunks/<id>.json.
//
// Kept separate from index.json (same reasoning as extracted/<id>.txt in
// v1A): listing documents must stay cheap no matter how many chunks/vectors
// exist. Each file is written atomically (temp + rename).
//
// A small in-process cache avoids re-reading and re-parsing every chunk
// file on every chat request. It is updated by this module's own writes and
// deletes, and validated against the file's mtime on read, so an external
// change to a file (or a file that disappeared) is never served stale.

export interface StoredChunk {
  index: number;
  text: string;
  start: number;
  end: number;
  embedding: number[];
}

export interface DocumentChunkFile {
  documentId: string;
  /** contentHash of the document these chunks were built from. */
  contentHash: string;
  embeddingModel: string;
  chunkerVersion: number;
  createdAt: string;
  chunks: StoredChunk[];
}

let chunksDir = path.join(__dirname, "..", "..", "data", "documents", "chunks");

type CacheEntry = { mtimeMs: number; file: DocumentChunkFile };
const cache = new Map<string, CacheEntry>();

export function getChunksDir(): string {
  return chunksDir;
}

export function initChunkStorage(): void {
  fs.mkdirSync(chunksDir, { recursive: true });
}

function chunkPath(documentId: string): string {
  // Ids are server-generated UUIDs; this guard keeps a malformed id from
  // ever resolving to a path outside the chunks directory.
  if (!/^[A-Za-z0-9-]+$/.test(documentId)) {
    throw new Error(`Invalid document id for chunk storage: ${documentId}`);
  }
  return path.join(chunksDir, `${documentId}.json`);
}

function isValidChunkFile(value: unknown): value is DocumentChunkFile {
  if (!value || typeof value !== "object") return false;
  const f = value as Record<string, unknown>;

  return (
    typeof f.documentId === "string" &&
    typeof f.contentHash === "string" &&
    typeof f.embeddingModel === "string" &&
    typeof f.chunkerVersion === "number" &&
    typeof f.createdAt === "string" &&
    Array.isArray(f.chunks) &&
    f.chunks.every(
      (c: unknown) =>
        !!c &&
        typeof c === "object" &&
        typeof (c as StoredChunk).index === "number" &&
        typeof (c as StoredChunk).text === "string" &&
        typeof (c as StoredChunk).start === "number" &&
        typeof (c as StoredChunk).end === "number" &&
        Array.isArray((c as StoredChunk).embedding)
    )
  );
}

/** Returns null when the document has no (valid) chunk file. Never throws. */
export function readChunkFile(documentId: string): DocumentChunkFile | null {
  let filePath: string;

  try {
    filePath = chunkPath(documentId);
  } catch {
    return null;
  }

  let stat: fs.Stats;

  try {
    stat = fs.statSync(filePath);
  } catch {
    cache.delete(documentId);
    return null;
  }

  const cached = cache.get(documentId);
  if (cached && cached.mtimeMs === stat.mtimeMs) return cached.file;

  try {
    const parsed: unknown = JSON.parse(fs.readFileSync(filePath, "utf-8"));

    if (!isValidChunkFile(parsed) || parsed.documentId !== documentId) {
      console.error(`[documents] ignoring malformed chunk file for ${documentId.slice(0, 8)}`);
      cache.delete(documentId);
      return null;
    }

    cache.set(documentId, { mtimeMs: stat.mtimeMs, file: parsed });
    return parsed;
  } catch (error) {
    console.error(`[documents] failed to read chunk file for ${documentId.slice(0, 8)}:`, error);
    cache.delete(documentId);
    return null;
  }
}

export function writeChunkFile(file: DocumentChunkFile): void {
  const filePath = chunkPath(file.documentId);
  fs.mkdirSync(chunksDir, { recursive: true });

  const tempPath = `${filePath}.tmp-${process.pid}-${Date.now()}`;
  fs.writeFileSync(tempPath, JSON.stringify(file));
  fs.renameSync(tempPath, filePath);

  cache.set(file.documentId, { mtimeMs: fs.statSync(filePath).mtimeMs, file });
}

export function deleteChunkFile(documentId: string): void {
  cache.delete(documentId);

  try {
    const filePath = chunkPath(documentId);
    if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
  } catch (error) {
    console.error(`[documents] failed to delete chunk file for ${documentId.slice(0, 8)}:`, error);
  }
}

// Test-only override, mirroring documentService's own.
export function __setChunksDirForTesting(dir: string): void {
  chunksDir = dir;
  cache.clear();
}

export function __resetChunksDirForTesting(): void {
  chunksDir = path.join(__dirname, "..", "..", "data", "documents", "chunks");
  cache.clear();
}
