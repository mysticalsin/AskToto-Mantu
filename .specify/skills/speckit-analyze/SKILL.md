---
name: speckit-analyze
description: "Read-only cross-artifact consistency audit across spec.md, plan.md, and tasks.md after task generation. Use before implementing. Don't use to edit specs (use speckit-clarify) or append missing tasks from code (use speckit-converge)."
argument-hint: "Optional focus areas for analysis"
compatibility: "Requires spec-kit project structure with .specify/ directory"
metadata:
  author: "github-spec-kit"
  source: "templates/commands/analyze.md"
user-invocable: true
disable-model-invocation: false
---

# Speckit Analyze

## When to use this skill

- Read-only cross-artifact consistency audit across spec.md, plan.md, and tasks.md after task generation. Use before implementing.

Do not use this skill for:
- Resolving spec ambiguities interactively before planning (use `speckit-clarify`).
- Comparing the live codebase to append missing tasks (use `speckit-converge`).
- Executing tasks in code (use `speckit-implement`).

## How to use it

### User Input

### Pre-Execution Checks

  - **Optional hook** (`optional: true`):
  - **Mandatory hook** (`optional: false`):

### Goal

### Operating Constraints

### Execution Steps

### 1. Initialize Analysis Context
### 2. Load Artifacts (Progressive Disclosure)
### 3. Build Semantic Models
- **Requirements inventory**: For each Functional Requirement (FR-###) and Success Criterion (SC-###), record a stable key. Use the explicit FR-/SC- identifier as the primary key when present, and optionally also derive an imperative-phrase slug for readability (e.g., "User can upload file" → `user-can-upload-file`). Include only Success Criteria items that require buildable work (e.g., load-testing infrastructure, security audit tooling), and exclude post-launch outcome metrics and business KPIs (e.g., "Reduce support tickets by 50%").
- **User story/action inventory**: Discrete user actions with acceptance criteria
- **Task coverage mapping**: Map each task to one or more requirements or stories (inference by keyword / explicit reference patterns like IDs or key phrases)
- **Constitution rule set**: Extract principle names and MUST/SHOULD normative statements
### 4. Detection Passes (Token-Efficient Analysis)
### 5. Severity Assignment
- **CRITICAL**: Violates constitution MUST, missing core spec artifact, or requirement with zero coverage that blocks baseline functionality
- **HIGH**: Duplicate or conflicting requirement, ambiguous security/performance attribute, untestable acceptance criterion
- **MEDIUM**: Terminology drift, missing non-functional task coverage, underspecified edge case

### Operating Principles

### Context Efficiency
- **Minimal high-signal tokens**: Focus on actionable findings, not exhaustive documentation
- **Progressive disclosure**: Load artifacts incrementally; don't dump all content into analysis
- **Token-efficient output**: Limit findings table to 50 rows; summarize overflow
- **Deterministic results**: Rerunning without changes should produce consistent IDs and counts
### Analysis Guidelines
- **NEVER modify files** (this is read-only analysis)
- **NEVER hallucinate missing sections** (if absent, report them accurately)
- **Prioritize constitution violations** (these are always CRITICAL)
- **Use examples over exhaustive rules** (cite specific instances, not generic patterns)
- **Report zero issues gracefully** (emit success report with coverage statistics)

### Context

## Decision tree / checklist

- [ ] Pre-execution checks passed
- [ ] Target `.specify/` artifacts updated cleanly

## Scripts & references

- [references/templates-and-examples.md](references/templates-and-examples.md) - load when formatting outputs or checking detailed examples and rules.
- [references/detailed-steps.md](references/detailed-steps.md) - load during execution for complete step-by-step rules and edge-case handling.
