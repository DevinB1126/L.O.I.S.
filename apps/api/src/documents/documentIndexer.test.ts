// Documents v1B — indexer tests: chunk + embed + persist, status tracking,
// staleness, failure handling, and cleanup on delete. Offline: embedding is
// replaced with a deterministic fake, and all data lives in a temp dir.

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "fs";
import path from "path";
import { addDocument, deleteDocument, getDocumentById } from "./documentService";
import { readChunkFile, writeChunkFile } from "./documentChunkStore";
import {
  indexDocument,
  isDocumentIndexStale,
  backfillDocumentIndex,
  __setEmbedForTesting,
  __resetEmbedForTesting,
} from "./documentIndexer";
import { fakeEmbedTexts, withTempDocuments } from "./documentTestUtils";

const LONG_TEXT = Array.from({ length: 60 }, (_, i) => `Paragraph ${i} explains the Valour card game rules in detail.`).join("\n\n");

async function upload(name: string, text: string, projectId: string | null = null) {
  return addDocument({ originalName: name, mimeType: "text/plain", buffer: Buffer.from(text, "utf-8"), projectId });
}

test("a new ready document starts as pending and becomes indexed with stored chunks", async () => {
  __setEmbedForTesting(fakeEmbedTexts);
  try {
    await withTempDocuments(async () => {
      const doc = await upload("rules.txt", LONG_TEXT);
      assert.equal(doc.indexStatus, "pending");
      assert.equal(isDocumentIndexStale(doc), true);

      assert.equal(await indexDocument(doc.id), "indexed");

      const after = getDocumentById(doc.id)!;
      assert.equal(after.indexStatus, "indexed");
      assert.ok((after.chunkCount ?? 0) > 1);
      assert.ok(after.indexedAt);

      const file = readChunkFile(doc.id)!;
      assert.equal(file.chunks.length, after.chunkCount);
      assert.equal(file.contentHash, doc.contentHash);
      assert.ok(file.chunks.every((c) => c.embedding.length > 0));
      assert.equal(isDocumentIndexStale(after), false);
    });
  } finally {
    __resetEmbedForTesting();
  }
});

test("embedding failure marks the document failed (not indexed) and leaves no chunk file", async () => {
  __setEmbedForTesting(async () => {
    throw new Error("Ollama is down");
  });
  try {
    await withTempDocuments(async () => {
      const doc = await upload("notes.txt", "Some notes about the project.");
      assert.equal(await indexDocument(doc.id), "failed");

      const after = getDocumentById(doc.id)!;
      assert.equal(after.indexStatus, "failed");
      assert.match(after.indexError ?? "", /Ollama is down/);
      assert.equal(readChunkFile(doc.id), null);
      // Still stale → the next startup backfill retries it.
      assert.equal(isDocumentIndexStale(after), true);
    });
  } finally {
    __resetEmbedForTesting();
  }
});

test("backfill indexes only documents that are missing or stale", async () => {
  let calls = 0;
  __setEmbedForTesting(async (texts) => {
    calls++;
    return fakeEmbedTexts(texts);
  });
  try {
    await withTempDocuments(async () => {
      const a = await upload("a.txt", "Alpha document text.");
      const b = await upload("b.txt", "Beta document text.");
      await indexDocument(a.id);
      calls = 0;

      const result = await backfillDocumentIndex();
      assert.deepEqual(result, { queued: 1, indexed: 1, failed: 0 });
      assert.equal(calls, 1);
      assert.equal(getDocumentById(b.id)!.indexStatus, "indexed");

      assert.deepEqual(await backfillDocumentIndex(), { queued: 0, indexed: 0, failed: 0 });
    });
  } finally {
    __resetEmbedForTesting();
  }
});

test("chunks built with a different embedding model or chunker version are stale", async () => {
  __setEmbedForTesting(fakeEmbedTexts);
  try {
    await withTempDocuments(async () => {
      const doc = await upload("a.txt", "Alpha document text.");
      await indexDocument(doc.id);
      const file = readChunkFile(doc.id)!;

      writeChunkFile({ ...file, embeddingModel: "some-old-model" });
      assert.equal(isDocumentIndexStale(getDocumentById(doc.id)!), true);

      writeChunkFile({ ...file, chunkerVersion: file.chunkerVersion - 1 });
      assert.equal(isDocumentIndexStale(getDocumentById(doc.id)!), true);

      writeChunkFile(file);
      assert.equal(isDocumentIndexStale(getDocumentById(doc.id)!), false);
    });
  } finally {
    __resetEmbedForTesting();
  }
});

test("deleting a document removes its chunk file", async () => {
  __setEmbedForTesting(fakeEmbedTexts);
  try {
    await withTempDocuments(async (dir) => {
      const doc = await upload("a.txt", "Alpha document text.");
      await indexDocument(doc.id);
      assert.ok(fs.existsSync(path.join(dir, "chunks", `${doc.id}.json`)));

      assert.equal(deleteDocument(doc.id), true);
      assert.equal(fs.existsSync(path.join(dir, "chunks", `${doc.id}.json`)), false);
      assert.equal(readChunkFile(doc.id), null);
    });
  } finally {
    __resetEmbedForTesting();
  }
});

test("a document deleted while indexing is in flight leaves no orphaned chunks", async () => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => (release = resolve));

  __setEmbedForTesting(async (texts) => {
    await gate;
    return fakeEmbedTexts(texts);
  });
  try {
    await withTempDocuments(async (dir) => {
      const doc = await upload("a.txt", "Alpha document text.");
      const job = indexDocument(doc.id);

      await new Promise((r) => setImmediate(r));
      deleteDocument(doc.id);
      release();

      assert.equal(await job, "skipped");
      assert.equal(fs.existsSync(path.join(dir, "chunks", `${doc.id}.json`)), false);
    });
  } finally {
    __resetEmbedForTesting();
  }
});

test("indexing the same document twice concurrently runs only one job", async () => {
  let calls = 0;
  __setEmbedForTesting(async (texts) => {
    calls++;
    return fakeEmbedTexts(texts);
  });
  try {
    await withTempDocuments(async () => {
      const doc = await upload("a.txt", "Alpha document text.");
      const [first, second] = await Promise.all([indexDocument(doc.id), indexDocument(doc.id)]);
      assert.equal(first, "indexed");
      assert.equal(second, "indexed");
      assert.equal(calls, 1);
    });
  } finally {
    __resetEmbedForTesting();
  }
});

test("documents whose extraction failed are skipped, not indexed", async () => {
  __setEmbedForTesting(fakeEmbedTexts);
  try {
    await withTempDocuments(async () => {
      const doc = await addDocument({
        originalName: "broken.json",
        mimeType: "application/json",
        buffer: Buffer.from("{ not valid json", "utf-8"),
      });
      assert.equal(doc.status, "error");
      assert.equal(isDocumentIndexStale(doc), false);
      assert.equal(await indexDocument(doc.id), "skipped");
    });
  } finally {
    __resetEmbedForTesting();
  }
});
