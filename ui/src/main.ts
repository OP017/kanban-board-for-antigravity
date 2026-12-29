import './styles.css';
import {
  App,
  applyDocumentTheme,
  applyHostStyleVariables,
} from '@modelcontextprotocol/ext-apps/app-with-deps';
import { z } from 'zod';
import type {
  BoardPayload,
  BoardUiOp,
  CardUpsertInput,
  ColumnId,
  KanbanCard,
  PollBoardPayload,
  UiStyle,
} from './types.ts';
import {
  extractDisplayPath,
  formatApprovalMessage,
  formatAskMessage,
  formatCardContextText,
  formatNewCardMessage,
  formatReplyMessage,
  isSafeFileUri,
  isSafeHttpUrl,
} from './helpers.ts';
import { renderApp, type AppCallbacks, type AppState } from './render.ts';
import { MockStore } from './mock.ts';

const POLL_INTERVAL_MS = 2_000;
const INITIAL_FALLBACK_MS = 600;
const TOAST_DURATION_MS = 2_800;

const ToggleAuxPaneResultSchema = z
  .object({
    isError: z.boolean().optional(),
  })
  .passthrough();

function isMockMode(): boolean {
  try {
    const params = new URLSearchParams(window.location.search);
    return params.get('mock') === '1' || params.get('mock') === 'true';
  } catch {
    return false;
  }
}

function parseStructuredContent<T>(result: unknown): T | null {
  if (!result || typeof result !== 'object') return null;
  const r = result as {
    structuredContent?: unknown;
    content?: Array<{ type?: string; text?: string }>;
  };
  if (r.structuredContent && typeof r.structuredContent === 'object') {
    return r.structuredContent as T;
  }
  if (Array.isArray(r.content)) {
    for (const block of r.content) {
      if (block?.type === 'text' && typeof block.text === 'string') {
        try {
          return JSON.parse(block.text) as T;
        } catch {
          // ignore non-JSON text
        }
      }
    }
  }
  return null;
}

function isValidUiStyle(val: unknown): val is UiStyle {
  return val === 'gruvbox' || val === 'minimal';
}

function applyUiStyle(style: UiStyle): void {
  document.documentElement.setAttribute('data-style', style);
}

function applyHostContext(ctx: ReturnType<App['getHostContext']> | undefined): void {
  if (!ctx) return;
  if (ctx.theme) {
    applyDocumentTheme(ctx.theme);
    document.documentElement.setAttribute('data-theme', ctx.theme);
  }
  if (ctx.styles?.variables) {
    applyHostStyleVariables(ctx.styles.variables);
  }
}

async function copyToClipboard(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // fallback below
  }
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(ta);
    return ok;
  } catch {
    return false;
  }
}

