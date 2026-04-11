---
description: Procedure for running a consolidation pass after a session — wiring the consolidation prompt into the Letta Code reflection system.
---

# Consolidation Procedure

## Overview

The consolidation pass is the sleep-time compute mechanism. It reviews the session that just completed and updates the pilot's memory with generalizable strategies.

## Wiring Options

### Option A: Use the existing reflection subagent (recommended for Phase 3)

Letta Code already has an auto-reflection system that runs as a background subagent after turns or compaction events. The consolidation prompt can be used as the reflection prompt content, triggered by the existing step-count or compaction reflection mechanisms.

Steps:
1. Ensure memfs is enabled for the pilot agent (reflection requires memfs)
2. The reflection subagent already has `permissionMode: memory` and tools to read/write memory
3. Customize the reflection prompt by overriding the built-in `reflection.md` subagent config in `.letta/agents/reflection.md` with the consolidation prompt content
4. The override prompt must include a commit/push step so consolidation changes persist to the memfs remote — do not rely on the built-in reflection persistence section since the override replaces the entire prompt
5. Reflection will auto-launch after configured turn counts or compaction events

### Option B: Manual `/consolidate` command

Create a skill that the user or pilot can invoke manually:
1. Load the consolidation prompt from `docs/consolidation-prompt.md`
2. Launch a `general-purpose` subagent with `permissionMode: memory`
3. The subagent reads the session transcript and updates memory files
4. Returns a summary of what was updated

### Option C: Post-session hook

Wire a shell hook that fires after the CLI exits, spawning a headless consolidation pass. More complex to set up but fully autonomous.

## Phase 3 Implementation Choice

For Phase 3, we use **Option A** (existing reflection system) because:
- It requires no new infrastructure — just a custom reflection subagent config
- It already handles background execution, memory access, and completion notifications
- It runs automatically without manual triggering
- The consolidation prompt is the right content for the reflection subagent

The fallback is Option B (manual skill invocation) if memfs is not enabled or reflection timing doesn't match session boundaries well enough.

## Verifying Consolidation Works

After a session:
1. Check `system/decomposition.md` for new observations
2. Check `system/codebase.md` for new codebase knowledge
3. Verify observations are generalizable, not session-specific narratives
4. Compare memory state before and after (paths are relative to `$MEMORY_DIR`, e.g. `system/decomposition.md`) — does it grow in useful density, not just size?

## What Success Looks Like

- After 3–5 sessions, `decomposition.md` should contain 5–10 refined strategy observations
- The task shape → strategy map should be more detailed than the initial seed
- At least one correction or refinement per session
- No stale or redundant entries accumulating
