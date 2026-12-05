# L.O.I.S. & I.G.N.I.S. Roadmap

_Last updated: 2026-12-05. Status reflects the `feature/ollama-scheduler-v1`
branch (not yet merged to `main`)._

Development follows small verified passes (v1A → verify → v1B → verify).
See the project's vision doc for the full end-state architecture.

---

## Health check (2026-12-05)

- Backend tests: 305 / 305 passing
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

### Action Execution Layer v1 (Sept 2026)
- [x] Typed actions: calendar.create/delete, goal.create/complete/delete, goals.replace, memory.create
- [x] Deterministic action extraction (no extra LLM call), real date + recurrence parsing
- [x] Single executor: success is only reported after a real mutation
- [x] Out-of-band action results to the frontend; refresh only after success

---

## Known issues / technical debt

- [ ] Profile favoriteColor (canonical profile fields) not updating in Memory Snapshot
- [ ] `memory.json` was committed in earlier history of a public repo (untracked as of 2026-12-05; history still contains it)
- [ ] `feature/ollama-scheduler-v1` not merged to `main`
- [ ] Deprecated non-streaming `/chat` route still present

---

## Next

### 1. Documents v1B: document retrieval (RAG) — **next feature**
- [ ] Chunk extracted text
- [ ] Embed chunks as background-lane scheduler work
- [ ] Project-scoped chunk retrieval (semantic + lexical)
- [ ] Inject relevant chunks into the prompt's document-context section
- [ ] Cite source document in answers
- [ ] Re-index on document update/delete

### 2. Then (pick one per pass)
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
