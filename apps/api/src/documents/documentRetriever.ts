// Documents v1B — finds the document excerpts (chunks) most relevant to the
// current message, within the current chat's scope, for prompt injection.
//
// Scope (hard eligibility boundary, applied before any scoring):
//   - project chat → that project's documents only, plus global documents
//                    when the user explicitly asks to look globally
//                    (includeGlobal — see conversations/scopeIntent.ts)
//   - global chat  → global documents only
//   A document belonging to a different project is never a candidate.
//
// Scoring mirrors memory retrieval's hybrid approach but is tuned for
// longer text: lexical relevance is query COVERAGE (what fraction of the
// question's terms appear in the chunk) rather than Jaccard, because a
// 1,200-character chunk has far more terms than a question and Jaccard
// would punish every chunk for being long.
//
// The query vector is passed in by the caller (computed once per message by
// memory retrieval) — this module never calls Ollama itself.

import { EMBEDDING_MODEL } from "../providers/embeddingProvider";
import { cosineSimilarity } from "../memory/semanticSimilarity";
import { tokenize } from "../memory/memoryRetriever";
import { readChunkFile, StoredChunk } from "./documentChunkStore";
import { listDocuments, PublicDocumentRecord } from "./documentService";

export const DOCUMENT_RETRIEVAL_CONFIG = {
  /** Most excerpts injected into one prompt. */
  MAX_CHUNKS: 3,
  /** Combined character budget for injected excerpt text (~650 tokens).
   *  The chat context window is 6,144 tokens and inference may be on CPU,
   *  so this is kept deliberately modest. */
  MAX_CHARS: 2600,
  /** At most this many excerpts from any one document, so one long file
   *  can't crowd out every other relevant one. */
  MAX_PER_DOCUMENT: 2,
  /** Semantic floor (cosine, nomic-embed-text). Calibrated live on real
   *  uploaded documents (best-matching ~1,100-char passage per document):
   *    RELATED   — "What do I do at Planet Fitness?" 0.70, "What backend
   *                tech does Valour use?" 0.71, "What is Valour about?"
   *                0.66, "How does Valour handle multiplayer sync?" 0.61,
   *                "How did I handle difficult customers at my gym job?"
   *                0.61. Range: 0.61-0.71.
   *    UNRELATED — capital of France, cookie recipe, bike tire, plan my
   *                week, reverse a list in Python: 0.30-0.42; closest
   *                near-miss was a same-domain-wrong-document pair
   *                (Valour backend question vs the fitness doc) at 0.49.
   *  A second live check on a list-heavy doc (the LOIS vision doc) found
   *  the genuinely right section ("Human-in-the-Loop": "Before sending
   *  communications...") at 0.545 and a related one (permission levels) at
   *  0.53, so the floor sits at 0.52 — still above every unrelated pair
   *  measured. RELATIVE_WINDOW below keeps borderline extras out when a
   *  strong match exists. */
  MIN_SEMANTIC_SCORE: 0.52,
  /** Lexical path: at least this share of the question's words present
   *  (counted per word — a plural variant never counts twice)... */
  MIN_LEXICAL_COVERAGE: 0.5,
  /** ...and at least this many distinct matching terms (so a one-word
   *  question can't match every chunk that contains that word). */
  MIN_LEXICAL_MATCHES: 2,
  LEXICAL_WEIGHT: 0.4,
  SEMANTIC_WEIGHT: 0.6,
  /** Small ranking nudge for the current project's own documents over
   *  equally relevant global ones. Never helps a chunk become eligible. */
  PROJECT_BOOST: 0.03,
  /** Backstop on the blended score. */
  MIN_COMBINED_SCORE: 0.3,
  /** Only excerpts scoring within this distance of the best excerpt are
   *  injected — when one passage clearly answers the question, weaker
   *  ones that merely cleared the floor don't pad the prompt. */
  RELATIVE_WINDOW: 0.08,
} as const;

