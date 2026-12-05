import { test } from "node:test";
import assert from "node:assert/strict";
import { requestsGlobalScope } from "./scopeIntent";

test("explicit requests to look globally are recognized", () => {
  for (const message of [
    "Check my global memory for my favorite editor",
    "Look globally: what do you know about my job history?",
    "Can you search everywhere for what I said about Valour?",
    "Search across all my projects for the deployment notes",
    "Use the global documents too",
    "What do you know about me from all of my memories?",
    "Tell me everything you know about my resume",
    "Pull in context from my other projects",
    "Look outside this project for the LP rules",
  ]) {
    assert.equal(requestsGlobalScope(message), true, message);
  }
});

test("ordinary project questions stay project-only", () => {
  for (const message of [
    "What does the vision doc say about permission levels?",
    "How should I manage global state in React?",
    "Explain global warming in one paragraph",
    "What's the starting LP in Valour?",
    "Look at this error and tell me what's wrong",
    "",
  ]) {
    assert.equal(requestsGlobalScope(message), false, message);
  }
});
