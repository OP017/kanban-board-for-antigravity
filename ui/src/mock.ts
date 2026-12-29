import type {
  BoardPayload,
  BoardSummary,
  BoardUiOp,
  ColumnId,
  KanbanBoard,
  KanbanCard,
  PollBoardPayload,
  UiStyle,
} from './types.ts';
import { getColumnCounts } from './helpers.ts';

function isoMinutesAgo(minutes: number): string {
  return new Date(Date.now() - minutes * 60_000).toISOString();
}

function buildInitialBoards(): Map<string, KanbanBoard> {
  const demoBoard: KanbanBoard = {
    id: 'demo-sprint',
    title: 'Kanban Board Demo',
    version: 7,
    createdAt: isoMinutesAgo(320),
    updatedAt: isoMinutesAgo(2),
    cards: [
      {
        id: 'approval-csp-policy',
        title: 'Single-file bundle & CSP compliance approval',
        column: 'waiting_approval',
        order: 0,
        priority: 'high',
        summary: 'UI bundle built as a single HTML file with no external scripts or links. Global view and side-pane permissions verified.',
        details:
          'Built dist/app.html via Vite + vite-plugin-singlefile. Chat message buttons automatically hide in global view when messaging is unavailable.',
        decisionPrompt:
          'If approved, I will finish installing the plugin (~/.gemini/config/plugins/kanban-board) and reload the MCP server.',
        agent: 'UI Builder',
        model: 'Agent',
        conversationId: '00000000-0000-4000-8000-000000000001',
        links: [
          {
            label: 'CONTRACT.md',
            uri: 'file:///workspace/kanban-board-for-antigravity/docs/CONTRACT.md',
            kind: 'file',
          },
          {
            label: 'MCP Ext-Apps Spec',
            uri: 'https://github.com/modelcontextprotocol/ext-apps',
            kind: 'url',
          },
        ],
        tags: ['ui', 'approval', 'bundle'],
        createdAt: isoMinutesAgo(45),
        updatedAt: isoMinutesAgo(2),
        liveSubagent: {
          conversationId: '00000000-0000-4000-8000-000000000001',
          found: true,
          stepCount: 14,
          lastUpdatedAt: isoMinutesAgo(1),
          lastSnippet: 'npm run typecheck && npm test && npm run build — 0 errors.',
        },
      },
      {
        id: 'server-storage-watch',
        title: 'Atomic JSON writes + external edit detection',
        column: 'in_progress',
        order: 0,
        priority: 'high',
        summary: 'Conflict-free disk persistence using mtimeMs checks and .tmp.<pid> + renameSync.',
        details:
          'Manual edits on disk bump the board version so the UI refreshes immediately. Falls back safely if fs.watch hits ENOSPC.',
        agent: 'Server Builder',
        model: 'Agent',
        conversationId: '00000000-0000-4000-8000-000000000002',
        links: [
          {
            label: 'server/src/store.ts',
            uri: 'file:///workspace/kanban-board-for-antigravity/server/src/store.ts',
            kind: 'file',
          },
        ],
        tags: ['mcp', 'storage', 'fs'],
        createdAt: isoMinutesAgo(90),
        updatedAt: isoMinutesAgo(5),
        liveSubagent: {
          conversationId: '00000000-0000-4000-8000-000000000002',
          found: true,
          stepCount: 9,
          lastUpdatedAt: isoMinutesAgo(4),
          lastSnippet: 'store.test.ts: all unit tests passed (atomic write, traversal guard, mtime bump).',
        },
      },
      {
        id: 'drag-drop-narrow-ux',
        title: 'Narrow side-pane List / Columns toggle',
        column: 'in_progress',
        order: 1,
        priority: 'normal',
        summary: 'Stacked collapsible lanes and horizontal scroll-snap columns below 760px.',
        agent: 'UI Builder',
        model: 'Agent',
        links: [],
        tags: ['ux', 'responsive'],
        createdAt: isoMinutesAgo(70),
        updatedAt: isoMinutesAgo(14),
      },
      {
        id: 'backlog-smoke-test',
        title: 'Live Antigravity side-pane + global smoke test',
        column: 'backlog',
        order: 0,
        priority: 'normal',
        summary: 'Verify both the side pane and sidebar full-page view after installation.',
        agent: 'Coordinator',
        model: 'Agent',
        links: [],
        tags: ['qa', 'smoke'],
        createdAt: isoMinutesAgo(120),
        updatedAt: isoMinutesAgo(60),
      },
      {
        id: 'backlog-docs-polish',
        title: 'Installation docs and sample prompts',
        column: 'backlog',
        order: 1,
        priority: 'low',
        summary: 'Add quick-start setup steps and agent usage examples to README.',
        links: [
          {
            label: 'README.md',
            uri: 'file:///workspace/kanban-board-for-antigravity/README.md',
            kind: 'file',
          },
        ],
        tags: ['docs'],
        createdAt: isoMinutesAgo(150),
        updatedAt: isoMinutesAgo(110),
      },
      {
        id: 'done-contract',
        title: 'Shared CONTRACT.md and tool schema',
        column: 'done',
        order: 0,
        priority: 'normal',
        summary: 'Frozen 5 MCP tools (open, update, get_board_state, mutate_board_ui, list_boards) and TypeScript contract.',
        agent: 'Coordinator',
        model: 'Agent',
        links: [
          {
            label: 'CONTRACT.md',
            uri: 'file:///workspace/kanban-board-for-antigravity/docs/CONTRACT.md',
            kind: 'file',
          },
        ],
        tags: ['architecture', 'contract'],
        createdAt: isoMinutesAgo(240),
        updatedAt: isoMinutesAgo(85),
        completedAt: isoMinutesAgo(85),
      },
    ],
  };

  const secondaryBoard: KanbanBoard = {
    id: 'side-project',
    title: 'Sample Project Board',
    version: 3,
    createdAt: isoMinutesAgo(900),
    updatedAt: isoMinutesAgo(35),
    cards: [
      {
        id: 'api-rate-limiter',
        title: 'Token-bucket rate limiter integration',
        column: 'in_progress',
        order: 0,
        priority: 'high',
        summary: 'In-memory rate limiter and unit tests for HTTP endpoints.',
        tags: ['backend', 'security'],
        links: [],
        createdAt: isoMinutesAgo(500),
        updatedAt: isoMinutesAgo(35),
      },
      {
        id: 'ci-workflow',
        title: 'GitHub Actions test & lint workflow',
        column: 'backlog',
        order: 0,
        priority: 'normal',
        summary: 'Run typecheck and unit tests automatically on every pull request.',
        tags: ['ci'],
        links: [],
        createdAt: isoMinutesAgo(600),
        updatedAt: isoMinutesAgo(180),
      },
      {
        id: 'initial-scaffold',
        title: 'Project scaffold and TypeScript config',
        column: 'done',
        order: 0,
        priority: 'normal',
        summary: 'Strict tsconfig and Node test runner configured.',
        tags: ['setup'],
        links: [],
        createdAt: isoMinutesAgo(400),
        updatedAt: isoMinutesAgo(120),
        completedAt: isoMinutesAgo(120),
      },
    ],
  };

  return new Map<string, KanbanBoard>([
    [demoBoard.id, demoBoard],
    [secondaryBoard.id, secondaryBoard],
  ]);
}

