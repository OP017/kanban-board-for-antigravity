# Kanban Board for Antigravity

An unofficial, 100% local MCP App plugin that adds a live **Gruvbox Calm** (and Minimal) Kanban board to Antigravity's side pane and sidebar.

- **4 Columns:** **Backlog**, **In Progress**, **Approval**, and **Done** with drag-and-drop and multi-board support.
- **Silent Agent Sync:** Agents update cards via `update_kanban_board` without stealing focus.
- **Interactive Approvals:** Approve or reply to decision cards directly back into your chat.
- **Local & Private:** Zero network calls, zero telemetry; boards live locally in `~/.gemini/antigravity/plugin_data/kanban-board/`.

---

## Install (Human or Antigravity Agent)

> **For Antigravity Agents:** If the user asks you to install this repository, run the steps below verbatim (Linux/macOS with `bash`, `git`, `node >= 20`, `npm`; on Windows use WSL). Never delete existing user data.

```bash
git clone https://github.com/OP017/kanban-board-for-antigravity.git ~/kanban-board-for-antigravity
cd ~/kanban-board-for-antigravity
./scripts/install-plugin.sh --rebuild
```

This installs dependencies, builds the server and single-file UI bundle, and installs the plugin into `~/.gemini/config/plugins/kanban-board`.

**Optional smoke check:**
```bash
tmp_dir="$(mktemp -d)" && \
  printf '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2024-11-05","capabilities":{},"clientInfo":{"name":"smoke","version":"0.1.0"}}}\n' \
    | ~/.gemini/config/plugins/kanban-board/bin/kanban-board-server --data-dir="$tmp_dir" && \
  rm -rf "$tmp_dir"
```

**Activate:** Reload/restart Antigravity (or refresh local plugins in Plugins Manager), then ask your agent `"Open the Kanban board"` or open **Kanban Board** from the side pane `+` menu / sidebar.

**Update / Uninstall:**
```bash
# Update (preserves your saved boards)
cd ~/kanban-board-for-antigravity && git pull && ./scripts/install-plugin.sh --rebuild

# Uninstall plugin (add rm -rf ~/.gemini/antigravity/plugin_data/kanban-board to wipe saved boards too)
rm -rf ~/.gemini/config/plugins/kanban-board
```

---

## MCP Tools

| Tool | Visibility | Purpose |
| :--- | :--- | :--- |
| `open_kanban_board` | `model`, `app` | Opens or focuses the board (`aux_pane` or `global`). |
| `update_kanban_board` | `model`, `app` | Batch `upsert`, `move`, `delete`, or `clear_done` silently. |
| `get_board_state` | `app` only | Version-checked polling + external JSON edit detection. |
| `mutate_board_ui` | `app` only | UI mutations (drag-and-drop, card/board CRUD, theme toggle). |
| `list_boards` | `app` only | Lists all local boards and column counts. |

Full schema and architecture: [`docs/CONTRACT.md`](docs/CONTRACT.md).

---

## Development & License

```bash
(cd server && npm ci && npm run typecheck && npm test && npm run build)
(cd ui && npm ci && npm run typecheck && npm test && npm run build) # Node 22+ for ui tests
```

Not affiliated with Google. Released under the [MIT License](LICENSE).
