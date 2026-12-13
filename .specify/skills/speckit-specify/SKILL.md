---
name: speckit-specify
description: "Create or update a feature specification (spec.md) and feature branch from a natural-language description. Use at feature kickoff. Don't use to clarify an existing spec (use speckit-clarify) or write technical plans (use speckit-plan)."
argument-hint: "Describe the feature you want to specify"
compatibility: "Requires spec-kit project structure with .specify/ directory"
metadata:
  author: "github-spec-kit"
  source: "templates/commands/specify.md"
user-invocable: true
disable-model-invocation: false
---

# Speckit Specify

## When to use this skill

- Create or update a feature specification (spec.md) and feature branch from a natural-language description. Use at feature kickoff.

Do not use this skill for:
- Refining ambiguities in an existing spec.md (use `speckit-clarify`).
- Designing technical architecture in plan.md (use `speckit-plan`).
- Editing global project principles (use `speckit-constitution`).

## How to use it

### User Input

### Pre-Execution Checks

  - **Optional hook** (`optional: true`):
  - **Mandatory hook** (`optional: false`):

### Outline

1. **Generate a concise short name** (2-4 words) for the feature:
2. **Branch creation** (optional, via hook):
3. **Create the spec feature directory**:
   1. If the user explicitly provided `SPECIFY_FEATURE_DIRECTORY` (e.g., via environment variable, argument, or configuration), use it as-is
   2. Otherwise, auto-generate it under `specs/`:
4. Use `TEMPLATE_CONTENT` to understand required sections.
5. **IF EXISTS**: Load `.specify/memory/constitution.md` for project principles and governance constraints.
6. Follow this execution flow:
    1. Parse user description from arguments
    2. Extract key concepts from description
    3. For unclear aspects:
       - **LIMIT: Maximum 3 [NEEDS CLARIFICATION] markers total**

## Decision tree / checklist

### Mandatory Post-Execution Hooks

**You MUST complete this section before reporting completion to the user.**

Check if `.specify/extensions.yml` exists in the project root.
- If it does not exist, or no hooks are registered under `hooks.after_specify`, skip to the Completion Report.
- If it exists, read it and look for entries under the `hooks.after_specify` key.
- If the YAML cannot be parsed or is invalid, do not skip silently: tell the user that `.specify/extensions.yml` could not be read (include the parser error) and that no hooks were checked, including any mandatory (`optional: false`) hooks registered there, then continue to the Completion Report.
- Filter out hooks where `enabled` is explicitly `false`. Treat hooks without an `enabled` field as enabled by default.
- For each remaining hook, do **not** attempt to interpret or evaluate hook `condition` expressions:
  - If the hook has no `condition` field, or it is null/empty, treat the hook as executable
  - If the hook defines a non-empty `condition`, skip the hook and leave condition evaluation to the HookExecutor implementation
- When constructing command invocations from hook command names, replace dots (`.`) with hyphens (`-`). For example, `speckit.git.commit` → `/speckit-git-commit`.
- For each executable hook, output the following based on its `optional` flag:
  - **Mandatory hook** (`optional: false`) - **You MUST emit `EXECUTE_COMMAND:` for each mandatory hook**:
    ```
    ## Extension Hooks

    **Automatic Hook**: {extension}
    Executing: `/{command}`
    EXECUTE_COMMAND: {command}
    ```
    After emitting the block above you MUST actually invoke the hook and wait for it to finish before continuing. Run it the same way you would run the command yourself in this agent/session (the invocation may differ from the literal `{command}` id shown above, e.g. a skills-mode agent runs it as `/skill:speckit-...` or `$speckit-...`). Emitting the block alone does not run the hook.
  - **Optional hook** (`optional: true`):
    ```
    ## Extension Hooks

    **Optional Hook**: {extension}
    Command: `/{command}`
    Description: {description}

    Prompt: {prompt}
    To execute: `/{command}`
    ```

### Completion Report

Report completion to the user with:
- `SPECIFY_FEATURE_DIRECTORY` - the feature directory path
- `SPEC_FILE` - the spec file path
- Checklist results summary
- Readiness for the next phase (`/speckit-clarify` or `/speckit-plan`)

**NOTE:** Branch creation is handled by the `before_specify` hook (git extension). Spec directory and file creation are always handled by this core command.

### Done When

- [ ] Specification written to `SPEC_FILE` and validated against quality checklist
- [ ] Extension hooks dispatched or skipped according to the rules in Mandatory Post-Execution Hooks above
- [ ] Completion reported to user with feature directory, spec file path, and checklist results

## Scripts & references

- [references/templates-and-examples.md](references/templates-and-examples.md) - load when formatting outputs or checking detailed examples and rules.
- [references/detailed-steps.md](references/detailed-steps.md) - load during execution for complete step-by-step rules and edge-case handling.
