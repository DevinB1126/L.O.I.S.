// Indexes and retrieves the part of a project's instructions that doesn't
// fit in the prompt head (see projectInstructions.ts). Storage, embedding
// and ranking reuse the document pipeline (chunk store, indexer queue,
// rankAndSelectChunks), so instructions follow the same relevance rules as
// documents. Chunk files use the id "projinstr-<projectId>".

import crypto from "crypto";
import { EMBEDDING_MODEL } from "../providers/embeddingProvider";
import { chunkText, CHUNKER_CONFIG } from "../documents/documentChunker";
import { readChunkFile, writeChunkFile, deleteChunkFile, StoredChunk } from "../documents/documentChunkStore";
import { enqueueIndexJob, embedChunkTexts, IndexOutcome } from "../documents/documentIndexer";
import {
  rankAndSelectChunks,
  formatRetrievedDocumentChunks,
  RetrievedDocumentChunk,
} from "../documents/documentRetriever";
import { splitProjectInstructions, PROJECT_INSTRUCTIONS_CONFIG } from "./projectInstructions";
import { getProjectById, listProjects } from "./projectService";

export function instructionsChunkId(projectId: string): string {
  return `projinstr-${projectId}`;
}

/** Identifies exactly which instruction text + split the stored chunks were
 *  built from; any change to either makes the index stale. */
function instructionsHash(instructions: string): string {
  const { restOffset } = splitProjectInstructions(instructions);
  return crypto.createHash("sha256").update(`${restOffset}\n${instructions}`).digest("hex");
}

export function isProjectInstructionsIndexStale(project: { id: string; instructions: string }): boolean {
  const { rest } = splitProjectInstructions(project.instructions);
  const file = readChunkFile(instructionsChunkId(project.id));

  if (!rest.trim()) return file !== null; // nothing to index; stale only if old chunks linger

  return (
    !file ||
    file.embeddingModel !== EMBEDDING_MODEL ||
    file.chunkerVersion !== CHUNKER_CONFIG.VERSION ||
    file.contentHash !== instructionsHash(project.instructions)
  );
}

/** Queues (re)indexing of a project's instruction overflow. Never throws. */
export function indexProjectInstructions(projectId: string): Promise<IndexOutcome> {
  return enqueueIndexJob(instructionsChunkId(projectId), () => runJob(projectId));
}

export function indexProjectInstructionsAsync(projectId: string): void {
  void indexProjectInstructions(projectId);
}

export function deleteProjectInstructionsIndex(projectId: string): void {
  deleteChunkFile(instructionsChunkId(projectId));
}

async function runJob(projectId: string): Promise<IndexOutcome> {
  const project = getProjectById(projectId);

  if (!project) {
    deleteProjectInstructionsIndex(projectId);
    return "skipped";
  }

  const { rest, restOffset } = splitProjectInstructions(project.instructions);

  if (!rest.trim()) {
    deleteProjectInstructionsIndex(projectId);
    return "skipped";
  }

  const hash = instructionsHash(project.instructions);
  // Offsets are shifted back into the full instructions' coordinates so
  // adjacent-excerpt joining works the same as for documents.
  const chunks = chunkText(rest).map((c) => ({ ...c, start: c.start + restOffset, end: c.end + restOffset }));

  let vectors: number[][];

  try {
    vectors = await embedChunkTexts(chunks.map((c) => c.text));
  } catch (error) {
    console.warn(
      `[project-instructions] indexing failed for ${projectId.slice(0, 8)}: ${error instanceof Error ? error.message : String(error)}`
    );
    return "failed";
  }

  // Drop the result if the instructions changed (or the project was
  // deleted) while embedding was in flight.
  const current = getProjectById(projectId);
  if (!current || instructionsHash(current.instructions) !== hash) return "skipped";

  const stored: StoredChunk[] = chunks.map((c, i) => ({ ...c, embedding: vectors[i] }));

  writeChunkFile({
    documentId: instructionsChunkId(projectId),
    contentHash: hash,
    embeddingModel: EMBEDDING_MODEL,
    chunkerVersion: CHUNKER_CONFIG.VERSION,
    createdAt: new Date().toISOString(),
    chunks: stored,
  });

  console.log(`[project-instructions] indexed "${project.name}" (${stored.length} chunks beyond the prompt head)`);
  return "indexed";
}

/** Startup sweep: index every project whose instruction overflow is missing
 *  or stale. Fire-and-forget from server startup. */
export async function backfillProjectInstructionsIndex(): Promise<void> {
  const stale = listProjects({ includeArchived: true }).filter(isProjectInstructionsIndexStale);
  await Promise.all(stale.map((p) => indexProjectInstructions(p.id)));
}

/** Retrieves the instruction overflow excerpts relevant to this message.
 *  Returns [] when the project has no overflow or its index isn't current. */
export function retrieveProjectInstructionExcerpts(
  message: string,
  project: { id: string; instructions: string },
  queryVector: number[] | null
): RetrievedDocumentChunk[] {
  const { rest } = splitProjectInstructions(project.instructions);
  if (!rest.trim()) return [];

  const file = readChunkFile(instructionsChunkId(project.id));
  if (!file || file.embeddingModel !== EMBEDDING_MODEL || file.contentHash !== instructionsHash(project.instructions)) {
    return [];
  }

  return rankAndSelectChunks([{ id: file.documentId, name: "project instructions", chunks: file.chunks, boost: 0 }], message, queryVector, {
    maxChunks: PROJECT_INSTRUCTIONS_CONFIG.EXCERPT_MAX_CHUNKS,
    maxChars: PROJECT_INSTRUCTIONS_CONFIG.EXCERPT_MAX_CHARS,
    maxPerSource: PROJECT_INSTRUCTIONS_CONFIG.EXCERPT_MAX_CHUNKS,
  }).selected;
}

export function formatInstructionExcerpts(chunks: RetrievedDocumentChunk[]): string {
  return formatRetrievedDocumentChunks(chunks, () => "[From the full project instructions]");
}
