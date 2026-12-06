import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "fs";
import os from "os";
import path from "path";
import { splitProjectInstructions, PROJECT_INSTRUCTIONS_CONFIG } from "./projectInstructions";
import {
  __setProjectDataDirForTesting,
  __resetProjectDataDirForTesting,
  initProjectStorage,
  createProject,
  updateProject,
} from "./projectService";
import { __setChunksDirForTesting, __resetChunksDirForTesting, readChunkFile } from "../documents/documentChunkStore";
import { __setEmbedForTesting, __resetEmbedForTesting } from "../documents/documentIndexer";
import { fakeEmbed, fakeEmbedTexts } from "../documents/documentTestUtils";
import {
  indexProjectInstructions,
  isProjectInstructionsIndexStale,
  retrieveProjectInstructionExcerpts,
  formatInstructionExcerpts,
  instructionsChunkId,
} from "./projectInstructionsIndex";
import { buildAgentPrompt, buildStablePromptPrefix } from "../agents/agentPrompt";
import { projectPromptContextFor } from "../conversations/agentContext";

const section = (title: string, body: string) => `# ${title}\n\n${Array.from({ length: 14 }, () => body).join(" ")}`;
const LONG = [
  section("Identity", "This project builds the Valour trading card game platform with real-time multiplayer."),
  section("Rules", "Starting LP is 8000 and each player draws five cards at the start of the duel."),
  section("Style", "Use concise technical explanations and TypeScript for all backend examples."),
  section("Deck building", "Decks contain forty to sixty cards with at most three copies of any card."),
  section("Factions", "The Ember Covenant and the Tidebound Accord are the two founding factions of Valour."),
  section("Release", "The closed beta ships after the matchmaking service passes load testing."),
].join("\n\n");

test("short instructions are kept whole", () => {
  const split = splitProjectInstructions("Be concise.");
  assert.equal(split.head, "Be concise.");
  assert.equal(split.rest, "");
});

test("long instructions are split at a paragraph break within the head budget", () => {
  const split = splitProjectInstructions(LONG);
  assert.ok(LONG.length > PROJECT_INSTRUCTIONS_CONFIG.HEAD_MAX_CHARS);
  assert.ok(split.head.length <= PROJECT_INSTRUCTIONS_CONFIG.HEAD_MAX_CHARS);
  assert.ok(split.head.length >= PROJECT_INSTRUCTIONS_CONFIG.HEAD_MIN_CHARS);
  assert.ok(split.rest.startsWith("# "), "rest should begin at a section heading");
  assert.equal(LONG.slice(0, split.restOffset).trimEnd(), split.head);
  assert.equal(LONG.slice(split.restOffset), split.rest);
});

async function withProjectEnv(run: () => Promise<void>) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lois-projinstr-test-"));
  __setProjectDataDirForTesting(path.join(dir, "projects"));
  __setChunksDirForTesting(path.join(dir, "chunks"));
  __setEmbedForTesting(fakeEmbedTexts);
  initProjectStorage();
  try {
    await run();
  } finally {
    __resetEmbedForTesting();
    __resetChunksDirForTesting();
    __resetProjectDataDirForTesting();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test("the overflow is indexed and relevant parts are retrieved per question", async () => {
  await withProjectEnv(async () => {
    const result = createProject({ name: "ValourTCG", instructions: LONG });
    assert.ok(result.ok);
    const project = result.project;

    assert.equal(isProjectInstructionsIndexStale(project), true);
    assert.equal(await indexProjectInstructions(project.id), "indexed");
    assert.equal(isProjectInstructionsIndexStale(project), false);

    const q = "What are the founding factions Ember Covenant Tidebound Accord?";
    const excerpts = retrieveProjectInstructionExcerpts(q, project, fakeEmbed(q));
    assert.ok(excerpts.length >= 1);
    assert.match(excerpts[0].text, /Ember Covenant/);
    assert.match(formatInstructionExcerpts(excerpts), /^\[From the full project instructions\]\n/);

    // Text that's already in the head is never retrieved again.
    const { head } = splitProjectInstructions(LONG);
    for (const e of excerpts) assert.ok(!head.includes(e.text));
  });
});

test("editing instructions makes the index stale; short instructions remove it", async () => {
  await withProjectEnv(async () => {
    const result = createProject({ name: "P", instructions: LONG });
    assert.ok(result.ok);
    await indexProjectInstructions(result.project.id);

    const edited = updateProject(result.project.id, { instructions: LONG + "\n\n# New\n\nA new section." });
    assert.ok(edited.ok);
    assert.equal(isProjectInstructionsIndexStale(edited.project), true);

    const shortened = updateProject(result.project.id, { instructions: "Be concise." });
    assert.ok(shortened.ok);
    assert.equal(await indexProjectInstructions(result.project.id), "skipped");
    assert.equal(readChunkFile(instructionsChunkId(result.project.id)), null);
    assert.deepEqual(retrieveProjectInstructionExcerpts("anything at all", shortened.project, null), []);
  });
});

test("prompt uses only the head of long instructions and says the rest is retrieved", async () => {
  await withProjectEnv(async () => {
    const result = createProject({ name: "ValourTCG", instructions: LONG });
    assert.ok(result.ok);
    const ctx = projectPromptContextFor(result.project);

    assert.equal(ctx.instructionsTruncated, true);
    const prompt = buildAgentPrompt("lois", "hi", "memory", "history", ctx);
    assert.ok(!prompt.includes("Tidebound Accord"), "overflow text must not be in the prompt head");
    assert.match(prompt, /Relevant Project Instructions/);
  });
});

test("the warm-up prefix is exactly the start of the real prompt", () => {
  const project = { name: "P", description: "d", instructions: "Be concise." };
  for (const agent of ["lois", "ignis"] as const) {
    const prefix = buildStablePromptPrefix(agent, project);
    assert.ok(buildAgentPrompt(agent, "question", "memory ctx", "history", project).startsWith(prefix));
    assert.ok(buildAgentPrompt(agent, "question", "memory ctx", "history", null).startsWith(buildStablePromptPrefix(agent, null)));
  }
});
