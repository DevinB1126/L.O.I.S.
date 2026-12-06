import type { ChatMessage } from "./conversationService";

// When Devin re-asks a question already asked in this conversation, the
// earlier ask(s) and the reply that followed are dropped from the history
// sent to the model. Live testing showed llama3.1 copies its earlier answer
// word for word when the identical question + answer are in the history —
// even with an explicit "don't copy" instruction — so a stale or wrong
// answer gets repeated forever. Dropping the old exchange forces a fresh
// answer from the current memory/document context. The stored transcript
// itself is never modified; this only affects what goes into the prompt.

function normalize(text: string): string {
  return text
    .toLowerCase()
    .replace(/\s+/g, " ")
    .replace(/[\s.?!]+$/, "")
    .trim();
}

export function dropRepeatedExchanges(messages: ChatMessage[], currentMessage: string): ChatMessage[] {
  const target = normalize(currentMessage ?? "");
  if (!target) return messages;

  const kept: ChatMessage[] = [];
  let skipping = false;

  for (const message of messages) {
    if (message.role === "user") {
      skipping = normalize(message.text) === target;
      if (skipping) continue;
    } else if (skipping) {
      continue; // the reply(ies) to a repeated question
    }
    kept.push(message);
  }

  return kept;
}
