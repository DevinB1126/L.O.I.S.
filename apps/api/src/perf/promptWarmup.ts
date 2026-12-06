// Speed pass: pre-loads the stable prompt prefix (persona + rules + project
// context) into Ollama's prompt cache when Devin opens a chat, so his first
// message doesn't pay for reading it. Measured on CPU: ~26 tokens/s to read
// a prompt cold vs ~1.7s for a cached 3,000-token prefix.
//
// Runs at BACKGROUND priority, so a real chat request preempts it (and then
// simply reads the prefix itself, as it would have anyway). Identical
// prefixes are deduplicated for a while, since re-warming a prefix Ollama
// already has is wasted work.

import crypto from "crypto";
import { AgentName, buildStablePromptPrefix } from "../agents/agentPrompt";
import { projectPromptContextFor } from "../conversations/agentContext";
import { getProjectById } from "../projects/projectService";
import { warmOllamaPrefix } from "../providers/ollamaProvider";
import { scheduleOllamaTask, OllamaPriority } from "./ollamaScheduler";

/** Don't re-warm the same prefix within this window. */
const REWARM_AFTER_MS = 10 * 60 * 1000;

const lastWarmed = new Map<string, number>();
const inFlight = new Set<string>();

export type WarmupResult = "warmed" | "skipped-recent" | "skipped-in-flight" | "not-found" | "failed";

export function buildWarmupPrefix(agent: AgentName, projectId: string | null): string | null {
  if (projectId === null) return buildStablePromptPrefix(agent, null);

  const project = getProjectById(projectId);
  if (!project) return null;

  return buildStablePromptPrefix(agent, projectPromptContextFor(project));
}

export async function warmPromptPrefix(agent: AgentName, projectId: string | null, now = Date.now()): Promise<WarmupResult> {
  const prefix = buildWarmupPrefix(agent, projectId);
  if (prefix === null) return "not-found";

  const key = crypto.createHash("sha256").update(prefix).digest("hex");

  const where = `agent=${agent} project=${projectId ? projectId.slice(0, 8) : "global"}`;

  if (inFlight.has(key)) {
    console.log(`[warmup] ${where} already warming`);
    return "skipped-in-flight";
  }
  const last = lastWarmed.get(key);
  if (last !== undefined && now - last < REWARM_AFTER_MS) {
    console.log(`[warmup] ${where} already warm (warmed ${Math.round((now - last) / 1000)}s ago)`);
    return "skipped-recent";
  }

  console.log(`[warmup] ${where} started`);

  inFlight.add(key);
  const started = Date.now();

  try {
    await scheduleOllamaTask("prompt-warmup", OllamaPriority.BACKGROUND, (signal) => warmOllamaPrefix(prefix, signal));
    lastWarmed.set(key, Date.now());
    console.log(`[warmup] ${where} ready (prefixChars=${prefix.length}, took=${Date.now() - started}ms)`);
    return "warmed";
  } catch (error) {
    // Preempted by a real chat request, or Ollama unavailable — either way
    // harmless: the next chat request reads the prefix itself.
    console.log(`[warmup] skipped (${error instanceof Error ? error.message : String(error)})`);
    return "failed";
  } finally {
    inFlight.delete(key);
  }
}

export function __resetWarmupStateForTesting(): void {
  lastWarmed.clear();
  inFlight.clear();
}
