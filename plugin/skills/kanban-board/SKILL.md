---
name: kanban-board
description: >-
  Open and update the interactive Kanban Board in the side pane to track
  backlog, in-progress agent tasks, user approval/decision gates, and completed
  deliverables. Use when the user asks to open the Kanban board, track task
  status visually, or during multi-agent sessions.
---

# Kanban Board

Use the `kanban-board_kanban-board` MCP server to keep the user's side-pane Kanban board live and accurate:

1. **Open / Focus the board:** Call `open_kanban_board` (with `{}` for the active board, or specify `boardId` and `title` for a project-specific board).
2. **Update tasks silently without stealing focus:** Call `update_kanban_board` with batch `actions`:
   - `upsert`: create or update a card (`id`, `title`, `column`, `summary`, `details`, `decisionPrompt`, `agent`, `model`, `conversationId`, `links`, `tags`, `priority`).
   - `move`: move a card across `backlog`, `in_progress`, `waiting_approval`, `done` with an updated `summary`.
   - `delete` / `clear_done`: remove obsolete or finished cards.
3. **Column discipline:**
   - `backlog`: queued work not yet started.
   - `in_progress`: actively running work or subagent (include `agent`, `model`, and `conversationId` when delegating).
   - `waiting_approval`: requires a real user decision or unblock right now (always set a concise `decisionPrompt` so the user can approve or reply directly from the card).
   - `done`: verified completed work (include concise result `summary` and clickable `file://` or `https://` `links`).
4. **Respond concisely:** After updating the board, summarize only key state changes or decisions needed — let the live board carry the visual status.
