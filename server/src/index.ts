import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { BoardStore } from './store.js';
import { computeSubagentFingerprint, enrichBoardWithSubagents } from './subagent.js';
import type {
  BoardAction,
  BoardPayload,
  KanbanBoard,
  ListBoardsPayload,
  PollBoardPayload,
  UiBoardOp,
} from './types.js';

export const APP_RESOURCE_URI = 'ui://kanban-board/app.html';
export const APP_MIME_TYPE = 'text/html;profile=mcp-app';

export interface KanbanBoardConfig {
  dataDir: string;
  brainDir: string;
}

export function getDefaultDataDir(): string {
  return path.join(os.homedir(), '.gemini', 'antigravity', 'kanban-board-data');
}

export function getDefaultBrainDir(): string {
  return path.join(os.homedir(), '.gemini', 'antigravity', 'brain');
}

export function parseCliArgs(argv: string[]): KanbanBoardConfig {
  let dataDir = getDefaultDataDir();
  let brainDir = getDefaultBrainDir();

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg.startsWith('--data-dir=')) {
      const val = arg.slice('--data-dir='.length).trim();
      if (val) dataDir = val;
    } else if (arg === '--data-dir' && argv[i + 1]) {
      dataDir = argv[++i].trim();
    } else if (arg.startsWith('--brain-dir=')) {
      const val = arg.slice('--brain-dir='.length).trim();
      if (val) brainDir = val;
    } else if (arg === '--brain-dir' && argv[i + 1]) {
      brainDir = argv[++i].trim();
    }
  }

  return { dataDir, brainDir };
}