function summarizeBoard(board: KanbanBoard): BoardSummary {
  return {
    id: board.id,
    title: board.title,
    version: board.version,
    updatedAt: board.updatedAt,
    counts: getColumnCounts(board.cards),
    totalCards: board.cards.length,
  };
}

function slugifyId(input: string, fallbackPrefix: string): string {
  const slug = input
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
  const rand = Math.random().toString(36).slice(2, 6);
  return slug ? `${slug}-${rand}` : `${fallbackPrefix}-${rand}`;
}

export class MockStore {
  private boards: Map<string, KanbanBoard>;
  private activeBoardId: string;
  private uiStyle: UiStyle;

  constructor() {
    this.boards = buildInitialBoards();
    this.activeBoardId = 'demo-sprint';
    this.uiStyle = 'gruvbox';
  }

  private getBoard(boardId?: string): KanbanBoard {
    const id = boardId && this.boards.has(boardId) ? boardId : this.activeBoardId;
    const found = this.boards.get(id);
    if (found) return found;
    const first = this.boards.values().next().value;
    if (first) {
      this.activeBoardId = first.id;
      return first;
    }
    const now = new Date().toISOString();
    const created: KanbanBoard = {
      id: 'default',
      title: 'Kanban Board',
      version: 1,
      createdAt: now,
      updatedAt: now,
      cards: [],
    };
    this.boards.set(created.id, created);
    this.activeBoardId = created.id;
    return created;
  }

  private listSummaries(): BoardSummary[] {
    return Array.from(this.boards.values()).map(summarizeBoard);
  }

  private toPayload(board: KanbanBoard): BoardPayload {
    return {
      board: structuredClone(board),
      boards: this.listSummaries(),
      uiStyle: this.uiStyle,
      dataFile: `~/.gemini/antigravity/kanban-board-data/boards/${board.id}.json (mock)`,
    };
  }

  getInitialPayload(boardId?: string): BoardPayload {
    return this.toPayload(this.getBoard(boardId));
  }

  poll(boardId?: string, knownVersion?: number): PollBoardPayload {
    const board = this.getBoard(boardId);
    const unchanged = knownVersion !== undefined && board.version === knownVersion;
    return {
      unchanged,
      boardId: board.id,
      version: board.version,
      uiStyle: this.uiStyle,
      board: unchanged ? undefined : structuredClone(board),
      boards: this.listSummaries(),
      dataFile: `~/.gemini/antigravity/kanban-board-data/boards/${board.id}.json (mock)`,
    };
  }

