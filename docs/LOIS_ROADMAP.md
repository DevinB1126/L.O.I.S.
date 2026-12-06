# L.O.I.S. & I.G.N.I.S. Roadmap

_Last updated: 2026-12-05._

Development follows small verified passes (v1A → verify → v1B → verify).
See the project's vision doc for the full end-state architecture.

---

## Health check (2026-12-05)

- Backend tests: 352 / 352 passing (after speed pass 2)
- `apps/api` production build (`tsc`): clean
- `apps/web` production build (`tsc -b && vite build`): clean
- Ollama models installed locally: `llama3.1` (chat), `nomic-embed-text` (embeddings)

---

## Implemented

### Foundation (June 2026 — v1 beta, on `main`)
- [x] Express + TypeScript API, React + Vite HUD (monorepo)
- [x] Local inference via Ollama, streaming chat responses
- [x] LOIS / IGNIS agents with distinct themes and voices
- [x] Voice input (Web Speech), voice output, stop speaking, voice state machine
- [x] Living HUD: ambient states, animated orb, focused navigation views
- [x] Goals v2: IDs, complete, delete
- [x] Calendar v2: event deletion
- [x] Memory v3 controls: fact deletion and management UI
- [x] Conversation persistence and clearing

### Memory v2 (Sept 2026)
- [x] Structured memory records: category, importance, pinned, source, scope, projectId
- [x] Conservative automatic extraction + duplicate detection
- [x] Hybrid lexical + semantic retrieval with local embeddings
- [x] Embedding staleness tracking
- [x] Search / edit / pin UI
- [x] Migrations with backup snapshots and corrupt-file quarantine

### Projects v1A (Sept 2026)
- [x] Projects as context boundaries (name, description, instructions, summary)
- [x] Multiple chats per project with stable conversation IDs
- [x] Project-scoped memory retrieval (global + current project, never other projects)
- [x] Project-aware prompt assembly with labeled sections

### Documents v1A (Sept 2026)
- [x] Upload + text extraction: PDF, DOCX, MD, TXT, JSON, CSV, source code
- [x] Documents view, project assignment

### Reasoning, Chat UX, Performance (Sept 2026)
- [x] Prompt sections: SYSTEM / PROJECT / MEMORY / CONVERSATION / CURRENT USER REQUEST
- [x] Markdown rendering, new composer, compact orb
- [x] Dev request-pipeline timing, Ollama keep_alive and parameter tuning
- [x] Ollama Scheduler v1: priority lanes so chat never waits behind background work

### Documents v1B: document retrieval (Dec 2026)
- [x] Chunking (~1,200 chars, ~200 overlap, natural boundaries)
- [x] Background chunk embedding (scheduler BACKGROUND lane, small batches, 60s timeout)
- [x] Per-document chunk store (`data/documents/chunks/`), removed with the document
- [x] Startup re-index of missing/stale chunks (model, chunker version, content)
- [x] Project-only scope: in a project chat, memories and documents come only from
      that project unless the message explicitly asks to look globally; another
      project's data is never searched
- [x] Section continuity: the chunk continuing the best match's section is preferred
- [x] Hybrid scoring (query coverage + semantic), calibrated on real documents
- [x] One query embedding per message, shared by memory and document retrieval
- [x] Duplicate uploads searched once; relative score window
- [x] "Relevant Documents" prompt section with document-name citation rule
- [x] Documents view shows Searchable / Indexing / Not searchable
- [x] Chat context window raised to 6,144 tokens

### Speed pass v1 (Dec 2026)
Measured on this Mac (Intel, CPU-only, llama3.1 8B Q4): prompt reading ~26
tokens/s, generation ~3.9 tokens/s; a cached prompt prefix is reused almost
for free (3,000 tokens: 116s cold vs 1.7s cached).
- [x] Project instructions: only the first ~4,000 chars go in every prompt;
      the rest is indexed and retrieved by relevance ("Relevant Project
      Instructions"). Fixed ValourTCG/Eryndor overflowing the 6,144-token
      context. Prompt opening per project: 11k-40k chars → ~7k chars.
- [x] Stable prompt prefix shared by chat and a new warm-up (`POST /warm`),
      called when a chat is opened or the agent switched
- [x] Model keep-alive 30m → 4h (prompt cache survives longer)
- [x] Per-agent answer caps (LOIS 450, IGNIS 700 tokens) + concise-by-default rule
- [x] Cache-friendly prompt order: persona → project → profile/goals/calendar →
      history → per-message retrieved context → request, so each turn only
      appends to an already-cached prefix; warm-up includes the open chat's history

### Action Execution Layer v1 (Sept 2026)
- [x] Typed actions: calendar.create/delete, goal.create/complete/delete, goals.replace, memory.create
- [x] Deterministic action extraction (no extra LLM call), real date + recurrence parsing
- [x] Single executor: success is only reported after a real mutation
- [x] Out-of-band action results to the frontend; refresh only after success

---

## Known issues / technical debt

- [ ] Profile favoriteColor (canonical profile fields) not updating in Memory Snapshot
- [ ] Old commits containing `memory.json` remain reachable through GitHub pull requests #1/#2 (history rewritten 2026-12-05; needs GitHub Support or a private repo)
- [ ] Documents view doesn't auto-refresh while indexing (reopen the view to see "Searchable")
- [ ] Deprecated non-streaming `/chat` route still present

---

## Next

### Next (pick one per pass)
- [ ] Conversation search / semantic retrieval across a project's chats
- [ ] Goals → Tasks (priority, due date, project, status)
- [ ] Calendar: today/tomorrow views, daily agenda summary
- [ ] Profile state fix (canonical fields)

---

## Later

- **Agent layer:** tool registry, intent-based LOIS/IGNIS routing, permission levels, audit trail
- **Execution layer (IGNIS):** file, terminal and git tools with approval gates
- **Productivity:** notes, external calendar sync, email
- **Voice v2:** local STT/TTS (whisper.cpp, Piper/Kokoro), interruption, wake word
- **Ambient:** briefings, scheduled agents, real system telemetry
- **Ecosystem:** desktop shell, home intelligence node, HALO/CATALYST integration
