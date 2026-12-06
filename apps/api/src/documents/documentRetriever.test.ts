// Documents v1B — retrieval tests: scope isolation, ranking, budgets,
// lexical fallback, stale-chunk handling and prompt formatting. Offline:
// fake bag-of-words embeddings, temp data dir.

import { test } from "node:test";
import assert from "node:assert/strict";
import { addDocument, getDocumentById } from "./documentService";
import { readChunkFile, writeChunkFile } from "./documentChunkStore";
import { indexDocument, __setEmbedForTesting, __resetEmbedForTesting } from "./documentIndexer";
import {
  retrieveRelevantDocumentChunks,
  filterDocumentsByScope,
  formatRetrievedDocumentChunks,
  DOCUMENT_RETRIEVAL_CONFIG,
} from "./documentRetriever";
import { fakeEmbed, fakeEmbedTexts, withTempDocuments } from "./documentTestUtils";

const PROJECT_A = "11111111-1111-1111-1111-111111111111";
const PROJECT_B = "22222222-2222-2222-2222-222222222222";

async function indexed(name: string, text: string, projectId: string | null = null) {
  const doc = await addDocument({ originalName: name, mimeType: "text/plain", buffer: Buffer.from(text, "utf-8"), projectId });
  await indexDocument(doc.id);
  return getDocumentById(doc.id)!;
}

function retrieve(message: string, projectId: string | null, semantic = true, includeGlobal = false) {
  return retrieveRelevantDocumentChunks({ message, projectId, queryVector: semantic ? fakeEmbed(message) : null, includeGlobal });
}

async function withSetup(run: () => Promise<void>) {
  __setEmbedForTesting(fakeEmbedTexts);
  try {
    await withTempDocuments(run);
  } finally {
    __resetEmbedForTesting();
  }
}

test("scope filter: project chat sees only its own docs by default, + global when asked, never another project's", () => {
  const docs = [
    { id: "g", projectId: null },
    { id: "a", projectId: PROJECT_A },
    { id: "b", projectId: PROJECT_B },
    { id: "u" }, // legacy record without projectId → global
  ] as never[];

  assert.deepEqual(filterDocumentsByScope(docs, PROJECT_A).map((d: { id: string }) => d.id), ["a"]);
  assert.deepEqual(filterDocumentsByScope(docs, PROJECT_A, true).map((d: { id: string }) => d.id), ["g", "a", "u"]);
  assert.deepEqual(filterDocumentsByScope(docs, null).map((d: { id: string }) => d.id), ["g", "u"]);
  assert.deepEqual(filterDocumentsByScope(docs, null, true).map((d: { id: string }) => d.id), ["g", "u"]);
});

test("retrieves the relevant excerpt and labels it with the document name", async () => {
  await withSetup(async () => {
    await indexed("valour-rules.txt", "Valour starting LP is 8000. Each player draws five cards at the start of the duel.");
    await indexed("grocery.txt", "Buy eggs, milk, bread and coffee on Saturday morning.");

    const result = retrieve("What is the starting LP in Valour?", null);
    assert.equal(result.selected.length, 1);
    assert.equal(result.selected[0].documentName, "valour-rules.txt");

    const formatted = formatRetrievedDocumentChunks(result.selected);
    assert.match(formatted, /\[Document: "valour-rules\.txt"\]/);
    assert.doesNotMatch(formatted, /excerpt/i);
    assert.match(formatted, /starting LP is 8000/);
  });
});

test("another project's documents are never retrieved, even when they match best", async () => {
  await withSetup(async () => {
    await indexed("b-secret.txt", "Valour starting LP is 8000 in project B.", PROJECT_B);

    assert.equal(retrieve("Valour starting LP", PROJECT_A).selected.length, 0);
    assert.equal(retrieve("Valour starting LP", PROJECT_A, true, true).selected.length, 0);
    assert.equal(retrieve("Valour starting LP", null).selected.length, 0);
    assert.equal(retrieve("Valour starting LP", PROJECT_B).selected.length, 1);
  });
});

