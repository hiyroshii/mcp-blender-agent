<div align="center">

# mcp-blender-agent

**Deterministic Blender control for AI agents, typed tools, not improvised Python.**

[![npm](https://img.shields.io/npm/v/@pobruno/blender-agent)](https://www.npmjs.com/package/@pobruno/blender-agent)
[![Blender 4.2+](https://img.shields.io/badge/Blender-4.2%20LTS%2B-orange)](https://www.blender.org/)
[![License: MIT](https://img.shields.io/badge/License-MIT-green.svg)](LICENSE)

</div>

The point nobody discusses in Blender MCP demos: the problem isn't the AI. Most MCPs just delegate Python scripts to Blender, each run generates different code, no grouped undo, no output schema. When it fails you don't know if it was the model, the script, or the scene state.

You solve this outside the addon. Each operation becomes a **typed tool**: input validated, output structured as `{ ok, data, refs, nextSteps }` with IDs that chain into the next call. Composite mutations end with a single undo push. The agent stops improvising Python. Same input, same result. Ctrl+Z undoes the entire operation.

~216 tools across 12 domains, a separate tool for each Blender operation: modeling, rigging, animation, materials, shader/geometry nodes, rendering, FBX/glTF/USD/Alembic export with every exporter parameter exposed. Runs on Blender 4.2 LTS+ (5.x recommended).

→ Architecture: [.claude/docs/ARCHITECTURE.md](.claude/docs/ARCHITECTURE.md)

---

## Install

You install the MCP by running **one prompt in whatever agent you use**, Claude Code, GitHub Copilot, Cursor, Codex, opencode, Claude Desktop. The agent detects which harness it's running in, configures itself, and walks you through the one manual step (installing `BlenderAgent.zip` in Blender's Add-ons UI). **No clone, no build**, the server runs via `npx` (prereq: Node 18+).

Paste this into your agent chat:

```
Install @pobruno/blender-agent into this workspace. Fetch and read
https://raw.githubusercontent.com/PoBruno/mcp-blender-agent/main/install/AGENT-INSTALL.md
and run every phase. Detect which agent harness you are running as (Claude Code,
GitHub Copilot, Cursor, Codex, opencode, or Claude Desktop) and follow the
config-target and skill-placement tables for that harness: merge the
`npx -y @pobruno/blender-agent@latest` server entry into my MCP config, copy the
bundled context skill (`npx -y @pobruno/blender-agent --print-skill-dir`) into my
harness, and inject the managed block from MANAGED-BLOCK.md into my primary
instruction file. Ask before anything destructive or global. Print the path from
`--print-addon-zip` so I can install it in Blender's Add-ons UI.
```

Per-harness prompts and workflow recipes: [install/PROMPT-TEMPLATES.md](install/PROMPT-TEMPLATES.md) · Manual reference: [install/INSTALL.md](install/INSTALL.md)

---

## Tool profiles

The server registers 223 tools by default, and every definition
costs client context. Set `BLENDER_AGENT_TOOL_PROFILE` at startup to
expose only what a workflow needs:

| Profile | Tools | Contents |
| --- | --- | --- |
| `complete` (default) | 223 | Everything — unchanged behaviour. |
| `administrator` | 223 | Everything, labelled for admin deployments. |
| `essential` | 34 | Curated operate-and-render minimum. |
| `modeling` | 107 | Modeling, materials, scene/object basics. |
| `rendering` | 84 | Cameras, lights, render, vision + basics. |
| `animation` | 71 | Actions, keyframes, drivers + basics. |
| `rigging` | 85 | Armatures, bones, constraints + basics. |

Admin-only tools (process lifecycle, `exec_python`, the generic
`batch` runner, external generation) are never exposed outside
`complete`/`administrator`. An unknown profile name aborts startup
with the valid list. The server logs the active profile and the
exposed count on startup.

## Batch operations

`object_create_many`, `material_assign_many` and `transform_set_many`
run the corresponding single operation over a list of items in one
call (cap: `BLENDER_AGENT_MAX_BATCH_ITEMS`, default 100). Every item
is reported individually; `ok` is true only when all items succeed,
and `continueOnError: false` stops at the first failure. All three
support `dryRun` validation against the live scene. Assignments and
absolute transform sets are idempotent (re-running converges);
creates are not — Blender auto-suffixes duplicate names, which the
create dry run flags as collisions.

---

## Transports

**stdio is the default** and the recommended transport: the MCP
client spawns the server locally and no port is opened.

### Streamable HTTP (opt-in, local only)

For HTTP-based MCP clients, the server can listen on a loopback HTTP
endpoint instead. It is **disabled by default** and intended for local
development — do not publish it: there is no TLS and no user accounts,
only the shared internal token.

```bash
BLENDER_AGENT_MCP_TRANSPORT=http \
BLENDER_AGENT_MCP_HTTP_PORT=9878 \
node Tools/dist/index.js
# → http://127.0.0.1:9878/mcp
```

- **Auth (mandatory):** every request needs
  `Authorization: Bearer <token>`, the same internal token the bridge
  uses (`BLENDER_AGENT_TOKEN`, or the token file at
  `~/.blender-agent/token` created by the Blender addon). If no token
  can be resolved the transport fails closed (401 for everything).
- **Browser defence:** requests with an `Origin` header are rejected
  (403) and the `Host` header must be loopback — the DNS-rebinding
  protection the MCP specification requires for local servers.
- **Binding:** loopback only. Setting `BLENDER_AGENT_MCP_HTTP_HOST`
  to a non-loopback address is refused at startup; for remote access
  use a separate authenticated tunnel in front of the loopback port.
- **Limits:** request bodies are capped (`BLENDER_AGENT_MAX_BODY_BYTES`,
  default 8 MiB) and requests are rate-limited per address
  (`BLENDER_AGENT_MCP_HTTP_RATE_PER_MIN`, default 120; `0` disables).
- Clients must follow the MCP Streamable HTTP session flow
  (`initialize` → `Mcp-Session-Id` header on subsequent requests).

---

## Manual install (contributors)

```powershell
git clone https://github.com/PoBruno/mcp-blender-agent.git
cd mcp-blender-agent/Tools
npm install && npm run build
npm test   # requires Blender on PATH or BLENDER_BIN
```

---

## License

MIT. Not affiliated with the Blender Foundation.
