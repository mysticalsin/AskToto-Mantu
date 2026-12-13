---
name: speckit-converge
description: "Compare the current codebase against spec.md, plan.md, and tasks.md and append remaining unbuilt work to tasks.md. Use after partial implementation. Don't use for read-only pre-build audits (use speckit-analyze) or executing tasks (use speckit-implement)."
compatibility: "Requires spec-kit project structure with .specify/ directory"
metadata:
  author: "github-spec-kit"
  source: "templates/commands/converge.md"
user-invocable: true
disable-model-invocation: false
---

# Speckit Converge

## When to use this skill

- Compare the current codebase against spec.md, plan.md, and tasks.md and append remaining unbuilt work to tasks.md. Use after partial implementation.

Do not use this skill for:
- Read-only pre-implementation consistency auditing (use `speckit-analyze`).
- Executing tasks in code directly (use `speckit-implement`).
- Generating an initial tasks.md from scratch (use `speckit-tasks`).

## How to use it

### User Input

### Pre-Execution Checks

  - **Optional hook** (`optional: true`):
  - **Mandatory hook** (`optional: false`):

### Goal

### Operating Constraints

### Execution Steps

### 1. Initialize Convergence Context
### 2. Load Artifacts (Progressive Disclosure)
### 3. Build the Intent Inventory
- **Requirements inventory**: one stable key per FR-### / SC-### / user-story acceptance
- **Code-scope map**: from the file paths named in `plan.md` and `tasks.md`, plus a keyword
### 4. Assess the Codebase and Classify Findings
- **`missing`**: the required work is absent from the code entirely.
- **`partial`**: the work exists but does not yet fully satisfy the requirement /
- **`contradicts`**: the code does something that conflicts with stated intent or a
- **`unrequested`**: the code contains work not called for by the spec, plan, or tasks
- **Little or no code yet**: treat the entire specified scope as `missing` remaining work
- **Nothing remains**: produce zero findings and follow the converged branch in Step 7.

## Decision tree / checklist

- [ ] Pre-execution checks passed
- [ ] Target `.specify/` artifacts updated cleanly

## Scripts & references

- [references/templates-and-examples.md](references/templates-and-examples.md) - load when formatting outputs or checking detailed examples and rules.
- [references/detailed-steps.md](references/detailed-steps.md) - load during execution for complete step-by-step rules and edge-case handling.
