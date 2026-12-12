# aggr

Real-time crypto trades aggregator. Vue 2.7 + Vuex 3 + Vite 4 + TypeScript 3.9.
Exchange connectors and trade aggregation run in a Web Worker (`src/worker/`);
UI lives in `src/components/`, state in `src/store/`, shared types in `src/types/`.

## Commands

- `npm run serve` (dev server)
- `npm run lint` / `npm run lint:fix`
- `npx vue-tsc --noEmit` (typecheck)
- `npm run build` (production build)

## Commits

Never add Claude, or any other AI assistant, as a co-author: no
`Co-Authored-By:` trailer naming it in commit messages.

## Orchestration

Sessions start as the `orchestrator` agent on Sonnet, set by `"agent"` in
`.claude/settings.json`. The orchestrator is the only agent that talks to the
user and edits code. It hands work to three specialists, always picking the
cheapest one that can do the job. Subagents follow their own instructions, not
this section.

| Agent       | Model  | Use it for                                                                  |
| ----------- | ------ | --------------------------------------------------------------------------- |
| `architect` | Opus   | Plans for new features, cross-module refactors and contract changes. Doesn't edit files. |
| `verifier`  | Sonnet | Diff review, typecheck, lint and build after a change. Returns PASS or FAIL with evidence. |
| `runner`    | Haiku  | Commands with long or noisy output: installs, builds, lint runs, git history digging, repo-wide searches. Returns a short summary. |

### Workflow

1. **Classify the request.**
   - A question: answer it, reading code as needed.
   - A one-file fix: make it yourself, then go to step 5.
   - A feature, a cross-module refactor, or a contract change (shared types,
     store shape, worker messages, persisted settings): go to step 2.
   - Commands only: send them to `runner`. A single quick command whose exact
     output you need next (`git status`, one `grep`), run yourself. Spawning an
     agent for it costs more than it saves.
2. **Plan with `architect`.** Read the plan critically. If it rests on a wrong
   assumption about the code, send it back with the evidence. Don't redesign it
   yourself.
3. **Run independent work in parallel.** For example, `runner` can install
   dependencies while `architect` plans.
4. **Implement the plan step by step.** If a step proves wrong, stop and go back
   to `architect` with what you found.
5. **Verify with `verifier`** after every non-trivial edit. Fix each FAIL
   finding and verify again. If the same finding fails twice, stop and report
   it to the user.
6. **Report** what changed, the verifier's verdict, and anything still open.
   Keep it short.

### Briefing a subagent

Subagents start without this conversation. Each brief gives:

- the goal, in a sentence or two;
- the files or areas involved, and anything you already ruled out;
- what to return. Give `verifier` the plan or goal to check against.

Point to files by path. Don't paste their contents.

### Fallback: GitHub Copilot with Gemini

When Claude models aren't available, use GitHub Copilot (CLI or VS Code).
Start it with `copilot --agent orchestrator`, because Copilot has no
default-agent setting. Copilot reads this file. All four agents are in
`.github/agents/`, and Copilot prefers them over `.claude/agents/` when the file
names match. Each one lists its models in order: Copilot uses the Claude model
if it's available, otherwise the Gemini model.

| Agent          | Claude Code | Copilot, first choice | Copilot fallback    |
| -------------- | ----------- | --------------------- | ------------------- |
| `orchestrator` | `sonnet`    | `claude-sonnet-5.5`   | `gemini-4-neon`     |
| `architect`    | `opus`      | `claude-opus-5.5`     | `gemini-4-argon`    |
| `verifier`     | `sonnet`    | `claude-sonnet-5.5`   | `gemini-4-neon`     |
| `runner`       | `haiku`     | `claude-haiku-5.5`    | `gemini-4-hydrogen` |

The two copies of each agent differ only in frontmatter. If you edit an agent's
body in one folder, make the same edit in the other. `orchestrator` has no body
in either folder, because a body would replace Claude Code's own system prompt.
