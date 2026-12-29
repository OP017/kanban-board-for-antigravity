# Kanban Board for Antigravity

Local-only MCP App plugin providing a **Gruvbox Calm** (and Minimal) interactive Kanban board in Antigravity's side pane (`aux_pane`) and full-page sidebar (`global`).

## Columns
1. **Backlog** (`backlog`)
2. **In Progress** (`in_progress`)
3. **Approval** (`waiting_approval`)
4. **Done** (`done`)

## Highlights
- Silent background updates from agents (`update_kanban_board`) plus external disk JSON edit detection.
- One-click **Approve** and **Reply** actions on decision cards via `app.sendMessage()`.
- Clickable `file://` links (open in side pane), `https://` links, and read-only subagent progress badges.
- Zero external network calls and zero CLI subprocesses.
