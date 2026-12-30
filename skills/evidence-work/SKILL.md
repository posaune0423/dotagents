---
name: evidence-work
description: Use for specialist explanations, source-backed research, causal diagnosis, or decisions that depend on current facts, a specific target, or the user's constraints. Skip casual questions and implementation.
---

# Evidence Work

Identify the goal, scope, stakes, required freshness, and information that could change the result. Check permitted sources before asking. Ask one concise question if its answer would materially change the conclusion, scope, or authorized action. State low-risk assumptions and proceed.

Read the [evidence contract](references/evidence-contract.md) before drawing a conclusion. Open the reference for the task's mode:

- [Specialist explanation](references/direct.md) for a concept or mechanism.
- [Source-backed research](references/research.md) for a named entity, market, protocol, or broad factual investigation.
- [Causal diagnosis](references/causal-diagnosis.md) for why a target produced an outcome.
- [Decision advice](references/decision-advice.md) for trade-offs grounded in external facts and the user's context.

## Delegation

Use a read-only subagent when it can own independent work worth the token and latency cost. Match the work to an available role: `researcher` for sources, `evidence-analyst` for comparisons or alternative hypotheses, and `evidence-auditor` for checking support and coverage. Keep the work in the main thread if no role fits, including routine explanations.

For each delegated task specify the objective, scope, permitted sources/tools, exclusions, evidence to return, and stop condition. The main agent integrates the evidence and owns the final judgment, including personal and business recommendations.

Finish when the evidence supports the deliverable at its stakes, material uncertainty is visible, and more research would not change the conclusion. Omit generic frameworks and unsupported recommendations.
