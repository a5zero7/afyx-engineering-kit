---
name: afyx-forge
description: Standalone Afyx Forge Core adaptive engineering policy and actionable guidance engine. Formulates structured investigation plans, tool recommendations, validation scopes, and completion criteria for complex tasks that need structured planning. Skip routine edits, simple lookups, and tasks whose plan is already clear.
metadata:
  version: "0.1.0"
---

# Afyx Forge Core — Adaptive Engineering Guidance

Afyx Forge Core turns engineering directives into bounded, structured, and actionable guidance without uncontrolled model costs or unauthorized autonomous operations.

## When to Use

Use `afyx-forge` when:
1. Approaching complex, cross-module, security-sensitive, or data-critical engineering tasks.
2. Formulating an adaptive execution plan before modifying unfamiliar codebases.
3. Deciding the proportional level of tooling (direct source vs. Afyx Graph vs. domain specialist) under the Afyx Adaptive Tool Routing discipline.

Do NOT use for trivial single-line changes, pure conversation, or when direct source inspection is already sufficient.

## CLI Usage

The installer does not put this launcher on `PATH`, so start it from where it is installed. In PowerShell write `& "$env:USERPROFILE\.afyx\forge\bin\afyx-forge.cmd" doctor`; a set `AFYX_FORGE_RUNTIME_ROOT` replaces `$env:USERPROFILE\.afyx\forge`. If the runtime is absent, plan without it.

```bash
# Verify health, host surfaces, and component status
"${AFYX_FORGE_RUNTIME_ROOT:-$HOME/.afyx/forge}/bin/afyx-forge" doctor

# Formulate plan from task description
"${AFYX_FORGE_RUNTIME_ROOT:-$HOME/.afyx/forge}/bin/afyx-forge" plan --task "Refactor authentication tokens across api and storage services"

# Formulate plan from task file with markdown output
"${AFYX_FORGE_RUNTIME_ROOT:-$HOME/.afyx/forge}/bin/afyx-forge" plan --task-file ./task.md --format markdown --output ./plan.md
```

## Core Principles

1. **Proportional Execution:** Select between `DIRECT_MINIMAL`, `FOCUSED_INVESTIGATION`, `STRUCTURAL_GRAPH_AWARE`, `DOMAIN_SPECIALIST`, and `SECURITY_DEFENSE_IN_DEPTH`.
2. **Graph-Aware Routing:** Use Afyx Graph only when cross-file relationships, inheritance, or impact analysis materially justify it. Fall back gracefully to direct-source tools when Graph is absent.
3. **Context Engine:** Use a healthy and authorized Context Engine only when it materially reduces large or repeated output. Honor `AFYX_CONTEXT_OPT_IN=0` and verify Graph MCP interception at runtime before reporting it.
4. **Bounded Execution:** Forge operates in assistive guidance mode. Autonomous destructive operations, unapproved git push/commit, and secret leaks are strictly refused.
5. **Governance Integrity:** The formal A8 benchmark campaign remains `EVALUATION_GATED`. Forge Core Alpha provides guidance for day-to-day engineering without executing unapproved benchmark models.