export interface RetrievedDocumentChunk {
  documentId: string;
  documentName: string;
  chunkIndex: number;
  /** Total chunks in the document, for "excerpt 3 of 12" labels. */
  chunkCount: number;
  text: string;
  /** Character offsets of this chunk in the extracted text — used to drop
   *  the overlap when adjacent chunks are joined. Optional for callers that
   *  build chunks by hand. */
  start?: number;
  end?: number;
  score: { lexical: number; semantic: number; final: number };
}

export interface RetrieveDocumentChunksOptions {
  message: string;
  /** Current chat's project id, or null for a global chat. */
  projectId: string | null;
  /** Query embedding from memory retrieval; null → lexical-only. */
  queryVector: number[] | null;
  /** In a project chat, whether global documents are also searched.
   *  Defaults to false (project-only). Ignored in a global chat. */
  includeGlobal?: boolean;
  maxChunks?: number;
  maxChars?: number;
  /** Test-only: supply candidate documents instead of reading the index. */
  __documentsForTesting?: PublicDocumentRecord[];
}

export interface DocumentRetrievalResult {
  selected: RetrievedDocumentChunk[];
  /** How many documents were in scope and searchable. Debug/log use only. */
  searchedDocuments: number;
  /** How many chunks cleared the relevance floors. Debug/log use only. */
  candidateChunks: number;
}

/** Scope filter — exported for direct testing. */
export function filterDocumentsByScope(
  documents: PublicDocumentRecord[],
  projectId: string | null,
  includeGlobal = false
): PublicDocumentRecord[] {
  return documents.filter((d) => {
    const docProject = d.projectId ?? null;
    if (docProject === null) return projectId === null || includeGlobal;
    return projectId !== null && docProject === projectId;
  });
}

export function retrieveRelevantDocumentChunks(options: RetrieveDocumentChunksOptions): DocumentRetrievalResult {
  const {
    message,
    projectId,
    queryVector,
    maxChunks = DOCUMENT_RETRIEVAL_CONFIG.MAX_CHUNKS,
    maxChars = DOCUMENT_RETRIEVAL_CONFIG.MAX_CHARS,
  } = options;

  const empty: DocumentRetrievalResult = { selected: [], searchedDocuments: 0, candidateChunks: 0 };

  if (!message || message.trim().length === 0) return empty;

  const documents = filterDocumentsByScope(
    options.__documentsForTesting ?? listDocuments(),
    projectId,
    options.includeGlobal ?? false
  ).filter(
    (d) => d.status === "ready"
  );

  if (documents.length === 0) return empty;

  // The same file can be uploaded more than once (e.g. globally and into a
  // project). Search one copy per content hash — the project copy when
  // there is one — so duplicates never take up several excerpt slots.
  const byContent = new Map<string, PublicDocumentRecord>();
  for (const document of documents) {
    const existing = byContent.get(document.contentHash);
    if (!existing || ((existing.projectId ?? null) === null && (document.projectId ?? null) !== null)) {
      byContent.set(document.contentHash, document);
    }
  }

  const sources: ChunkSource[] = [];

  for (const document of byContent.values()) {
    const file = readChunkFile(document.id);

    // Only trust chunks built from this exact content with the current
    // embedding model. Anything else is stale and waits for re-indexing.
    if (!file || file.contentHash !== document.contentHash || file.embeddingModel !== EMBEDDING_MODEL) continue;

    sources.push({
      id: document.id,
      name: document.displayName,
      chunks: file.chunks,
      boost: (document.projectId ?? null) !== null ? DOCUMENT_RETRIEVAL_CONFIG.PROJECT_BOOST : 0,
    });
  }

  const { selected, candidateChunks } = rankAndSelectChunks(sources, message, queryVector, {
    maxChunks,
    maxChars,
    maxPerSource: DOCUMENT_RETRIEVAL_CONFIG.MAX_PER_DOCUMENT,
  });

  return { selected, searchedDocuments: sources.length, candidateChunks };
}

/** A set of embedded chunks to search — a document, or (see
 *  projects/projectInstructionsIndex) the overflow of a project's
 *  instructions. */