test("global documents are NOT searched in a project chat unless global scope is requested", async () => {
  await withSetup(async () => {
    await indexed("global-notes.txt", "Valour starting LP is 8000.");
    assert.equal(retrieve("Valour starting LP", PROJECT_A).selected.length, 0);
    assert.equal(retrieve("Valour starting LP", PROJECT_A, true, true).selected.length, 1);
    assert.equal(retrieve("Valour starting LP", null).selected.length, 1);
  });
});

test("unrelated questions retrieve nothing", async () => {
  await withSetup(async () => {
    await indexed("valour-rules.txt", "Valour starting LP is 8000. Each player draws five cards.");
    assert.equal(retrieve("What is the capital of France?", null).selected.length, 0);
    assert.equal(retrieve("   ", null).selected.length, 0);
  });
});

test("lexical-only fallback works when no query vector is available", async () => {
  await withSetup(async () => {
    await indexed("valour-rules.txt", "Valour starting LP is 8000. Each player draws five cards.");
    const result = retrieve("Valour starting LP", null, false);
    assert.equal(result.selected.length, 1);
    assert.equal(result.selected[0].score.semantic, 0);
  });
});

test("respects the chunk-count, per-document and character budgets", async () => {
  await withSetup(async () => {
    const section = (n: number) =>
      `Section ${n}. ` + Array.from({ length: 14 }, () => "The Valour deck building rules allow forty cards in a deck.").join(" ");
    const big = Array.from({ length: 8 }, (_, i) => section(i)).join("\n\n");

    await indexed("deck-rules-1.txt", big);
    await indexed("deck-rules-2.txt", big);
    await indexed("deck-rules-3.txt", big);

    const result = retrieve("Valour deck building rules forty cards", null);
    assert.ok(result.candidateChunks > DOCUMENT_RETRIEVAL_CONFIG.MAX_CHUNKS);
    assert.ok(result.selected.length <= DOCUMENT_RETRIEVAL_CONFIG.MAX_CHUNKS);

    const perDoc = new Map<string, number>();
    result.selected.forEach((c) => perDoc.set(c.documentId, (perDoc.get(c.documentId) ?? 0) + 1));
    for (const count of perDoc.values()) assert.ok(count <= DOCUMENT_RETRIEVAL_CONFIG.MAX_PER_DOCUMENT);

    const chars = result.selected.reduce((sum, c) => sum + c.text.length, 0);
    assert.ok(chars <= DOCUMENT_RETRIEVAL_CONFIG.MAX_CHARS);
  });
});

test("chunks built from older content or another embedding model are ignored", async () => {
  await withSetup(async () => {
    const doc = await indexed("valour-rules.txt", "Valour starting LP is 8000.");
    const file = readChunkFile(doc.id)!;

    writeChunkFile({ ...file, embeddingModel: "some-old-model" });
    assert.equal(retrieve("Valour starting LP", null).selected.length, 0);

    writeChunkFile({ ...file, contentHash: "different" });
    assert.equal(retrieve("Valour starting LP", null).selected.length, 0);

    writeChunkFile(file);
    assert.equal(retrieve("Valour starting LP", null).selected.length, 1);
  });
});

test("documents that haven't been indexed yet are skipped without errors", async () => {
  await withSetup(async () => {
    await addDocument({ originalName: "new.txt", mimeType: "text/plain", buffer: Buffer.from("Valour starting LP is 8000.") });
    const result = retrieve("Valour starting LP", null);
    assert.equal(result.selected.length, 0);
    assert.equal(result.searchedDocuments, 0);
  });
});

test("formatting nothing yields an empty string so the prompt section is omitted", () => {
  assert.equal(formatRetrievedDocumentChunks([]), "");
});

