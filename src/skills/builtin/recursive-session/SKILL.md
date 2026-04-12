---
name: recursive-session
description: Guide for recursively decomposing coding tasks into sub-sessions using the Task tool. Use when a task spans multiple files, packages, or concerns that benefit from independent sub-sessions with their own context.
---

# Recursive Session Decomposition

This skill teaches you how to decompose coding tasks into sub-sessions, each with focused context, and to recurse when subtasks themselves need further decomposition.

## When to Use

- A task spans multiple files, packages, or concerns that can be worked on independently
- Flat delegation would lose context that a sub-session could maintain
- The task shape suggests natural boundaries (package, concern, complexity tier)

## Decision Framework

Before decomposing, run a short orientation:
1. What is the task shape? (single-file, multi-file, cross-package, full-stack)
2. Do I understand the relevant code paths and boundaries?
3. Do I know what success looks like?
4. If not, what kind of exploration session would reduce uncertainty fastest?

Then decide:
1. Can this task be completed in < 50 tool calls? → **Do it directly**
2. Can it be split into 2–5 independent subtasks? → **Flat delegate** via `Task({ subagent_type: "general-purpose" })`
3. Does any subtask itself need decomposition? → **Recursive**: spawn a sub-session with `Task` that itself has `Task` access and can further decompose

**When to skip planning and proceed directly:** If the user has explicitly requested decomposition and execution (e.g., "decompose and execute this task"), proceed directly with decomposition. Plan mode is for when intent is ambiguous or the task is risky — not for routine decomposition requests where the user has already signaled clear intent.

## Decomposition Patterns
**Note on "flat" vs recursive:** `general-purpose` has `Task` access, so technically any delegated sub-session *can* recurse. "Flat delegate" means *you* have decided the subtask doesn't need further decomposition — make this clear in the prompt (e.g., "Complete this directly without spawning further sub-sessions"). "Recursive" means you're explicitly granting decomposition authority to the child.

### By Package/Module
Split cross-package work into one sub-session per package. Each sub-session gets the package context + the interface contract.

```
Task({ subagent_type: "general-purpose", description: "Update API layer", prompt: "..." })
Task({ subagent_type: "general-purpose", description: "Update frontend layer", prompt: "..." })
```

### By Concern (Implement / Review / Test)
One sub-session implements, another reviews with fresh eyes, a third writes tests. The review sub-session gets NO implementation context — only the spec and the changed files.

```
Task({ subagent_type: "general-purpose", description: "Implement feature", prompt: "..." })
// After completion:
Task({ subagent_type: "general-purpose", description: "Review implementation", prompt: "Review these files for correctness: [list]. Do NOT read implementation notes, just verify against the spec: ..." })
```

### By Complexity
Simple subtasks → direct Task delegation (lighter model, lower budget). Complex subtasks → recursive sub-session with own pilot context (capable model, higher budget).

```
// Simple — flat delegate
Task({ subagent_type: "general-purpose", description: "Add unit tests", prompt: "...", budget_tokens: 5000 })

// Complex — recursive sub-session with own decomposition authority
Task({ subagent_type: "fork", description: "Refactor auth subsystem", prompt: "You have full decomposition authority. Break this down further if needed. ...", budget_tokens: 20000 })
```

## Structured Delegation Metadata

When delegating subtasks, optionally include structured metadata to improve coordination and verification:

```
Task({
  subagent_type: "general-purpose",
  description: "Update API layer",
  prompt: "...",
  owned_files: ["src/api/routes.ts", "src/api/handlers.ts"],
  acceptance_criteria: [
    "All API endpoints have proper error handling",
    "New endpoints follow existing naming convention"
  ]
})
```

This metadata is tracked by the runtime and used for:
- **Conflict detection**: `owned_files` helps identify when multiple sub-sessions may edit the same files
- **Post-completion synthesis**: `acceptance_criteria` is verified during result integration
- **Scope boundaries**: Sub-sessions should stay within their owned files; edits outside signal scope creep

## Budget and Depth Management

The runtime enforces:
- **Depth limit**: configurable via `LETTA_TASK_MAX_DEPTH` (default 5). When reached, further delegation is blocked.
- **Advisory budget**: `budget_tokens` is propagated to children for planning, but not a hard stop in Phase 1.

Guidelines:
- Start with the default depth limit of 5 unless the task clearly needs more.
- Use `budget_tokens` to give sub-sessions a sense of scale, not a strict ceiling.
- Reserve depth for genuine decomposition, not work that fits in a single session.

## Result Integration

After sub-sessions complete:
1. Collect `output_file` paths from all sub-sessions
2. Use `SynthesizeSubtasks` to detect overlapping edits, conflicts, and remaining work
3. If conflicts detected: create a reconciliation sub-session scoped to just the conflicting areas
4. Verify `acceptance_criteria` were met using the synthesis report
5. Run an independent review pass — `code-reviewer` is the minimum bar for every non-trivial change; use `review-changes` to choose additional validators
6. Address critical findings and re-review if needed before final integration
7. Write integration learnings to memory (`system/decomposition.md` or equivalent)

Review is not optional for non-trivial work. Synthesis tells you what changed; validation tells you whether it should ship.

## Environment Awareness

The runtime detects supported **Node** version pin/config files (for example: `.nvmrc`, `.node-version`, `.tool-versions`, `mise.toml`, and `package.json` Volta settings) and warns about mismatches. Watch for these warnings in system reminders:
- If you see a version mismatch warning, consider whether the task requires switching environments
- Version mismatches can cause dependency resolution failures or test errors
- Sub-sessions inherit the parent's environment context, so fix environment issues before delegating

## What to Remember

After each session, update memory with:
- Which decomposition pattern worked for this task shape
- What went wrong and how it was fixed
- Any new patterns discovered
- Which subtask shapes needed recursion vs flat delegation

## Anti-Patterns

- **Over-decomposing**: If a task fits in one session, don't split it. Decomposition has overhead (context setup, result integration, potential conflicts).
- **Premature recursion**: Only recurse when you genuinely don't know enough to decompose further yourself. If you can plan all the subtasks, flat delegate.
- **Orphaned sub-sessions**: Always collect and integrate results. A sub-session whose output is never read is wasted work.
- **Same-file conflicts**: Don't dispatch multiple sub-sessions to edit the same file unless you've partitioned the edits clearly.

## Task Shapes Reference

| Task Shape | Recommended Approach |
|------------|---------------------|
| Single-file bug fix | Direct (no delegation) |
| Multi-file refactor in one package | Flat delegate (2–3 sub-sessions by file group) |
| Feature spanning 2–3 packages | Flat or 1-level recursive (one sub-session per package) |
| Full-stack feature (API + frontend + DB + tests) | Recursive (decompose by layer, each layer may decompose further) |
| Cross-repo dependency update | Recursive (one sub-session per repo, coordination via contracts) |
| Open-ended exploration | Direct with `explore` subagent, no decomposition needed |
