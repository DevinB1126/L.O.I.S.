// Project-only scope — decides whether a message inside a project chat is
// explicitly asking LOIS/IGNIS to look beyond the current project.
//
// Default inside a project: retrieval (memories and documents) is limited
// to that project. Global memories/documents are only searched when the
// message clearly asks for it — e.g. "check my global memory", "look
// globally", "search across all my projects", "outside this project".
// Another project's data is never searched either way.
//
// Deterministic and deliberately conservative: a false positive pulls in
// global context the user didn't ask for, which is exactly what this rule
// exists to prevent, so incidental uses of "global" (e.g. "global state",
// "global warming") don't count on their own.

const GLOBAL_SCOPE_PATTERNS: RegExp[] = [
  // "look/search/check ... globally / everywhere / across all ... / outside this project"
  /\b(look|search|check|use|pull|include|consult|go|dig|scan|reference)\w*\b[^.?!\n]{0,40}\b(globally|everywhere|across (all|every|each)\b|outside (of )?(this|the|my) project|beyond (this|the) project|in all (of )?my projects|from all (of )?my)/i,
  // "global memory / memories / context / documents / knowledge / scope"
  /\bglobal (memory|memories|context|docs?|documents?|files|notes|knowledge|scope|search|info|information)\b/i,
  // "all of my memories/projects/documents", "everything you know about me"
  /\ball (of )?my (memories|projects|documents|docs|files|notes|context)\b/i,
  /\beverything you (know|remember|have)\b/i,
  // "from other projects", "in my other projects"
  /\b(from|in|across) (my |the )?other projects?\b/i,
];

export function requestsGlobalScope(message: string): boolean {
  if (typeof message !== "string" || message.trim().length === 0) return false;
  return GLOBAL_SCOPE_PATTERNS.some((pattern) => pattern.test(message));
}
