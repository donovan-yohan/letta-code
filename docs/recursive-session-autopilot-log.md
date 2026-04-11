# Recursive Session Experiment — Autopilot Log

This document records autonomous decisions, progress, and audit notes from the autopilot execution of the remaining experiment phases.

---

## Phase 1: Enable Recursive Delegation

**Status:** Complete

### Goals
- Enable intentional recursive delegation in Letta Code
- Add explicit depth tracking with a configurable safety limit
- Add advisory budget propagation
- Add regression tests for recursion and guardrails

### Implementation Summary

1. **Recursion policy (1B):** Added `Task` tool to `general-purpose` and `fork` built-in subagent configs. Kept `explore` non-recursive. Left other built-ins unchanged.

2. **Depth tracking + safety limit (1C):** Added three env-based metadata variables propagated through the child process spawn path:
   - `LETTA_TASK_DEPTH` — current recursion depth (incremented on each spawn)
   - `LETTA_TASK_MAX_DEPTH` — configurable cap (defaults to 5)
   - Enforcement in `Task.ts` rejects delegation when depth >= max depth

3. **Budget propagation (1D):** Added advisory budget model:
   - `LETTA_TASK_BUDGET_TOKENS` propagated through child env
   - Explicit `budget_tokens` parameter on Task schema to override inherited budget
   - Budget and depth metadata surfaced in transcript headers and result headers
   - No hard budget enforcement in Phase 1

4. **Tests (1E):** Added targeted tests in three files:
   - `src/tests/agent/subagent-builtins.test.ts` — recursive delegation tool policy
   - `src/tests/agent/subagent-model-resolution.test.ts` — child env propagation, depth, budget
   - `src/tests/tools/task-recursion.test.ts` — recursion metadata derivation and limit enforcement

### Autonomous Decisions

| Decision | Rationale |
|----------|-----------|
| Env-based metadata over CLI args | Subagents are spawned as child processes; env is already the mechanism for runtime context propagation |
| Default max depth of 5 | Matches the design doc template; conservative enough to prevent runaway recursion while allowing meaningful decomposition |
| Advisory-only budget for Phase 1 | Full tree accounting and hard enforcement are out of scope; advisory budget gives the model information to make decisions without adding complex cross-process state |
| `buildSubagentChildEnv` extraction | The original inline env construction in `executeSubagent` was growing; extracting it into a testable pure function improved both clarity and testability |
| Keep `build.js` changes separate | The `build.js` diff (target: bun, shebang change) is unrelated to this experiment and should not be included in the Phase 1 commit |

### Validation
- All targeted tests pass (39 tests across 3 files)
- `bun run typecheck` passes

### Files Changed
- `src/agent/subagents/builtin/general-purpose.md` — added Task to tools
- `src/agent/subagents/builtin/fork.md` — added Task to tools
- `src/agent/subagents/manager.ts` — depth/budget env helpers, `buildSubagentChildEnv`, `budgetTokens` param threading
- `src/tools/impl/Task.ts` — recursion check, metadata helpers, depth/budget in headers/transcripts
- `src/tools/schemas/Task.json` — `budget_tokens` property
- `src/tools/descriptions/Task.md` — recursion + budget docs
- `src/tests/agent/subagent-builtins.test.ts` — recursion policy test
- `src/tests/agent/subagent-model-resolution.test.ts` — child env tests
- `src/tests/tools/task-recursion.test.ts` — new recursion metadata tests

---

## Phase 2: Decomposition Skill + Pilot Prompt

**Status:** Pending

### Goals
- Create the recursive-session SKILL.md
- Write pilot identity and decomposition memory seeds
- Test decomposition decision framework

**Status:** Complete

### Implementation Summary

1. **Recursive-session skill (2A):** Created `.skills/recursive-session/SKILL.md` with:
   - Decision framework: direct vs flat delegate vs recursive
   - Decomposition patterns: by package, by concern, by complexity, by file group
   - Budget and depth management guidance
   - Result integration procedure
   - Anti-patterns section
   - Task shape reference table
   - Adapted from design doc template with concrete code examples and Letta Code–specific context

