# Kanban Board for Antigravity — Shared Contract (`v0.1.0`)

## 1. Constants & Paths
- Plugin name: `kanban-board`
- MCP server name: `kanban-board` (Antigravity namespaced: `kanban-board_kanban-board`)
- UI Resource URI: `ui://kanban-board/app.html`
- UI MIME Type: `text/html;profile=mcp-app`
- Default `dataDir`: `~/.gemini/antigravity/kanban-board-data` (overridden by `--data-dir=${PLUGIN_DATA}`)
- Default `brainDir`: `~/.gemini/antigravity/brain` (overridden by `--brain-dir=...`) — strictly read-only for subagent transcript preview enrichment.
- Never spawn `agy` CLI or any child process from the MCP server.

## 2. TypeScript Data Contract (Server & UI MUST match identically)

```ts
export type ColumnId = 'backlog' | 'in_progress' | 'waiting_approval' | 'done';
export type Priority = 'low' | 'normal' | 'high';
export type UiStyle = 'gruvbox' | 'minimal';
export type LinkKind = 'file' | 'url' | 'conversation';

export interface CardLink {
  label: string;
  uri: string;
  kind: LinkKind;
}

export interface SubagentLiveInfo {
  conversationId: string;
  found: boolean;
  stepCount: number;
  lastUpdatedAt: string | null;
  lastSnippet: string | null;
}

export interface KanbanCard {
  id: string;
  title: string;
  column: ColumnId;
  order: number;
  priority: Priority;
  summary: string;
  details?: string;
  decisionPrompt?: string;
  agent?: string;
  model?: string;
  conversationId?: string;
  links: CardLink[];
  tags: string[];
  createdAt: string;
  updatedAt: string;
  completedAt?: string;
  /** Enriched at read-time by server if conversationId is set (not persisted to board JSON) */
  liveSubagent?: SubagentLiveInfo;
}

export interface KanbanBoard {
  id: string;
  title: string;
  version: number;
  createdAt: string;
  updatedAt: string;
  cards: KanbanCard[];
}

export interface BoardSummary {
  id: string;
  title: string;
  version: number;
  updatedAt: string;
  counts: Record<ColumnId, number>;
  totalCards: number;
}

export interface BoardPayload {
  board: KanbanBoard;
  boards: BoardSummary[];
  uiStyle: UiStyle;
  dataFile: string;
}

export interface PollBoardPayload {
  unchanged: boolean;
  boardId: string;
  version: number;
  uiStyle: UiStyle;
  board?: KanbanBoard;
  boards: BoardSummary[];
  dataFile: string;
}
```

## 3. MCP Tools

### Model + App (`visibility: ['model', 'app']`)
1. `open_kanban_board`
   - Entrypoints:
     - `{"type": "aux_pane", "title": "Kanban Board", "hideFloatingComposer": true}`
     - `{"type": "global", "title": "Kanban Board"}`
   - Input (all optional, `{}` works cleanly): `boardId?: string`, `title?: string`.
   - Returns: concise text summary + `structuredContent: BoardPayload`.

2. `update_kanban_board`
   - Visibility: `['model', 'app']` (no `resourceUri`, so updates do not steal focus or reopen the pane).
   - Input: `boardId?: string`, `boardTitle?: string`, `actions: Array<upsert | move | delete | clear_done>`.
   - Returns: concise action summary text + `structuredContent: BoardPayload`.

### App-Only (`visibility: ['app']`)
3. `get_board_state` — `{ boardId?: string, knownVersion?: number }` → `PollBoardPayload` (detects external disk JSON edits and read-only subagent transcript updates).
4. `mutate_board_ui` — `{ boardId?: string, op: ... }` → `BoardPayload` (card CRUD, drag-and-drop moves, multi-board CRUD, theme toggle).
5. `list_boards` — `{}` → `{ activeBoardId: string, uiStyle: UiStyle, boards: BoardSummary[] }`.

## 4. Storage Layout & External Edit Support
- `${dataDir}/meta.json`: `{ activeBoardId: string, uiStyle: UiStyle }`
- `${dataDir}/boards/<safeBoardId>.json`: `KanbanBoard` JSON (2-space indent, atomic `.tmp.<pid>.<rand>` + `renameSync`).
- `safeBoardId` validation: `/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/` (blocks path traversal).
- External edit detection compares serialized `rawText` snapshots so self-writes never cause spurious version bumps while direct external edits are detected immediately.
