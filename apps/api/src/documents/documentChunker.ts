// Documents v1B — splits a document's extracted text into overlapping,
// retrieval-sized chunks. Pure and synchronous: no I/O, no Ollama, no
// knowledge of DocumentRecord — so it can be tested in isolation and its
// output is fully determined by (text, config).
//
// Strategy: walk the text in windows of up to TARGET_CHARS, but end each
// window at the best natural boundary found in the back part of the window
// (paragraph break > line break > sentence end > whitespace), so chunks
// rarely cut a thought in half. Consecutive chunks overlap by roughly
// OVERLAP_CHARS so a fact that straddles a boundary is still retrievable
// from at least one chunk in full.

export const CHUNKER_CONFIG = {
  /** Upper bound on one chunk's length. ~300 tokens for nomic-embed-text —
   *  comfortably inside its context, small enough that one retrieved chunk
   *  is a focused excerpt rather than half a page. */
  TARGET_CHARS: 1200,
  /** How far back from the window end to look for a natural boundary. A
   *  boundary earlier than this would make chunks too short. */
  MIN_CHUNK_CHARS: 600,
  /** Approximate overlap between consecutive chunks. */
  OVERLAP_CHARS: 200,
  /** Bumped whenever the chunking algorithm or config changes in a way
   *  that should invalidate already-stored chunks (see documentIndexer's
   *  staleness check). */
  VERSION: 1,
} as const;

export interface TextChunk {
  /** 0-based position within the document. */
  index: number;
  text: string;
  /** Character offsets into the ORIGINAL extracted text: [start, end). */
  start: number;
  end: number;
}

export interface ChunkOptions {
  targetChars?: number;
  minChunkChars?: number;
  overlapChars?: number;
}

export function chunkText(text: string, options: ChunkOptions = {}): TextChunk[] {
  const targetChars = options.targetChars ?? CHUNKER_CONFIG.TARGET_CHARS;
  const minChunkChars = Math.min(options.minChunkChars ?? CHUNKER_CONFIG.MIN_CHUNK_CHARS, targetChars);
  const overlapChars = Math.min(options.overlapChars ?? CHUNKER_CONFIG.OVERLAP_CHARS, Math.floor(targetChars / 2));

  if (typeof text !== "string" || text.trim().length === 0) return [];

  const chunks: TextChunk[] = [];
  let start = skipWhitespace(text, 0);

  while (start < text.length) {
    let end = Math.min(start + targetChars, text.length);

    if (end < text.length) {
      end = findBoundary(text, start + minChunkChars, end);
    }

    const raw = text.slice(start, end);
    const trimmedEnd = start + raw.trimEnd().length;

    if (trimmedEnd > start) {
      chunks.push({ index: chunks.length, text: text.slice(start, trimmedEnd), start, end: trimmedEnd });
    }

    if (end >= text.length) break;

    // Step forward, keeping ~overlapChars of context — but always make
    // progress, and start the next chunk on a word boundary when possible.
    let next = Math.max(end - overlapChars, start + 1);
    next = alignToWordStart(text, next, end);
    start = skipWhitespace(text, next);
  }

  return chunks;
}

// Searches backwards within [minEnd, maxEnd] for the best place to end a
// chunk. Returns an index to slice to (exclusive). Falls back to maxEnd
// (a hard cut) only when the window contains no whitespace at all.
function findBoundary(text: string, minEnd: number, maxEnd: number): number {
  const window = text.slice(minEnd, maxEnd);

  const paragraph = window.lastIndexOf("\n\n");
  if (paragraph !== -1) return minEnd + paragraph + 2;

  const line = window.lastIndexOf("\n");
  if (line !== -1) return minEnd + line + 1;

  const sentence = lastSentenceEnd(window);
  if (sentence !== -1) return minEnd + sentence;

  const space = window.lastIndexOf(" ");
  if (space !== -1) return minEnd + space + 1;

  return maxEnd;
}

function lastSentenceEnd(window: string): number {
  const pattern = /[.!?]["')\]]?\s/g;
  let last = -1;
  let match: RegExpExecArray | null;

  while ((match = pattern.exec(window)) !== null) {
    last = match.index + match[0].length;
  }

  return last;
}

// Moves `position` forward to the start of the next word, but never past
// `limit` (so overlap can shrink, not disappear into the next chunk).
function alignToWordStart(text: string, position: number, limit: number): number {
  if (position <= 0 || /\s/.test(text[position - 1])) return position;

  let i = position;
  while (i < limit && !/\s/.test(text[i])) i++;

  return i < limit ? i : position;
}

function skipWhitespace(text: string, position: number): number {
  let i = position;
  while (i < text.length && /\s/.test(text[i])) i++;
  return i;
}