export interface ChunkSource {
  id: string;
  name: string;
  chunks: StoredChunk[];
  /** Added to every chunk's final score (ranking only, never eligibility). */
  boost: number;
}

export interface ChunkSelectionLimits {
  maxChunks: number;
  maxChars: number;
  maxPerSource: number;
}

/**
 * Shared scoring + selection: relevance floors, deterministic ranking,
 * section continuity, relative window, and per-source / count / character
 * budgets. Used for documents and for project-instruction overflow, so both
 * follow exactly the same relevance rules.
 */
export function rankAndSelectChunks(
  sources: ChunkSource[],
  message: string,
  queryVector: number[] | null,
  limits: ChunkSelectionLimits
): { selected: RetrievedDocumentChunk[]; candidateChunks: number } {
  if (!message || message.trim().length === 0 || sources.length === 0) return { selected: [], candidateChunks: 0 };

  const queryWords = queryWordTokens(message);
  const candidates: RetrievedDocumentChunk[] = [];

  for (const source of sources) {
    for (const chunk of source.chunks) {
      const scored = scoreChunk(chunk, queryWords, queryVector);
      if (!scored) continue;

      candidates.push({
        documentId: source.id,
        documentName: source.name,
        chunkIndex: chunk.index,
        chunkCount: source.chunks.length,
        text: chunk.text,
        start: chunk.start,
        end: chunk.end,
        score: { lexical: scored.lexical, semantic: scored.semantic, final: scored.final + source.boost },
      });
    }
  }

  // Deterministic order: score, then source id, then chunk position.
  candidates.sort((a, b) => {
    if (b.score.final !== a.score.final) return b.score.final - a.score.final;
    if (a.documentId !== b.documentId) return a.documentId.localeCompare(b.documentId);
    return a.chunkIndex - b.chunkIndex;
  });

  // Section continuity: a section often spans two chunks (e.g. a list whose
  // first items are in one chunk and the rest in the next). If the chunk
  // right before/after the best match also cleared the relevance floors,
  // it's promoted to directly after the best match — so the rest of that
  // section wins the slot over a merely similar neighbouring topic.
  const ordered = promoteAdjacentToTop(candidates);

  const selected: RetrievedDocumentChunk[] = [];
  const perSource = new Map<string, number>();
  let used = 0;
  const cutoff = ordered.length > 0 ? ordered[0].score.final - DOCUMENT_RETRIEVAL_CONFIG.RELATIVE_WINDOW : 0;
  const top = ordered[0];

  for (const candidate of ordered) {
    if (selected.length >= limits.maxChunks) break;
    if (candidate.score.final < cutoff && !isAdjacent(candidate, top)) continue;

    const fromThisSource = perSource.get(candidate.documentId) ?? 0;
    if (fromThisSource >= limits.maxPerSource) continue;

    // Higher-ranked excerpts get strict priority: once the budget is full,
    // stop rather than hunting for a smaller lower-ranked one.
    if (used + candidate.text.length > limits.maxChars) break;

    selected.push(candidate);
    perSource.set(candidate.documentId, fromThisSource + 1);
    used += candidate.text.length;
  }

  return { selected, candidateChunks: candidates.length };
}

// One entry per meaningful word in the question, each holding that word's
// normalized forms (the word, its singular, synonyms — whatever memory
// retrieval's tokenizer expands it to). A word counts as matched if ANY of
// its forms appears in the chunk, so "actions"/"action" is one match, not
// two — otherwise expansions inflate coverage for loosely related chunks.
function queryWordTokens(message: string): Set<string>[] {
  const seen = new Set<string>();
  const words: Set<string>[] = [];

  for (const raw of message.toLowerCase().split(/\s+/)) {
    const forms = tokenize(raw);
    if (forms.size === 0) continue;

    const key = [...forms].sort().join("|");
    if (seen.has(key)) continue;
    seen.add(key);
    words.push(forms);
  }

  return words;
}