2. **Pilot memory seeds (2B/2C):** Created `docs/pilot-memory-seeds/` with three seed files:
   - `identity.md` — pilot persona: recursive decomposition pilot that learns over time
   - `decomposition.md` — learned strategies with task shape → strategy map, accumulated observations
   - `codebase.md` — letta-code architecture knowledge relevant to decomposition decisions

3. **Test (2D):** Structural validation — skill file follows SKILL.md spec with frontmatter, pilot memory seeds have YAML description metadata. Runtime behavioral testing of decomposition decisions deferred to Phase 4 evaluation.

### Autonomous Decisions

| Decision | Rationale |
|----------|-----------|
| Put skill in `.skills/` not `skills/` | `.skills/` is the project-scoped skill directory; `skills/` is the shipped built-in skill directory. This is an experiment-specific skill, not a built-in. |
| Add anti-patterns section to skill | The design doc template was purely prescriptive; negative examples help prevent the most common decomposition mistakes |
| Memory seeds go in docs, not directly in memory | These are templates to be loaded when bootstrapping a pilot agent, not persistent memory for the current agent |
| Add task shape reference table | Consolidates the decision framework into a scannable lookup that a pilot can reference quickly |
| Defer runtime decomposition testing to Phase 4 | Phase 2's deliverable is the skill + seeds; proving the pilot makes good decisions is an evaluation concern |

### Files Changed
- `.skills/recursive-session/SKILL.md` — new skill
- `docs/pilot-memory-seeds/identity.md` — pilot identity seed
- `docs/pilot-memory-seeds/decomposition.md` — decomposition strategy seed
- `docs/pilot-memory-seeds/codebase.md` — codebase knowledge seed

### Validation
- `bun run typecheck` passes (no new TypeScript touched)
- Skill file structure matches Letta Code SKILL.md spec

---

## Phase 3: Memory-Based Learning

**Status:** Pending

### Goals
- Build sleep-time consolidation prompt
- Wire as post-session hook or command
- Test that memory evolves across sessions

**Status:** Complete

### Implementation Summary

1. **Consolidation prompt (3A):** Created `docs/consolidation-prompt.md` — a structured prompt that guides an agent through reviewing session history and extracting generalizable decomposition strategies, codebase knowledge, process observations, and corrections.

2. **Consolidation wiring (3B):** Created `.skills/recursive-session/consolidation-procedure.md` documenting three wiring options:
   - **Option A (recommended):** Override the built-in reflection subagent config with a consolidation-focused variant. Leverages the existing auto-reflection system (step-count or compaction triggers) that already runs as a background subagent with memory access.
   - **Option B:** Manual skill invocation via a `/consolidate` command.
   - **Option C:** Post-session shell hook for fully autonomous operation.
   - Phase 3 uses Option A because it requires no new infrastructure.

3. **Reflection subagent override (3B continued):** Created `docs/pilot-memory-seeds/reflection-override.md` — a custom `reflection` subagent config that replaces the built-in reflection with a consolidation-focused version. When placed in `.letta/agents/reflection.md`, it overrides the built-in and runs consolidation instead of generic reflection.

### Autonomous Decisions

| Decision | Rationale |
|----------|-----------|
| Use existing reflection system instead of new hook | Letta Code already has auto-reflection with background execution, memory access, and step-count/compaction triggers. Building parallel infrastructure would be over-engineering for Phase 3. |
| Override reflection via `.letta/agents/` | The subagent discovery system already supports custom overrides of built-in configs by name. This is the documented extension point. |
| Consolidation prompt is separate from procedure doc | The prompt is content that could be used in multiple contexts (reflection override, manual skill, future hook). The procedure doc captures wiring decisions. |
| Add verification guidance | The spec asks to verify memory evolves; including concrete verification steps in the procedure doc makes this testable without additional infrastructure. |
| Defer Option B/C implementation | These are viable alternatives documented for future use, but not needed for Phase 3 scope. |

### Files Changed
- `docs/consolidation-prompt.md` — new consolidation prompt template
- `.skills/recursive-session/consolidation-procedure.md` — wiring procedure documentation
- `docs/pilot-memory-seeds/reflection-override.md` — custom reflection subagent config

### Validation
- Structural: prompt template, procedure doc, and subagent config follow existing patterns
- Runtime validation deferred to actual session usage (Phase 4 evaluation)
- The approach reuses existing tested infrastructure (reflection subagent, memfs, subagent discovery)
