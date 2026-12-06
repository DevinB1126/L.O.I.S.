import { test } from "node:test";
import assert from "node:assert/strict";
import { dropRepeatedExchanges } from "./historyFilter";
import type { ChatMessage } from "./conversationService";

const msg = (role: "user" | "assistant", text: string): ChatMessage => ({ role, text, timestamp: "t" } as ChatMessage);

test("drops earlier asks of the same question and the replies that followed", () => {
  const history = [
    msg("user", "What does the vision doc say about permission levels?"),
    msg("assistant", "old wrong answer"),
    msg("user", "Thanks. What about voice?"),
    msg("assistant", "voice answer"),
    msg("user", "what does the vision doc say about permission levels"),
    msg("assistant", "old copied answer"),
  ];

  const kept = dropRepeatedExchanges(history, "What does the vision doc say about permission levels?  ");
  assert.deepEqual(kept.map((m) => m.text), ["Thanks. What about voice?", "voice answer"]);
});

test("leaves history untouched for a new question", () => {
  const history = [msg("user", "Hi"), msg("assistant", "Hello")];
  assert.deepEqual(dropRepeatedExchanges(history, "What's on my calendar?"), history);
  assert.deepEqual(dropRepeatedExchanges(history, ""), history);
});
