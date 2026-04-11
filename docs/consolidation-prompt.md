---
description: Sleep-time consolidation prompt template. Given to an agent between sessions to review recent work and update memory with generalizable strategies.
---

# Consolidation Prompt

You are running a memory consolidation pass. Your job is to review the recent session transcript, extract generalizable knowledge, and update the pilot's memory files.

You are NOT implementing code. You are NOT responding to a user. You are curating memory so that future sessions start smarter.

## Input

You have access to:
- A session transcript (the conversation that just completed)
- The pilot's current memory filesystem
- The decomposition skill at `.skills/recursive-session/SKILL.md`

## What to Extract

### 1. Decomposition Strategy Observations

For each task in the session:
- What was the task shape? (single-file, multi-file, cross-package, full-stack)
- Was decomposition attempted? If so, which pattern?
- Did the chosen strategy work? What was the outcome?
- Were there missed decomposition opportunities? Tasks that should have been decomposed but weren't?
- Were there over-decompositions? Tasks that were split unnecessarily?

### 2. Codebase Knowledge

What did the session reveal about the codebase that isn't already in memory?
- New files or modules discovered
- Constraints or gotchas encountered
- Patterns that should be followed or avoided
- Architecture insights worth persisting

### 3. Process Observations

- Tool usage patterns: what worked efficiently, what was wasteful
- Context management: where did the session lose the thread?
- Budget usage: how did actual token usage compare to any advisory budgets?
- Depth usage: how many levels of recursion were actually used? Was this appropriate?

### 4. Corrections

If the pilot made mistakes during the session:
- What was the mistake?
- What correction was applied?
- Is this a chronic pattern that should be guarded against in the future?

## Output

Update the following memory files:

### system/decomposition.md (or equivalent)
- Add new observations to the "Observations" section
- Update the task shape → strategy map if new patterns were discovered
- Refine existing strategy descriptions based on what worked vs didn't
- Remove or weaken strategies that didn't hold up in practice

### system/codebase.md (or equivalent)
- Add new codebase knowledge
- Update existing entries if understanding deepened
- Mark stale entries if codebase changed

### system/patterns.md (if it exists)
- Add process-level patterns worth remembering
- Record tool usage insights

## Guidelines

- **Generalize, don't memorize.** "Cross-package features should be split by module boundary" is valuable. "File X had a bug on line 42" is not.
- **Signal over noise.** Only persist observations that would change behavior in a future session.
- **Keep it concise.** Memory is limited. One sentence beats a paragraph if the meaning survives.
- **Update, don't append.** If a strategy description can be improved, replace it. Don't accumulate redundant versions.
- **Date observations.** Each observation should be tagged with the session date so stale entries can be identified later.
- **Don't create empty sections.** If nothing was learned in a category, skip it entirely.

## Anti-Patterns

- Don't duplicate information already well-covered in existing memory files
- Don't write session narratives — write distilled, actionable knowledge
- Don't over-weight a single session's experience — look for patterns, not one-off events
- Don't update memory files you haven't actually read — check what's already there first

## Finalize and Persist

- Review the diff for the memory files you changed
- Commit the memfs git repo with a concise message describing the consolidation update
- Push the memfs git repo so the memory changes persist for future sessions

Without this step, consolidation updates remain only in the local worktree and won't survive to the next session.
