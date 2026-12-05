// Documents v1B — shared helpers for offline, deterministic document tests.
// Not imported by production code.

import fs from "fs";
import os from "os";
import path from "path";
import {
  __setDocumentDataDirForTesting,
  __resetDocumentDataDirForTesting,
  initDocumentStorage,
} from "./documentService";

const VOCAB_SIZE = 64;

/** A tiny bag-of-words "embedding": each lowercased word hashes into one of
 *  VOCAB_SIZE buckets. Texts sharing words get high cosine similarity,
 *  unrelated texts get low similarity — enough to test ranking logic
 *  without Ollama. */
export function fakeEmbed(text: string): number[] {
  const vector = new Array(VOCAB_SIZE).fill(0);
  for (const word of text.toLowerCase().match(/[a-z0-9]+/g) ?? []) {
    if (word.length < 3) continue;
    let hash = 0;
    for (const ch of word) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0;
    vector[hash % VOCAB_SIZE] += 1;
  }
  if (vector.every((v) => v === 0)) vector[0] = 1;
  return vector;
}

export async function fakeEmbedTexts(texts: string[]): Promise<number[][]> {
  return texts.map(fakeEmbed);
}

export async function withTempDocuments(run: (dir: string) => Promise<void>): Promise<void> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lois-docs-v1b-test-"));
  __setDocumentDataDirForTesting(dir);
  initDocumentStorage();

  try {
    await run(dir);
  } finally {
    __resetDocumentDataDirForTesting();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