async function bootstrap(): Promise<void> {
  const root = document.getElementById('app');
  if (!root) return;

  const mock = isMockMode();
  const mockStore = mock ? new MockStore() : null;

  let app: App | null = null;
  let inFlight = false;
  let pollTimer: number | null = null;
  let toastTimer: number | null = null;
  let initialResultReceived = false;
  let requestedBoardId: string | undefined;
  let localStyleVersion = 0;
  let pendingPollPayload: PollBoardPayload | null = null;
  let lastWasWide = window.innerWidth >= 760;

  const state: AppState = {
    loading: true,
    refreshing: false,
    error: null,
    board: null,
    boards: [],
    uiStyle: 'gruvbox',
    dataFile: '',
    autoRefresh: true,
    narrowLayout: 'list',
    filterColumn: null,
    collapsedLanes: {},
    userToggledDone: false,

    canSendMessage: mock,
    canUpdateContext: mock,
    canOpenLinks: mock,
    mockMode: mock,

    selectedCardId: null,
    editingCard: false,
    showCreateCardModal: false,
    showBoardPopover: false,
    replyCardId: null,
    confirmActionKey: null,
    toastMessage: null,
    lastSyncedAt: null,
  };

  applyUiStyle(state.uiStyle);

  const isUserEditingInput = (): boolean => {
    if (state.showCreateCardModal || state.editingCard || state.showBoardPopover || state.replyCardId) {
      return true;
    }
    const active = document.activeElement;
    if (!active) return false;
    const tag = active.tagName;
    return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
  };

  const redraw = () => {
    applyUiStyle(state.uiStyle);
    renderApp(root, state, callbacks);
  };

  const showToast = (msg: string) => {
    state.toastMessage = msg;
    if (toastTimer !== null) {
      window.clearTimeout(toastTimer);
    }
    toastTimer = window.setTimeout(() => {
      state.toastMessage = null;
      toastTimer = null;
      if (!isUserEditingInput()) {
        redraw();
      }
    }, TOAST_DURATION_MS);
    if (!isUserEditingInput()) {
      redraw();
    } else {
      // Update toast DOM directly without re-rendering inputs
      let toastEl = root.querySelector<HTMLElement>('.kb-toast');
      if (!toastEl) {
        toastEl = document.createElement('div');
        toastEl.className = 'kb-toast';
        toastEl.setAttribute('role', 'status');
        root.appendChild(toastEl);
      }
      toastEl.textContent = msg;
    }
  };

  const applyBoardPayload = (payload: BoardPayload, capturedStyleVersion: number) => {
    state.board = payload.board;
    state.boards = payload.boards ?? [];
    state.dataFile = payload.dataFile ?? '';
    if (capturedStyleVersion === localStyleVersion && isValidUiStyle(payload.uiStyle)) {
      state.uiStyle = payload.uiStyle;
    }
    // Close detail modal if selected card was deleted
    if (state.selectedCardId && !payload.board.cards.some((c) => c.id === state.selectedCardId)) {
      state.selectedCardId = null;
      state.editingCard = false;
    }
    state.error = null;
    state.loading = false;
    state.lastSyncedAt = new Date().toISOString();
  };

  const applyPollPayload = (payload: PollBoardPayload, capturedStyleVersion: number): boolean => {
    state.boards = payload.boards ?? state.boards;
    state.dataFile = payload.dataFile ?? state.dataFile;
    if (capturedStyleVersion === localStyleVersion && isValidUiStyle(payload.uiStyle)) {
      state.uiStyle = payload.uiStyle;
    }
    state.lastSyncedAt = new Date().toISOString();
    state.loading = false;
    state.error = null;

    if (payload.unchanged) {
      return false;
    }
    if (payload.board) {
      if (
        state.board &&
        payload.board.id === state.board.id &&
        payload.board.version < state.board.version
      ) {
        return false;
      }
      state.board = payload.board;
      if (state.selectedCardId && !payload.board.cards.some((c) => c.id === state.selectedCardId)) {
        state.selectedCardId = null;
        state.editingCard = false;
      }
      return true;
    }
    return false;
  };

  const flushPendingPoll = () => {
    if (!pendingPollPayload) return;
    const queued = pendingPollPayload;
    pendingPollPayload = null;
    applyPollPayload(queued, localStyleVersion);
  };

  const pollBoard = async (opts?: { forceFull?: boolean; boardId?: string }) => {
    if (inFlight) return;
    inFlight = true;
    const styleVersionAtStart = localStyleVersion;
    const isManual = Boolean(opts?.forceFull);
    if (isManual) {
      state.refreshing = true;
      redraw();
    }

    try {
      const targetBoardId = opts?.boardId ?? state.board?.id ?? requestedBoardId;
      const knownVersion = opts?.forceFull ? undefined : state.board?.version;

      let pollRes: PollBoardPayload | null = null;
      if (mock && mockStore) {
        pollRes = mockStore.poll(targetBoardId, knownVersion);
      } else if (app) {
        const args: Record<string, unknown> = {};
        if (targetBoardId) args.boardId = targetBoardId;
        if (knownVersion !== undefined) args.knownVersion = knownVersion;
        const res = await app.callServerTool({
          name: 'get_board_state',
          arguments: args,
        });
        pollRes = parseStructuredContent<PollBoardPayload>(res);
      }

      if (pollRes) {
        if (!pollRes.unchanged && isUserEditingInput()) {
          // Defer redraw so active typing/form focus is never lost
          pendingPollPayload = pollRes;
        } else {
          const changed = applyPollPayload(pollRes, styleVersionAtStart);
          if (changed || isManual) {
            redraw();
          }
        }
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (!state.board) {
        state.error = msg;
        redraw();
      }
    } finally {
      inFlight = false;
      if (state.refreshing) {
        state.refreshing = false;
        if (!isUserEditingInput()) {
          redraw();
        }
      }
    }
  };

  const mutateBoard = async (op: BoardUiOp, boardIdOverride?: string): Promise<BoardPayload | null> => {
    const styleVersionAtStart = localStyleVersion;
    const targetBoardId = boardIdOverride ?? state.board?.id;
    try {
      let payload: BoardPayload | null = null;
      if (mock && mockStore) {
        payload = mockStore.mutate(targetBoardId, op);
      } else if (app) {
        const args: Record<string, unknown> = { op };
        if (targetBoardId) args.boardId = targetBoardId;
        const res = await app.callServerTool({
          name: 'mutate_board_ui',
          arguments: args,
        });
        payload = parseStructuredContent<BoardPayload>(res);
      }
      if (payload) {
        pendingPollPayload = null;
        applyBoardPayload(payload, styleVersionAtStart);
        redraw();
        return payload;
      }
      return null;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      showToast(`Action failed: ${msg}`);
      return null;
    }
  };

  const sendChatMessage = async (text: string): Promise<boolean> => {
    if (!state.canSendMessage) return false;
    if (mock) {
      showToast(`Mock chat message: ${text.slice(0, 72)}`);
      return true;
    }
    if (!app) return false;
    try {
      await app.sendMessage({
        role: 'user',
        content: [{ type: 'text', text }],
      });
      return true;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      showToast(`Failed to send message: ${msg}`);
      return false;
    }
  };

  const startPolling = () => {
    if (pollTimer !== null) {
      window.clearInterval(pollTimer);
      pollTimer = null;
    }
    if (!state.autoRefresh) return;
    pollTimer = window.setInterval(() => {
      if (document.visibilityState === 'hidden') return;
      if (inFlight) return;
      void pollBoard({ forceFull: false });
    }, POLL_INTERVAL_MS);
  };

  const callbacks: AppCallbacks = {
    onSelectBoard: (boardId) => {
      state.filterColumn = null;
      state.selectedCardId = null;
      state.editingCard = false;
      state.showBoardPopover = false;
      state.confirmActionKey = null;
      void mutateBoard({ type: 'set_active_board', boardId }, boardId);
    },

    onCreateBoard: (title) => {
      state.showBoardPopover = false;
      state.confirmActionKey = null;
      void mutateBoard({ type: 'create_board', title }).then((p) => {
        if (p) showToast(`Board created: ${p.board.title}`);
      });
    },

    onRenameBoard: (boardId, title) => {
      state.showBoardPopover = false;
      state.confirmActionKey = null;
      void mutateBoard({ type: 'rename_board', boardId, title }, boardId).then((p) => {
        if (p) showToast(`Board renamed: ${p.board.title}`);
      });
    },

    onDeleteBoard: (boardId) => {
      state.showBoardPopover = false;
      state.confirmActionKey = null;
      void mutateBoard({ type: 'delete_board', boardId }, boardId).then((p) => {
        if (p) showToast('Board deleted.');
      });
    },

    onToggleBoardPopover: () => {
      state.showBoardPopover = !state.showBoardPopover;
      state.confirmActionKey = null;
      if (!state.showBoardPopover) flushPendingPoll();
      redraw();
    },

    onOpenCreateCard: () => {
      state.showCreateCardModal = true;
      state.showBoardPopover = false;
      state.selectedCardId = null;
      state.editingCard = false;
      state.confirmActionKey = null;
      redraw();
    },

    onCloseModals: () => {
      state.showCreateCardModal = false;
      state.selectedCardId = null;
      state.editingCard = false;
      state.confirmActionKey = null;
      flushPendingPoll();
      redraw();
    },

    onCreateCard: (input: CardUpsertInput, notifyChat: boolean) => {
      state.showCreateCardModal = false;
      void mutateBoard({ type: 'upsert_card', card: input }).then(async (payload) => {
        if (!payload) return;
        const created = payload.board.cards.find((c) => c.title === input.title) ?? payload.board.cards[payload.board.cards.length - 1];
        if (notifyChat && created && state.canSendMessage) {
          await sendChatMessage(formatNewCardMessage(created));
        }
        showToast('Card added.');
      });
    },

    onUpdateCard: (input: CardUpsertInput) => {
      state.editingCard = false;
      void mutateBoard({ type: 'upsert_card', card: input }).then((payload) => {
        if (payload) showToast('Card updated.');
      });
    },

    onMoveCard: (cardId: string, column: ColumnId, order?: number) => {
      state.confirmActionKey = null;
      void mutateBoard({ type: 'move_card', id: cardId, column, order });
    },

    onDeleteCard: (cardId: string) => {
      state.selectedCardId = null;
      state.editingCard = false;
      state.confirmActionKey = null;
      void mutateBoard({ type: 'delete_card', id: cardId }).then((p) => {
        if (p) showToast('Card deleted.');
      });
    },

    onClearDone: () => {
      state.confirmActionKey = null;
      void mutateBoard({ type: 'clear_done' }).then((p) => {
        if (p) showToast('Completed cards cleared.');
      });
    },

    onApproveCard: (card: KanbanCard) => {
      state.replyCardId = null;
      void (async () => {
        const sent = await sendChatMessage(formatApprovalMessage(card));
        if (!sent) return;
        await mutateBoard({ type: 'move_card', id: card.id, column: 'in_progress' });
        if (!mock) {
          showToast('Approval sent and card moved to In Progress.');
        }
      })();
    },

    onSubmitReply: (card: KanbanCard, text: string) => {
      state.replyCardId = null;
      flushPendingPoll();
      redraw();
      void sendChatMessage(formatReplyMessage(card, text)).then((sent) => {
        if (sent && !mock) {
          showToast('Reply sent to chat.');
        }
      });
    },

    onToggleReplyBox: (cardId: string | null) => {
      state.replyCardId = cardId;
      if (cardId === null) flushPendingPoll();
      redraw();
    },

    onOpenCardDetail: (cardId: string) => {
      state.selectedCardId = cardId;
      state.editingCard = false;
      state.confirmActionKey = null;
      redraw();
    },

    onToggleEditCard: (editing: boolean) => {
      state.editingCard = editing;
      state.confirmActionKey = null;
      if (!editing) flushPendingPoll();
      redraw();
    },

    onAttachContext: (card: KanbanCard) => {
      if (!state.canUpdateContext || !state.board) return;
      const text = formatCardContextText(card, state.board.title);
      if (mock) {
        showToast(`Mock: attached "${card.title}" to context.`);
        return;
      }
      if (!app) return;
      void app
        .updateModelContext({
          content: [
            {
              type: 'text',
              text,
              _meta: {
                'com.google.antigravity/ui': {
                  label: `Card: ${card.title}`,
                },
              },
            },
          ],
        })
        .then(() => {
          showToast('Card attached to next message context.');
        })
        .catch((err) => {
          const msg = err instanceof Error ? err.message : String(err);
          showToast(`Failed to attach context: ${msg}`);
        });
    },

    onAskInChat: (card: KanbanCard) => {
      void sendChatMessage(formatAskMessage(card)).then((sent) => {
        if (sent && !mock) {
          showToast('Question sent to chat.');
        }
      });
    },

    onOpenFileLink: (uri: string) => {
      const displayPath = extractDisplayPath(uri);
      if (!isSafeFileUri(uri)) {
        void copyToClipboard(displayPath).then(() => showToast(`Path copied: ${displayPath}`));
        return;
      }
      if (mock || !app) {
        void copyToClipboard(displayPath).then(() => showToast(`File path copied: ${displayPath}`));
        return;
      }
      void app
        .request(
          {
            method: 'com.google.antigravity/toggle-aux-pane',
            params: { tabType: 'fileView', uri },
          } as unknown as Parameters<App['request']>[0],
          ToggleAuxPaneResultSchema,
        )
        .then(async (res) => {
          if (res?.isError) {
            await copyToClipboard(displayPath);
            showToast(`Could not open in side pane; path copied: ${displayPath}`);
          }
        })
        .catch(async () => {
          await copyToClipboard(displayPath);
          showToast(`Path copied: ${displayPath}`);
        });
    },

    onOpenUrlLink: (uri: string) => {
      if (!isSafeHttpUrl(uri)) {
        void copyToClipboard(uri).then(() => showToast('Link copied.'));
        return;
      }
      if (mock || !app || !state.canOpenLinks) {
        void copyToClipboard(uri).then(() => showToast(`Link copied: ${uri}`));
        return;
      }
      void app.openLink({ url: uri }).catch(async () => {
        await copyToClipboard(uri);
        showToast(`Link copied: ${uri}`);
      });
    },

    onCopyConversationId: (conversationId: string) => {
      const text = `conversation://${conversationId}`;
      void copyToClipboard(text).then((ok) => {
        showToast(ok ? `Copied: ${text}` : text);
      });
    },

    onToggleFilterColumn: (column: ColumnId) => {
      state.filterColumn = state.filterColumn === column ? null : column;
      redraw();
    },

    onToggleLaneCollapse: (column: ColumnId) => {
      if (column === 'done') {
        const currentAuto =
          !state.userToggledDone &&
          (state.board?.cards.filter((c) => c.column === 'done').length ?? 0) > 4 &&
          state.narrowLayout === 'list';
        const current = state.collapsedLanes.done ?? currentAuto;
        state.userToggledDone = true;
        state.collapsedLanes.done = !current;
      } else {
        state.collapsedLanes[column] = !state.collapsedLanes[column];
      }
      redraw();
    },

    onToggleAutoRefresh: () => {
      state.autoRefresh = !state.autoRefresh;
      startPolling();
      redraw();
    },

    onManualRefresh: () => {
      void pollBoard({ forceFull: true });
    },

    onSetNarrowLayout: (mode) => {
      if (state.narrowLayout === mode) return;
      state.narrowLayout = mode;
      redraw();
    },

    onSetUiStyle: (style) => {
      if (state.uiStyle === style) return;
      localStyleVersion += 1;
      state.uiStyle = style;
      applyUiStyle(style);
      redraw();
      void mutateBoard({ type: 'set_ui_style', uiStyle: style });
    },

    onSetConfirmKey: (key) => {
      state.confirmActionKey = key;
      redraw();
    },
  };

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && state.autoRefresh && !inFlight) {
      void pollBoard({ forceFull: false });
    }
  });

  window.addEventListener('resize', () => {
    const nowWide = window.innerWidth >= 760;
    if (nowWide !== lastWasWide) {
      lastWasWide = nowWide;
      if (!isUserEditingInput()) {
        redraw();
      }
    }
  });

  if (mock && mockStore) {
    applyBoardPayload(mockStore.getInitialPayload(), localStyleVersion);
    redraw();
    startPolling();
    return;
  }

  // Real MCP App SDK lifecycle
  app = new App({ name: 'Kanban Board for Antigravity', version: '0.1.0' }, {});

  // Register ALL handlers BEFORE app.connect() so no host notification is missed
  app.ontoolinput = (params) => {
    const args = (params?.arguments ?? {}) as { boardId?: string };
    if (typeof args.boardId === 'string' && args.boardId.trim().length > 0) {
      requestedBoardId = args.boardId.trim();
    }
    if (!state.board) {
      state.loading = true;
      redraw();
    }
  };

  app.ontoolresult = (result) => {
    initialResultReceived = true;
    const styleVersionAtReceive = localStyleVersion;
    const payload = parseStructuredContent<BoardPayload>(result);
    if (payload && payload.board) {
      applyBoardPayload(payload, styleVersionAtReceive);
      redraw();
    }
  };

  app.ontoolcancelled = () => {
    state.loading = false;
    state.refreshing = false;
    if (!state.board) {
      state.error = 'Kanban Board tool call was cancelled.';
    }
    redraw();
  };

  app.onhostcontextchanged = (ctx) => {
    applyHostContext(ctx);
  };

  redraw();

  try {
    await app.connect();
    applyHostContext(app.getHostContext());
    const caps = app.getHostCapabilities();
    state.canSendMessage = Boolean(caps?.message);
    state.canUpdateContext = Boolean(caps?.updateModelContext);
    state.canOpenLinks = Boolean(caps?.openLinks);
    redraw();
    startPolling();

    // If initial ontoolresult doesn't arrive within 600ms (e.g. reopened pane), proactively fetch
    window.setTimeout(() => {
      if (!initialResultReceived && !state.board && !inFlight) {
        void pollBoard({ forceFull: true });
      }
    }, INITIAL_FALLBACK_MS);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    state.loading = false;
    state.error = `Could not connect to Antigravity host (${msg}). Use ?mock=1 for offline preview.`;
    redraw();
  }
}

void bootstrap();