test("duplicate uploads of the same file only contribute one copy (the project copy)", async () => {
  await withSetup(async () => {
    const text = "Valour starting LP is 8000. Each player draws five cards.";
    await indexed("global-copy.txt", text);
    await indexed("project-copy.txt", text, PROJECT_A);

    const result = retrieve("Valour starting LP", PROJECT_A, true, true);
    assert.equal(result.selected.length, 1);
    assert.equal(result.selected[0].documentName, "project-copy.txt");
    assert.equal(result.searchedDocuments, 1);
  });
});

test("plural/singular variants of one word count as a single lexical match", async () => {
  await withSetup(async () => {
    // Only "actions" (as "action") and "lois" match; 2 of 5 words < 50% coverage.
    await indexed("calendar.txt", "LOIS should find a time for each action on the calendar.");
    const result = retrieve("LOIS approval risky actions before", null, false);
    assert.equal(result.selected.length, 0);
  });
});

test("only excerpts close to the best match are injected", async () => {
  await withSetup(async () => {
    await indexed("strong.txt", "Valour starting LP is 8000 and each Valour player starts with 8000 LP.");
    await indexed("weak.txt", "Valour is a card game. Players build decks and duel online with friends.");

    const result = retrieve("Valour starting LP 8000", null);
    assert.ok(result.candidateChunks >= 1);
    for (const chunk of result.selected) {
      assert.ok(result.selected[0].score.final - chunk.score.final <= DOCUMENT_RETRIEVAL_CONFIG.RELATIVE_WINDOW);
    }
    assert.equal(result.selected[0].documentName, "strong.txt");
  });
});

test("the chunk continuing the best match's section beats a similar neighbouring topic", async () => {
  await withSetup(async () => {
    // Each paragraph ~950 chars, so the chunker keeps one paragraph per chunk.
    const pad = (s: string) => s + " " + "Filler words keep this paragraph long enough to fill a chunk. ".repeat(14).trim();
    const text = [
      // best match: the query words three times
      pad("Permission architecture levels. Permission architecture levels. Permission architecture levels: zero read only."),
      // continuation of the same section: the query words once (weakest)
      pad("Permission architecture levels continued: level two draft, level three external execution."),
      pad("Unrelated planning notes about weekly reviews."),
      // a different topic: the query words twice (scores above the continuation)
      pad("Model routing permission architecture levels. Model routing permission architecture levels."),
    ].join("\n\n");

    await indexed("vision.txt", text);
    const result = retrieve("permission architecture levels", null);
    assert.equal(result.selected[0].chunkIndex, 0);
    assert.ok(result.selected.length >= 2);
    assert.equal(result.selected[1].chunkIndex, 1);
  });
});

test("adjacent excerpts from one section are joined under a single label, in document order", () => {
  const chunk = (documentId: string, chunkIndex: number, text: string) => ({
    documentId, documentName: `${documentId}.md`, chunkIndex, chunkCount: 10, text,
    score: { lexical: 1, semantic: 1, final: 1 },
  });
  const formatted = formatRetrievedDocumentChunks([
    chunk("vision", 33, "Levels 2-4"),
    chunk("vision", 32, "Levels 0-1"),
    chunk("other", 5, "Unrelated"),
  ]);

  assert.equal(formatted, '[Document: "vision.md"]\nLevels 0-1\nLevels 2-4\n\n[Document: "other.md"]\nUnrelated');
});

test("joining adjacent excerpts drops the overlapping text instead of repeating it", () => {
  const source = "Level 0 read only. Level 1 local actions. Level 2 drafts. Level 3 external execution.";
  const a = { start: 0, end: 57 };   // "...Level 2 drafts."
  const b = { start: 41, end: source.length }; // overlaps from "Level 2 drafts."
  const chunk = (i: number, r: { start: number; end: number }) => ({
    documentId: "v", documentName: "v.md", chunkIndex: i, chunkCount: 2,
    text: source.slice(r.start, r.end), start: r.start, end: r.end,
    score: { lexical: 1, semantic: 1, final: 1 },
  });

  const formatted = formatRetrievedDocumentChunks([chunk(0, a), chunk(1, b)]);
  assert.equal(formatted, `[Document: "v.md"]\n${source}`);
});
