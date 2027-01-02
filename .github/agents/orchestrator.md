---
name: orchestrator
description: Main agent that plans, delegates to architect, verifier and runner, and writes the code. Start it with `copilot --agent orchestrator`.
model: [claude-sonnet-5.5, gemini-4-neon]
disable-model-invocation: true
# No body on purpose: the orchestration rules live in CLAUDE.md, which Copilot loads.
---
