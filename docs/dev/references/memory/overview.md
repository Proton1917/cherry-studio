---
description: How Assistants use Knowledge Bases and MCP memory, with a guide to legacy Agent files
sources:
  - src/main/ai/mcp/servers/factory.ts
  - src/main/core/paths/pathRegistry.ts
  - src/main/ai/mcp/servers/memory.ts
  - src/main/features/knowledge
---

# Memory Feature Overview

Use a Knowledge Base for indexed documents and MCP memory for relationships and observations that an Assistant can query or update through tools.

## Comparison

| Mechanism | Access | Persistent state |
|---|---|---|
| [Knowledge Base](../knowledge/README.md) | The Assistant uses retrieval tools for the selected collection. | Document ingestion and retrieval indexes per base |
| MCP memory | Select the built-in `@cherry/memory` server and enable its tools for the Assistant. | Entities, observations and relations in the server's JSON file |

The memory server accepts `MEMORY_FILE_PATH` and otherwise uses the path registered as `feature.mcp.memory_file` (`config/memory.json` under the Cherry home directory). Clients using the same file share its graph.

## Historical Cherry Studio memory formats

The Agent configuration and workspace instructions below describe [Cherry Studio at de8a0cf22](https://github.com/Proton1917/neutron-studio/blob/de8a0cf224498a007b4867461b08f088ec787a2f/docs/dev/references/memory/overview.md). Neutron Studio uses ordinary Assistant prompts and the two storage mechanisms above.

## About "Global Memory"

Cherry Studio v1.x had a fourth mechanism, **Global Memory**: a Settings toggle (`feature.memory.enabled`) that made the model auto-extract durable facts from assistant chats and recall them in later assistant sessions. It was **removed in v2** ([#14250](https://github.com/CherryHQ/cherry-studio/issues/14250)) because its setup was complex and its quality did not justify the overhead. There is deliberately no Global Memory toggle in v2 settings and no replacement yet.

If you relied on Global Memory in v1:

- For Agents, use **Agent File Memory** — it serves the same remember-about-the-user role via `USER.md`, scoped per agent.
- For Assistants, put durable facts into the assistant's prompt, or curate them in a **Knowledge Base** until a successor feature lands.

## Viewing and editing memory in the app

Open the **Memory** tab in the Agent configuration dialog to view the four files
that belong to the current agent:

- `SOUL.md`, `USER.md`, and `memory/FACT.md` are rendered as Markdown; `memory/JOURNAL.jsonl` is shown as raw JSONL.
- The three Markdown files can be edited in place with explicit **Save** and **Cancel**, independently of configuration autosave. Switching files, leaving the Memory tab, or closing the dialog asks for confirmation before discarding unsaved changes. `JOURNAL.jsonl` is append-only and read-only in the app. Saves are validated against the agent data root, written atomically, and limited to 1 MB of text.
- **Open folder** reveals the agent data directory for external tools.

This is a read/write view over the three editable Markdown files the runtime loads —
there is still no app-wide Global Memory setting.

## Details

### Agent File Memory (Agent only)

- Four files under the agent's data directory carry identity and memory across workspaces and sessions:
  - `SOUL.md` — how the agent presents itself (persona / tone)
  - `USER.md` — who the user is (preferences, context)
  - `memory/FACT.md` — durable knowledge and decisions (6+ months)
  - `memory/JOURNAL.jsonl` — append-only event log
- Loaded into the system prompt at session start; updated by the agent autonomously via `mcp__agent-memory__memory` (FACT/JOURNAL) and Read/Edit tools (SOUL/USER).
- Scoped to a single agent. See `src/main/ai/agents/prompt/promptContext.ts` and `src/main/ai/mcp/servers/agentMemory.ts`.

### Knowledge Base (Assistant + Agent)

- User-curated document collections with per-base ingestion and retrieval indexes.
- Both assistants and agents can query the base via the knowledge lookup tools; not automatic — the model must choose to retrieve.
- See `docs/dev/references/knowledge/`.

### MCP Memory (Agent)

- The built-in `@cherry/memory` MCP server (`src/main/ai/mcp/servers/memory.ts`) exposes a `memory.json` knowledge-graph (entities / relations / observations).
- Agents call it through MCP tools; persistence and sharing depend on the server implementation.

## Choosing

- Agent persona and long-running project knowledge for a single agent → **Agent File Memory**.
- Searchable reference material you curate → **Knowledge Base**.
- Structured entity/relation memory driven by MCP → **MCP Memory**.
