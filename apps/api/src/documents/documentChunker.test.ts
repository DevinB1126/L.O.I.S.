// Documents v1B — chunker unit tests (pure, no I/O).

import { test } from "node:test";
import assert from "node:assert/strict";
import { chunkText, CHUNKER_CONFIG } from "./documentChunker";

function paragraph(seed: string, sentences: number): string {
  return Array.from({ length: sentences }, (_, i) => `${seed} sentence number ${i} talks about topic ${seed}.`).join(" ");
}

test("empty and whitespace-only text produce no chunks", () => {
  assert.deepEqual(chunkText(""), []);
  assert.deepEqual(chunkText("   \n\n\t  "), []);
});

test("short text produces exactly one chunk equal to the trimmed text", () => {
  const chunks = chunkText("  Valour starting LP is 8000.  \n");
  assert.equal(chunks.length, 1);
  assert.equal(chunks[0].text, "Valour starting LP is 8000.");
  assert.equal(chunks[0].index, 0);
});

test("no chunk exceeds the target size and offsets match the original text", () => {
  const text = [paragraph("alpha", 30), paragraph("beta", 30), paragraph("gamma", 30)].join("\n\n");
  const chunks = chunkText(text);

  assert.ok(chunks.length > 2);
  for (const chunk of chunks) {
    assert.ok(chunk.text.length <= CHUNKER_CONFIG.TARGET_CHARS, `chunk ${chunk.index} too long`);
    assert.equal(text.slice(chunk.start, chunk.end), chunk.text);
  }
  chunks.forEach((c, i) => assert.equal(c.index, i));
});

test("chunks cover the whole document (every word appears in some chunk)", () => {
  const text = [paragraph("alpha", 25), paragraph("beta", 25), paragraph("gamma", 25)].join("\n\n");
  const chunks = chunkText(text);
  const covered = new Set<string>();
  chunks.forEach((c) => c.text.split(/\s+/).forEach((w) => covered.add(w)));

  for (const word of text.split(/\s+/)) {
    assert.ok(covered.has(word), `word "${word}" missing from every chunk`);
  }
  assert.equal(chunks[chunks.length - 1].end, text.trimEnd().length);
});

test("consecutive chunks overlap", () => {
  const text = paragraph("delta", 120);
  const chunks = chunkText(text);
  assert.ok(chunks.length > 1);

  for (let i = 1; i < chunks.length; i++) {
    assert.ok(chunks[i].start < chunks[i - 1].end, `chunk ${i} does not overlap the previous one`);
  }
});

test("prefers ending a chunk at a paragraph break", () => {
  const first = "A".repeat(10) + " " + paragraph("first", 18); // ~900 chars
  const text = `${first}\n\n${paragraph("second", 30)}`;
  const chunks = chunkText(text);
  assert.equal(chunks[0].text, first);
});

test("chunks don't start or end mid-word when whitespace is available", () => {
  const text = paragraph("epsilon", 150);
  const chunks = chunkText(text);

  for (const chunk of chunks) {
    if (chunk.start > 0) assert.match(text[chunk.start - 1], /\s/);
    if (chunk.end < text.length) assert.match(text[chunk.end], /\s/);
  }
});

test("text with no whitespace at all still chunks (hard cuts) and terminates", () => {
  const text = "x".repeat(5000);
  const chunks = chunkText(text);
  assert.ok(chunks.length >= 5);
  assert.equal(chunks.map((c) => c.text.length).reduce((a, b) => a + b, 0) >= 5000, true);
  for (const chunk of chunks) assert.ok(chunk.text.length <= CHUNKER_CONFIG.TARGET_CHARS);
});

test("is deterministic", () => {
  const text = paragraph("zeta", 80);
  assert.deepEqual(chunkText(text), chunkText(text));
});