function isAdjacent(a: RetrievedDocumentChunk, b: RetrievedDocumentChunk | undefined): boolean {
  return !!b && a.documentId === b.documentId && Math.abs(a.chunkIndex - b.chunkIndex) === 1;
}

function promoteAdjacentToTop(sorted: RetrievedDocumentChunk[]): RetrievedDocumentChunk[] {
  if (sorted.length < 2) return sorted;

  const top = sorted[0];
  const adjacent = sorted.slice(1).filter((c) => isAdjacent(c, top));
  if (adjacent.length === 0) return sorted;

  const rest = sorted.slice(1).filter((c) => !isAdjacent(c, top));
  return [top, ...adjacent, ...rest];
}

function scoreChunk(
  chunk: StoredChunk,
  queryWords: Set<string>[],
  queryVector: number[] | null
): { lexical: number; semantic: number; final: number } | null {
  const cfg = DOCUMENT_RETRIEVAL_CONFIG;

  let matches = 0;
  if (queryWords.length > 0) {
    const chunkTokens = tokenize(chunk.text);
    for (const forms of queryWords) {
      for (const form of forms) {
        if (chunkTokens.has(form)) {
          matches++;
          break;
        }
      }
    }
  }

  const lexical = queryWords.length > 0 ? matches / queryWords.length : 0;
  const semantic = queryVector ? Math.max(0, cosineSimilarity(queryVector, chunk.embedding)) : 0;

  const passesLexical = lexical >= cfg.MIN_LEXICAL_COVERAGE && matches >= cfg.MIN_LEXICAL_MATCHES;
  const passesSemantic = semantic >= cfg.MIN_SEMANTIC_SCORE;

  if (!passesLexical && !passesSemantic) return null;

  const final = cfg.LEXICAL_WEIGHT * lexical + cfg.SEMANTIC_WEIGHT * semantic;
  if (final < cfg.MIN_COMBINED_SCORE) return null;

  return { lexical, semantic, final };
}

/**
 * Formats retrieved excerpts for the prompt. Each excerpt is labeled with
 * its source document name only, so the model can cite it. Excerpt/chunk
 * numbers are deliberately left out: they mean nothing to the user, and in
 * live use the model mis-cited them. Consecutive excerpts from the same
 * section (adjacent chunks) are joined under one label in document order,
 * so a section split across two chunks reads as one passage. Returns ""
 * when nothing was retrieved, so the caller can omit the section entirely.
 */
export function formatRetrievedDocumentChunks(
  chunks: RetrievedDocumentChunk[],
  labelFor: (chunk: RetrievedDocumentChunk) => string = (c) => `[Document: "${c.documentName}"]`
): string {
  if (chunks.length === 0) return "";

  const groups: RetrievedDocumentChunk[][] = [];

  for (const chunk of chunks) {
    const group = groups.find((g) =>
      g.some((c) => c.documentId === chunk.documentId && Math.abs(c.chunkIndex - chunk.chunkIndex) === 1)
    );
    if (group) group.push(chunk);
    else groups.push([chunk]);
  }

  return groups
    .map((group) => {
      const ordered = [...group].sort((a, b) => a.chunkIndex - b.chunkIndex);
      let text = ordered[0].text.trim();

      // Consecutive chunks overlap (see documentChunker); skip the part of
      // each later chunk that the previous one already covered.
      for (let i = 1; i < ordered.length; i++) {
        const prev = ordered[i - 1];
        const next = ordered[i];
        const overlap =
          prev.end !== undefined && next.start !== undefined ? Math.max(0, prev.end - next.start) : 0;
        if (overlap > 0) {
          // next.text is exactly the source from next.start, so slicing off
          // the overlap continues the source verbatim — including the
          // original whitespace/line breaks at the join point.
          text += next.text.slice(Math.min(overlap, next.text.length)).trimEnd();
        } else {
          text += "\n" + next.text.trim();
        }
      }
      return `${labelFor(ordered[0])}\n${text}`;
    })
    .join("\n\n");
}