  mutate(boardId: string | undefined, op: BoardUiOp): BoardPayload {
    const now = new Date().toISOString();

    if (op.type === 'set_ui_style') {
      this.uiStyle = op.uiStyle;
      return this.toPayload(this.getBoard(boardId));
    }

    if (op.type === 'set_active_board') {
      if (this.boards.has(op.boardId)) {
        this.activeBoardId = op.boardId;
      }
      return this.toPayload(this.getBoard(this.activeBoardId));
    }

    if (op.type === 'create_board') {
      const id = op.id?.trim() || slugifyId(op.title, 'board');
      const created: KanbanBoard = {
        id,
        title: op.title.trim() || 'New Board',
        version: 1,
        createdAt: now,
        updatedAt: now,
        cards: [],
      };
      this.boards.set(id, created);
      this.activeBoardId = id;
      return this.toPayload(created);
    }

    if (op.type === 'rename_board') {
      const target = this.boards.get(op.boardId);
      if (target && op.title.trim()) {
        target.title = op.title.trim();
        target.version += 1;
        target.updatedAt = now;
      }
      return this.toPayload(this.getBoard(boardId));
    }

    if (op.type === 'delete_board') {
      if (this.boards.size > 1 && this.boards.has(op.boardId)) {
        this.boards.delete(op.boardId);
        if (this.activeBoardId === op.boardId) {
          this.activeBoardId = this.boards.keys().next().value ?? 'default';
        }
      }
      return this.toPayload(this.getBoard(this.activeBoardId));
    }

    const board = this.getBoard(boardId);

    if (op.type === 'upsert_card') {
      const input = op.card;
      const existingIdx = input.id ? board.cards.findIndex((c) => c.id === input.id) : -1;
      if (existingIdx >= 0) {
        const prev = board.cards[existingIdx];
        const nextCol: ColumnId = input.column ?? prev.column;
        const completedAt =
          nextCol === 'done'
            ? prev.completedAt ?? now
            : undefined;
        board.cards[existingIdx] = {
          ...prev,
          ...(input.title !== undefined ? { title: input.title } : {}),
          ...(input.column !== undefined ? { column: input.column } : {}),
          ...(input.order !== undefined ? { order: input.order } : {}),
          ...(input.priority !== undefined ? { priority: input.priority } : {}),
          ...(input.summary !== undefined ? { summary: input.summary } : {}),
          ...(input.details !== undefined ? { details: input.details } : {}),
          ...(input.decisionPrompt !== undefined ? { decisionPrompt: input.decisionPrompt } : {}),
          ...(input.agent !== undefined ? { agent: input.agent } : {}),
          ...(input.model !== undefined ? { model: input.model } : {}),
          ...(input.conversationId !== undefined ? { conversationId: input.conversationId } : {}),
          ...(input.links !== undefined ? { links: input.links } : {}),
          ...(input.tags !== undefined ? { tags: input.tags } : {}),
          updatedAt: now,
          completedAt,
        };
      } else {
        const column: ColumnId = input.column ?? 'backlog';
        const colCount = board.cards.filter((c) => c.column === column).length;
        const id = input.id?.trim() || slugifyId(input.title ?? 'card', 'card');
        const created: KanbanCard = {
          id,
          title: input.title?.trim() || id,
          column,
          order: input.order ?? colCount,
          priority: input.priority ?? 'normal',
          summary: input.summary ?? '',
          details: input.details,
          decisionPrompt: input.decisionPrompt,
          agent: input.agent,
          model: input.model,
          conversationId: input.conversationId,
          links: input.links ?? [],
          tags: input.tags ?? [],
          createdAt: now,
          updatedAt: now,
          completedAt: column === 'done' ? now : undefined,
        };
        board.cards.push(created);
      }
      board.version += 1;
      board.updatedAt = now;
      return this.toPayload(board);
    }

    if (op.type === 'move_card') {
      const card = board.cards.find((c) => c.id === op.id);
      if (card) {
        const destOthers = board.cards
          .filter((c) => c.column === op.column && c.id !== card.id)
          .sort((a, b) => a.order - b.order);
        const insertAt =
          op.order !== undefined
            ? Math.max(0, Math.min(op.order, destOthers.length))
            : destOthers.length;
        card.column = op.column;
        card.updatedAt = now;
        card.completedAt = op.column === 'done' ? card.completedAt ?? now : undefined;
        destOthers.splice(insertAt, 0, card);
        destOthers.forEach((c, idx) => {
          c.order = idx;
        });
        board.version += 1;
        board.updatedAt = now;
      }
      return this.toPayload(board);
    }

    if (op.type === 'delete_card') {
      const next = board.cards.filter((c) => c.id !== op.id);
      if (next.length !== board.cards.length) {
        board.cards = next;
        board.version += 1;
        board.updatedAt = now;
      }
      return this.toPayload(board);
    }

    if (op.type === 'clear_done') {
      const next = board.cards.filter((c) => c.column !== 'done');
      if (next.length !== board.cards.length) {
        board.cards = next;
        board.version += 1;
        board.updatedAt = now;
      }
      return this.toPayload(board);
    }

    return this.toPayload(board);
  }
}
