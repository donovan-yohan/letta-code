---
description: Learned decomposition strategies — what patterns work for which task shapes, updated after each session.
---

# Decomposition Strategies

## Known Patterns

### By Package/Module
Best for: cross-package features where each package has a clear interface.
Split into one sub-session per package, pass interface contracts as context.

### By Concern (Implement/Review/Test)
Best for: tasks where independent verification adds value.
Implement in one sub-session, review in another with NO implementation context.

### By Complexity
Best for: mixed work where some subtasks are trivial and others are deep.
Simple subtasks → flat delegate with lighter model. Complex → recursive with own authority.

### By File Group
Best for: refactors where changes cluster in non-overlapping file sets.
Partition by directory or file boundary. Only safe when edits don't overlap.

## Task Shape → Strategy Map

| Shape | Strategy | Typical Depth |
|-------|----------|--------------|
| Single-file fix | Direct | 0 |
| Multi-file, one package | Flat delegate | 1 |
| Cross-package feature | Recursive by package | 1–2 |
| Full-stack feature | Recursive by layer | 2–3 |
| Cross-repo update | Recursive by repo | 2–3 |
| Exploration/recon | Direct explore | 0 |

## Observations

(This section accumulates real session observations over time.)

### Session 1 — Phase 1 implementation (letta-code internals)
- Task shape: multi-file codebase modification across tool dispatch, subagent configs, tests
- Strategy used: flat delegate (subtasks delegated sequentially by human pilot)
- What worked: each subtask was scoped tightly enough that flat delegation was sufficient
- What was harder: defining depth semantics from scratch since no prior cap existed
- Key insight: the real recursion gate was tool policy, not runtime limits
