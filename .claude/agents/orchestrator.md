---
name: orchestrator
description: Main-session agent, started by "agent" in .claude/settings.json. Never spawn it as a subagent.
model: sonnet
color: blue
# No `tools` field, so the main session keeps every tool, including Agent.
# No body on purpose: a body would replace Claude Code's default system prompt.
# The orchestration rules live in CLAUDE.md, which still loads.
---
