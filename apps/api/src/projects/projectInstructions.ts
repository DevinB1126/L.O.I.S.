// Prompt-size control for project instructions (pure, no I/O).
//
// Measured on CPU inference: the model reads prompts at ~26 tokens/s, and
// several projects had 8k-37k characters of instructions — 2k-9k tokens,
// i.e. minutes before the first word, and for two projects more than the
// whole 6,144-token context window (silently truncated by Ollama).
//
// So only the HEAD of a project's instructions goes into every prompt (it
// is stable, so Ollama's prompt cache makes it nearly free after the first
// message). The REST is chunked, embedded and retrieved by relevance per
// message (see projectInstructionsIndex), exactly like a document.

export const PROJECT_INSTRUCTIONS_CONFIG = {
  /** Most instruction characters included verbatim in every prompt
   *  (~1,000 tokens). */
  HEAD_MAX_CHARS: 4000,
  /** The head ends at a natural break no earlier than this. */
  HEAD_MIN_CHARS: 2500,
  /** Budget for retrieved instruction excerpts per message. */
  EXCERPT_MAX_CHUNKS: 2,
  EXCERPT_MAX_CHARS: 2000,
} as const;

export interface SplitInstructions {
  head: string;
  /** Instruction text not in the head (empty when everything fits). */
  rest: string;
  /** Offset of `rest` within the original text. */
  restOffset: number;
}

export function splitProjectInstructions(
  instructions: string,
  maxChars: number = PROJECT_INSTRUCTIONS_CONFIG.HEAD_MAX_CHARS,
  minChars: number = PROJECT_INSTRUCTIONS_CONFIG.HEAD_MIN_CHARS
): SplitInstructions {
  const text = instructions ?? "";

  if (text.length <= maxChars) {
    return { head: text, rest: "", restOffset: text.length };
  }

  const window = text.slice(minChars, maxChars);
  let cut = -1;

  // Best: just before a Markdown heading, so a heading is never separated
  // from its section. Then paragraph, line, sentence, word breaks.
  const headingBreaks = [...window.matchAll(/\n+(?=#)/g)];
  if (headingBreaks.length > 0) {
    const last = headingBreaks[headingBreaks.length - 1];
    cut = minChars + (last.index ?? 0) + last[0].length;
  }

  for (const marker of ["\n\n", "\n", ". ", " "]) {
    if (cut !== -1) break;
    const at = window.lastIndexOf(marker);
    if (at !== -1) cut = minChars + at + marker.length;
  }

  if (cut === -1) cut = maxChars;

  return { head: text.slice(0, cut).trimEnd(), rest: text.slice(cut), restOffset: cut };
}