function buildFallbackHtml(checkedPaths: string[]): string {
  const escaped = checkedPaths
    .map((p) => p.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'))
    .join('\n');
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Kanban Board</title>
  <style>
    body {
      margin: 0;
      padding: 20px;
      font-family: var(--font-sans, system-ui, -apple-system, sans-serif);
      background: var(--color-background-primary, #1d2021);
      color: var(--color-text-primary, #ebdbb2);
      line-height: 1.5;
    }
    .card {
      max-width: 560px;
      margin: 24px auto;
      padding: 18px 20px;
      border-radius: 10px;
      border: 1px solid var(--color-border-primary, #3c3836);
      background: var(--color-background-secondary, #282828);
    }
    h1 { font-size: 16px; margin: 0 0 8px; }
    p { font-size: 13px; color: var(--color-text-secondary, #bdae93); margin: 0 0 12px; }
    pre {
      margin: 0;
      padding: 10px;
      border-radius: 6px;
      font-size: 11px;
      overflow-x: auto;
      background: var(--color-background-tertiary, #1d2021);
      color: var(--color-text-secondary, #bdae93);
    }
  </style>
</head>
<body>
  <div class="card">
    <h1>Kanban Board UI Bundle Not Built Yet</h1>
    <p>Build <code>ui/dist/app.html</code> (or set <code>KANBAN_BOARD_APP_HTML</code>) and reopen Kanban Board.</p>
    <pre>${escaped}</pre>
  </div>
</body>
</html>`;
}

function resolveAppHtml(): string {
  const currentDir = path.dirname(fileURLToPath(import.meta.url));
  const candidates: string[] = [];

  if (process.env.KANBAN_BOARD_APP_HTML?.trim()) {
    candidates.push(process.env.KANBAN_BOARD_APP_HTML.trim());
  }
  // Installed plugin layout: ${PLUGIN_ROOT}/dist/server/index.js -> ${PLUGIN_ROOT}/dist/ui/app.html
  candidates.push(path.resolve(currentDir, '..', 'ui', 'app.html'));
  // Sibling fallback: <dir>/app.html
  candidates.push(path.resolve(currentDir, 'app.html'));
  // Dev repo layout: server/dist/index.js (or server/src/index.ts) -> ui/dist/app.html
  candidates.push(path.resolve(currentDir, '..', '..', 'ui', 'dist', 'app.html'));

  for (const filePath of candidates) {
    try {
      if (fs.existsSync(filePath) && fs.statSync(filePath).isFile()) {
        return fs.readFileSync(filePath, 'utf8');
      }
    } catch {
      // Try next candidate
    }
  }

  return buildFallbackHtml(candidates);
}

const columnIdSchema = z.enum(['backlog', 'in_progress', 'waiting_approval', 'done']);
const prioritySchema = z.enum(['low', 'normal', 'high']);
const uiStyleSchema = z.enum(['gruvbox', 'minimal']);
const linkKindSchema = z.enum(['file', 'url', 'conversation']);

const cardLinkSchema = z.object({
  label: z.string().min(1),
  uri: z.string().min(1),
  kind: linkKindSchema,
});

const cardFieldsSchema = {
  title: z.string().optional(),
  column: columnIdSchema.optional(),
  order: z.number().int().min(0).optional(),
  priority: prioritySchema.optional(),
  summary: z.string().optional(),
  details: z.string().optional(),
  decisionPrompt: z.string().optional(),
  agent: z.string().optional(),
  model: z.string().optional(),
  conversationId: z.string().optional(),
  links: z.array(cardLinkSchema).optional(),
  tags: z.array(z.string()).optional(),
};

const boardActionSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('upsert'),
    card: z.object({
      id: z.string().min(1),
      ...cardFieldsSchema,
    }),
  }),
  z.object({
    type: z.literal('move'),
    id: z.string().min(1),
    column: columnIdSchema,
    order: z.number().int().min(0).optional(),
    summary: z.string().optional(),
    details: z.string().optional(),
    decisionPrompt: z.string().optional(),
  }),
  z.object({
    type: z.literal('delete'),
    id: z.string().min(1),
  }),
  z.object({
    type: z.literal('clear_done'),
  }),
]);

const uiBoardOpSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('upsert_card'),
    card: z.object({
      id: z.string().optional(),
      ...cardFieldsSchema,
    }),
  }),
  z.object({
    type: z.literal('move_card'),
    id: z.string().min(1),
    column: columnIdSchema,
    order: z.number().int().min(0).optional(),
  }),
  z.object({
    type: z.literal('delete_card'),
    id: z.string().min(1),
  }),
  z.object({
    type: z.literal('clear_done'),
  }),
  z.object({
    type: z.literal('create_board'),
    id: z.string().optional(),
    title: z.string().min(1),
  }),
  z.object({
    type: z.literal('rename_board'),
    boardId: z.string().min(1),
    title: z.string().min(1),
  }),
  z.object({
    type: z.literal('delete_board'),
    boardId: z.string().min(1),
  }),
  z.object({
    type: z.literal('set_active_board'),
    boardId: z.string().min(1),
  }),
  z.object({
    type: z.literal('set_ui_style'),
    uiStyle: uiStyleSchema,
  }),
]);

function formatBoardSummaryText(board: KanbanBoard): string {
  const counts = {
    backlog: 0,
    in_progress: 0,
    waiting_approval: 0,
    done: 0,
  };
  for (const card of board.cards) {
    counts[card.column]++;
  }
  return `Kanban Board "${board.title}" (${board.id}, v${board.version}): ${board.cards.length} card(s) — Backlog: ${counts.backlog}, In Progress: ${counts.in_progress}, Waiting Approval: ${counts.waiting_approval}, Done: ${counts.done}.`;
}

export function createKanbanBoardServer(config: KanbanBoardConfig): McpServer {
  const store = new BoardStore(config.dataDir);
  const lastServedSubagentFingerprint = new Map<string, string>();

  const server = new McpServer({
    name: 'kanban-board',
    version: '0.1.0',
  });

  const buildPayload = (rawBoard: KanbanBoard): BoardPayload => {
    const fingerprint = computeSubagentFingerprint(config.brainDir, rawBoard.cards);
    lastServedSubagentFingerprint.set(rawBoard.id, fingerprint);
    const enriched = enrichBoardWithSubagents(rawBoard, config.brainDir);
    const meta = store.getMeta();
    return {
      board: enriched,
      boards: store.listBoardSummaries(),
      uiStyle: meta.uiStyle,
      dataFile: store.getBoardFilePath(rawBoard.id),
    };
  };

  // UI Resource: ui://kanban-board/app.html
  server.registerResource(
    'Kanban Board',
    APP_RESOURCE_URI,
    {
      description: 'Interactive Kanban Board for Antigravity MCP App HTML bundle.',
      mimeType: APP_MIME_TYPE,
      _meta: {
        ui: {
          prefersBorder: false,
        },
      },
    },
    async () => ({
      contents: [
        {
          uri: APP_RESOURCE_URI,
          mimeType: APP_MIME_TYPE,
          text: resolveAppHtml(),
        },
      ],
    }),
  );

  // Tool 1: open_kanban_board (Model + App, aux_pane + global)
  server.registerTool(
    'open_kanban_board',
    {
      title: 'Kanban Board',
      description:
        'Open the interactive Kanban Board for Antigravity in the side pane or full page to track backlog, in-progress tasks, waiting-approval items, and completed work.',
      inputSchema: {
        boardId: z.string().optional(),
        title: z.string().optional(),
      },
      _meta: {
        ui: {
          resourceUri: APP_RESOURCE_URI,
          visibility: ['model', 'app'],
        },
        'com.google.antigravity/ui': {
          entrypoints: [
            { type: 'aux_pane', title: 'Kanban Board', hideFloatingComposer: true },
            { type: 'global', title: 'Kanban Board' },
          ],
        },
      },
    },
    async (args) => {
      const { board } = store.resolveOrCreateBoard(
        args?.boardId,
        args?.title,
        Boolean(args?.boardId),
      );
      const payload = buildPayload(board);
      return {
        content: [
          {
            type: 'text',
            text: formatBoardSummaryText(payload.board),
          },
        ],
        structuredContent: payload as unknown as Record<string, unknown>,
      };
    },
  );

  // Tool 2: update_kanban_board (Model + App, NO resourceUri)
  server.registerTool(
    'update_kanban_board',
    {
      title: 'Update Kanban Board',
      description:
        'Apply batch card updates (upsert, move, delete, clear_done) to a Kanban Board without stealing UI focus.',
      inputSchema: {
        boardId: z.string().optional(),
        boardTitle: z.string().optional(),
        actions: z.array(boardActionSchema),
      },
      _meta: {
        ui: {
          visibility: ['model', 'app'],
        },
      },
    },
    async (args) => {
      const { board, summaryLines } = store.applyActions(
        args.boardId,
        args.actions as BoardAction[],
        args.boardTitle,
      );
      const payload = buildPayload(board);
      const details =
        summaryLines.length > 0 ? `\n- ${summaryLines.join('\n- ')}` : '\n- No actions applied.';
      return {
        content: [
          {
            type: 'text',
            text: `${formatBoardSummaryText(payload.board)}${details}`,
          },
        ],
        structuredContent: payload as unknown as Record<string, unknown>,
      };
    },
  );

  // Tool 3: get_board_state (App-Only polling with external edit & live subagent change detection)
  server.registerTool(
    'get_board_state',
    {
      title: 'Get Board State',
      description:
        'Poll the latest Kanban Board state, detecting external disk edits and live subagent transcript updates.',
      inputSchema: {
        boardId: z.string().optional(),
        knownVersion: z.number().int().min(0).optional(),
      },
      _meta: {
        ui: {
          visibility: ['app'],
        },
      },
    },
    async (args) => {
      const { board, externalChanged } = store.resolveOrCreateBoard(args?.boardId);
      const meta = store.getMeta();
      const boards = store.listBoardSummaries();
      const dataFile = store.getBoardFilePath(board.id);

      const currentFingerprint = computeSubagentFingerprint(config.brainDir, board.cards);
      const previousFingerprint = lastServedSubagentFingerprint.get(board.id);
      const subagentChanged =
        previousFingerprint !== undefined && previousFingerprint !== currentFingerprint;

      const isUnchanged =
        args?.knownVersion !== undefined &&
        board.version === args.knownVersion &&
        !externalChanged &&
        !subagentChanged;

      let payload: PollBoardPayload;
      if (isUnchanged) {
        payload = {
          unchanged: true,
          boardId: board.id,
          version: board.version,
          uiStyle: meta.uiStyle,
          boards,
          dataFile,
        };
      } else {
        lastServedSubagentFingerprint.set(board.id, currentFingerprint);
        const enriched = enrichBoardWithSubagents(board, config.brainDir);
        payload = {
          unchanged: false,
          boardId: enriched.id,
          version: enriched.version,
          uiStyle: meta.uiStyle,
          board: enriched,
          boards,
          dataFile,
        };
      }

      return {
        content: [
          {
            type: 'text',
            text: JSON.stringify(payload),
          },
        ],
        structuredContent: payload as unknown as Record<string, unknown>,
      };
    },
  );

  // Tool 4: mutate_board_ui (App-Only interactive mutations)
  server.registerTool(
    'mutate_board_ui',
    {
      title: 'Mutate Board (UI)',
      description: 'Apply an interactive UI mutation to cards, boards, or UI style preferences.',
      inputSchema: {
        boardId: z.string().optional(),
        op: uiBoardOpSchema,
      },
      _meta: {
        ui: {
          visibility: ['app'],
        },
      },
    },
    async (args) => {
      const { board, summary } = store.applyUiOp(args.boardId, args.op as UiBoardOp);
      const payload = buildPayload(board);
      return {
        content: [
          {
            type: 'text',
            text: `${summary}\n${formatBoardSummaryText(payload.board)}`,
          },
        ],
        structuredContent: payload as unknown as Record<string, unknown>,
      };
    },
  );

  // Tool 5: list_boards (App-Only)
  server.registerTool(
    'list_boards',
    {
      title: 'List Boards',
      description: 'List all available Kanban Boards along with active board and UI style.',
      inputSchema: {},
      _meta: {
        ui: {
          visibility: ['app'],
        },
      },
    },
    async () => {
      const boards = store.listBoardSummaries();
      const meta = store.getMeta();
      const payload: ListBoardsPayload = {
        activeBoardId: meta.activeBoardId,
        uiStyle: meta.uiStyle,
        boards,
      };
      return {
        content: [
          {
            type: 'text',
            text: JSON.stringify(payload),
          },
        ],
        structuredContent: payload as unknown as Record<string, unknown>,
      };
    },
  );

  // Ensure fs.watch handle is released when server closes
  const originalClose = server.close.bind(server);
  server.close = async () => {
    store.close();
    return originalClose();
  };

  return server;
}

function isMainModule(): boolean {
  if (!process.argv[1]) return false;
  try {
    return fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
  }
}

async function main(): Promise<void> {
  const config = parseCliArgs(process.argv.slice(2));
  const server = createKanbanBoardServer(config);
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

if (isMainModule()) {
  main().catch((err) => {
    process.stderr.write(
      `[kanban-board-server] Fatal error: ${err instanceof Error ? err.stack ?? err.message : String(err)}\n`,
    );
    process.exit(1);
  });
}
