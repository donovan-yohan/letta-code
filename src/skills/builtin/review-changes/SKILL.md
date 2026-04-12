---
name: review-changes
description: Guide for invoking specialized review subagents after implementation. Use when sub-sessions complete and changes need independent validation before integration.
---

# Review Changes

This skill teaches you when and how to invoke specialized review subagents for independent validation of completed work.

## Core Principle

**Every non-trivial change deserves at least one outside voice reviewing it.** The only exceptions are literally trivial changes: copy edits, typo fixes, comment tweaks, or similar one-liners with zero logical impact.

The review system realizes the PHILOSOPHY Validator role: context-isolated agents that see only the artifacts and specs, not the implementation process.

## Context Isolation Rationale

Review subagents are invoked with **zero implementation context**:

- `memoryBlocks: none` — no accumulated project knowledge to bias the review
- `fork: false` — no inherited conversation context from the parent session
- Fresh child process — starts with a clean context window

This isolation is intentional. An agent reviewing work it watched being written is performing sycophantic self-review. Fresh eyes catch what familiar eyes gloss over.

**The invariant:** The runtime handles plumbing (isolation enforcement); the pilot handles judgment (which reviewers to invoke).

## The Review Agents

| Agent | Focus | When to use |
|-------|-------|-------------|
| `code-reviewer` | General quality, guideline compliance, bug detection | **Every non-trivial change (minimum bar)** |
| `pr-test-analyzer` | Test coverage quality, behavioral coverage gaps | When tests are added or modified |
| `silent-failure-hunter` | Error handling, catch blocks, silent failures | When error handling changes |
| `type-design-analyzer` | Type invariant quality, encapsulation | When types/interfaces are added or modified |
| `comment-analyzer` | Comment accuracy, doc rot | When documentation changes |
| `code-simplifier` | Code clarity, unnecessary complexity | After passing review, for polish |

### Minimum Bar

Every non-trivial change gets at least `code-reviewer`. This is non-negotiable.

### Complexity Escalation

After the minimum bar, add specialized reviewers based on what changed:

- **New types or interfaces** → add `type-design-analyzer`
- **Error handling paths modified** → add `silent-failure-hunter`
- **Tests added or modified** → add `pr-test-analyzer`
- **Documentation or comments changed** → add `comment-analyzer`
- **Review passed, polish needed** → run `code-simplifier`

### Parallel Invocation

Multiple reviewers can run in parallel since they're context-isolated:

```
// Multiple reviewers in parallel after code-reviewer
Task({ subagent_type: "explore", agent_id: "pr-test-analyzer", description: "Analyze test coverage", prompt: "..." })
Task({ subagent_type: "explore", agent_id: "silent-failure-hunter", description: "Hunt silent failures", prompt: "..." })
Task({ subagent_type: "explore", agent_id: "type-design-analyzer", description: "Analyze type design", prompt: "..." })
```

## Token-Budget Awareness

Review is valuable but costs tokens. Scale reviewer count to change size:

| Change Size | Token Budget | Reviewer Strategy |
|-------------|--------------|-------------------|
| **Small** (< 50 lines) | ~3-5K tokens | `code-reviewer` only |
| **Medium** (50-200 lines) | ~8-15K tokens | `code-reviewer` + 1 specialist matching the change type |
| **Large** (200-500 lines) | ~15-25K tokens | `code-reviewer` + 2-3 specialists in parallel |
| **Epic** (> 500 lines) | ~25K+ tokens | Full reviewer panel; consider sequential reviews by concern area |

**Guideline:** The pilot should judge the change size and allocate reviewers proportional to risk. A 10-line bug fix needs one reviewer. A 500-line feature needs the panel.

## Review Invocation Pattern

After synthesis completes:

```
// 1. Minimum bar — always
Task({
  subagent_type: "explore",
  agent_id: "code-reviewer",
  description: "Review changes for quality",
  prompt: "Review these files for correctness and guideline compliance: [list]. Verify against the spec: [spec summary]. Return structured PASS/NEEDS_WORK verdict with specific issues.",
  budget_tokens: [proportional to change size]
})

// 2. If verdict is NEEDS_WORK:
//    - Address critical findings
//    - Re-run `code-reviewer`
//    - Loop until PASS

// 3. After PASS, run specialists based on change type:
//    - Parallel invocation for efficiency
//    - Lower budgets for focused specialists

// 4. Optionally run `code-simplifier` for final polish
```

## Structured Review Output

Request structured output from reviewers:

```
**VERDICT**: PASS | NEEDS_WORK | FAIL

**BLOCKERS**: [Critical issues that must be fixed]

**WARNINGS**: [Issues that should be addressed but aren't blocking]

**SUGGESTIONS**: [Optional improvements]

**REVIEWED_FILES**: [List of files reviewed]
```

This structure enables:
- Clear pass/fail decisions
- Prioritized fixes
- Re-review targeting (only re-check files with blockers)

## Integration with Recursive Session

This skill is invoked by the orchestrator during the Result Integration phase of `recursive-session`. The flow:

1. Synthesize sub-session results
2. **Run `code-reviewer` (minimum bar)**
3. **Based on complexity, run additional reviewers in parallel**
4. Address critical findings
5. Re-review if needed
6. Proceed to integration

## What to Remember

After review sessions, update memory with:
- Which reviewers caught what (code-reviewer vs specialists)
- False positive patterns (to calibrate future prompts)
- Change types that needed escalation
- Token budget accuracy (predicted vs actual)

## Anti-Patterns

- **Skipping review on "simple" changes**: A 5-line change can introduce a critical bug. The overhead is worth it.
- **Reviewer overkill**: Don't invoke the full panel for a typo fix. Use judgment.
- **Sequential specialist reviews**: They're context-isolated; run them in parallel.
- **Ignoring NEEDS_WORK verdicts**: The reviewer found something real. Address it or explicitly document why it's acceptable.
- **Same-session implementation context**: Never pass implementation notes to reviewers. They get the spec and the artifacts, nothing else.
