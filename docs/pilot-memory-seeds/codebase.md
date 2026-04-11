---
description: Letta Code codebase knowledge for recursive decomposition — key subsystems, constraints, and patterns relevant to decomposition decisions.
---

# Letta Code Codebase Knowledge

## Architecture Overview

- `src/index.ts` — CLI bootstrap, arg parsing, interactive vs headless routing
- `src/cli/App.tsx` — main Ink TUI, fragile and wide-reaching
- `src/agent/` — agent creation, memory/memfs, skill discovery, model wiring
- `src/tools/` — tool registry, toolset selection, implementations
- `src/permissions/` — permission modes, rule matching, approval analysis
- `src/agent/subagents/` — subagent configs, spawn pipeline, model resolution

## Recursive Delegation Internals

- `src/tools/impl/Task.ts` — Task tool entry; validates args, chooses foreground/background, calls `spawnSubagent()`
- `src/agent/subagents/manager.ts` — spawn pipeline; builds CLI args, sets child env (including depth/budget metadata), spawns headless child process, captures result/token usage
- `src/agent/subagents/builtin/*.md` — built-in subagent configs with `tools:` lists that gate recursion
- `src/tools/impl/process_manager.ts` — background task concurrency limits (separate from recursion depth)

## Key Constraints

- Subagents are independent headless processes. State is communicated via env and streamed JSON events, not shared memory.
- Depth and budget propagate through env (`LETTA_TASK_DEPTH`, `LETTA_TASK_MAX_DEPTH`, `LETTA_TASK_BUDGET_TOKENS`).
- `buildSubagentChildEnv()` in `manager.ts` is the single place where child env is constructed — testable pure function.
- `general-purpose` and `fork` are the only built-ins with `Task` access (recursive delegation).
- Background task concurrency is limited by `process_manager.ts` independently of recursion depth.

## Test Patterns

- Tests live in `src/tests/` (unit) and `src/integration-tests/` (API-dependent).
- Subagent wiring tests use dependency injection via `deps` parameter for `spawnSubagentImpl`, etc.
- Built-in config tests verify frontmatter parsing and tool lists.
- Manager tests for model resolution and arg building are in `src/tests/agent/subagent-model-resolution.test.ts`.
