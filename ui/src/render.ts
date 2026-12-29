import type {
  BoardSummary,
  CardLink,
  CardUpsertInput,
  ColumnId,
  KanbanBoard,
  KanbanCard,
  NarrowLayoutMode,
  Priority,
  UiStyle,
} from './types.ts';
import {
  COLUMNS,
  COLUMN_LABEL_MAP,
  PRIORITY_LABEL_MAP,
  computeDropOrder,
  escapeAttr,
  escapeHtml,
  formatRelativeTime,
  getCardsForColumn,
  getColumnCounts,
  getNarrowLaneOrder,
  parseTagsInput,
} from './helpers.ts';

export interface AppState {
  loading: boolean;
  refreshing: boolean;
  error: string | null;
  board: KanbanBoard | null;
  boards: BoardSummary[];
  uiStyle: UiStyle;
  dataFile: string;
  autoRefresh: boolean;
  narrowLayout: NarrowLayoutMode;
  filterColumn: ColumnId | null;
  collapsedLanes: Partial<Record<ColumnId, boolean>>;
  /** Tracks whether user explicitly toggled done collapse so auto-collapse doesn't fight them */
  userToggledDone: boolean;

  /** Capabilities */
  canSendMessage: boolean;
  canUpdateContext: boolean;
  canOpenLinks: boolean;
  mockMode: boolean;

  /** Interactive overlays & inline states */
  selectedCardId: string | null;
  editingCard: boolean;
  showCreateCardModal: boolean;
  showBoardPopover: boolean;
  replyCardId: string | null;
  confirmActionKey: string | null;
  toastMessage: string | null;
  lastSyncedAt: string | null;
}

export interface AppCallbacks {
  onSelectBoard: (boardId: string) => void;
  onCreateBoard: (title: string) => void;
  onRenameBoard: (boardId: string, title: string) => void;
  onDeleteBoard: (boardId: string) => void;
  onToggleBoardPopover: () => void;
  onOpenCreateCard: () => void;
  onCloseModals: () => void;
  onCreateCard: (input: CardUpsertInput, notifyChat: boolean) => void;
  onUpdateCard: (input: CardUpsertInput) => void;
  onMoveCard: (cardId: string, column: ColumnId, order?: number) => void;
  onDeleteCard: (cardId: string) => void;
  onClearDone: () => void;
  onApproveCard: (card: KanbanCard) => void;
  onSubmitReply: (card: KanbanCard, text: string) => void;
  onToggleReplyBox: (cardId: string | null) => void;
  onOpenCardDetail: (cardId: string) => void;
  onToggleEditCard: (editing: boolean) => void;
  onAttachContext: (card: KanbanCard) => void;
  onAskInChat: (card: KanbanCard) => void;
  onOpenFileLink: (uri: string) => void;
  onOpenUrlLink: (uri: string) => void;
  onCopyConversationId: (conversationId: string) => void;
  onToggleFilterColumn: (column: ColumnId) => void;
  onToggleLaneCollapse: (column: ColumnId) => void;
  onToggleAutoRefresh: () => void;
  onManualRefresh: () => void;
  onSetNarrowLayout: (mode: NarrowLayoutMode) => void;
  onSetUiStyle: (style: UiStyle) => void;
  onSetConfirmKey: (key: string | null) => void;
}

interface BoundContext {
  getState: () => AppState;
  getCallbacks: () => AppCallbacks;
  draggedCardId: string | null;
}

const boundRoots = new WeakMap<HTMLElement, BoundContext>();

function renderLinkChip(link: CardLink): string {
  const icon = link.kind === 'file' ? '📄' : link.kind === 'url' ? '↗' : '💬';
  const action = link.kind === 'file' ? 'open-file' : link.kind === 'url' ? 'open-url' : 'copy-conv';
  return `<button type="button" class="kb-link-chip" data-action="${action}" data-uri="${escapeAttr(link.uri)}" title="${escapeAttr(link.uri)}">${icon} ${escapeHtml(link.label)}</button>`;
}

function renderConversationChip(card: KanbanCard): string {
  if (!card.conversationId) return '';
  const live = card.liveSubagent;
  const found = Boolean(live?.found);
  const shortId = card.conversationId.slice(0, 8);
  const meta = found && live
    ? `${live.stepCount} ${live.stepCount === 1 ? 'step' : 'steps'} · ${formatRelativeTime(live.lastUpdatedAt)}`
    : shortId;
  return `<button type="button" class="kb-link-chip" data-action="copy-conv" data-conv-id="${escapeAttr(card.conversationId)}" title="Copy: conversation://${escapeAttr(card.conversationId)}"><span class="kb-subagent-dot" data-found="${found ? 'true' : 'false'}"></span>${escapeHtml(meta)}</button>`;
}

function renderCard(card: KanbanCard, state: AppState): string {
  const agentParts = [card.agent, card.model].filter((v): v is string => Boolean(v && v.trim()));
  const agentBadge = agentParts.length > 0
    ? `<div class="kb-agent-badge">${escapeHtml(agentParts.join(' · '))}</div>`
    : '';

  const summaryHtml = card.summary.trim()
    ? `<p class="kb-card-summary">${escapeHtml(card.summary)}</p>`
    : '';

  const isApproval = card.column === 'waiting_approval';
  const showReplyBox = state.replyCardId === card.id;
  let approvalHtml = '';
  if (isApproval && (card.decisionPrompt?.trim() || state.canSendMessage)) {
    const promptHtml = card.decisionPrompt?.trim()
      ? `<p class="kb-approval-prompt">${escapeHtml(card.decisionPrompt)}</p>`
      : '';
    const actionsHtml = state.canSendMessage
      ? `<div class="kb-approval-actions">
          <button type="button" class="kb-btn kb-btn-approve" data-action="approve-card" data-card-id="${escapeAttr(card.id)}">✓ Approve</button>
          <button type="button" class="kb-btn kb-btn-warn" data-action="toggle-reply" data-card-id="${escapeAttr(card.id)}">✎ Reply</button>
        </div>`
      : '';
    const replyBoxHtml = showReplyBox && state.canSendMessage
      ? `<form class="kb-inline-reply" data-form="inline-reply" data-card-id="${escapeAttr(card.id)}">
          <input type="text" class="kb-input" name="replyText" placeholder="Write a decision or guidance..." autocomplete="off" required />
          <div class="kb-inline-reply-row">
            <button type="button" class="kb-btn kb-btn-sm" data-action="cancel-reply">Cancel</button>
            <button type="submit" class="kb-btn kb-btn-primary kb-btn-sm">Send</button>
          </div>
        </form>`
      : '';

    approvalHtml = `<div class="kb-approval-box" data-stop-card-open="true">${promptHtml}${actionsHtml}${replyBoxHtml}</div>`;
  }

  const visibleTags = card.tags.slice(0, 3);
  const tagChips = visibleTags.map((t) => `<span class="kb-tag">#${escapeHtml(t)}</span>`).join('');
  const linkChips = card.links.slice(0, 3).map(renderLinkChip).join('');
  const convChip = renderConversationChip(card);
  const hasFooterChips = Boolean(tagChips || linkChips || convChip);

  return `
    <article
      class="kb-card"
      draggable="true"
      data-card-id="${escapeAttr(card.id)}"
      data-col="${escapeAttr(card.column)}"
      data-action="open-card"
    >
      <div class="kb-card-top">
        <div class="kb-card-title-row">
          ${card.priority === 'high' ? '<span class="kb-prio-dot" title="High priority"></span>' : ''}
          <h3 class="kb-card-title">${escapeHtml(card.title)}</h3>
        </div>
        <span class="kb-card-time" title="${escapeAttr(card.updatedAt)}">${escapeHtml(formatRelativeTime(card.updatedAt))}</span>
      </div>
      ${agentBadge}
      ${summaryHtml}
      ${approvalHtml}
      ${hasFooterChips ? `<div class="kb-chip-row" data-stop-card-open="true">${convChip}${linkChips}${tagChips}</div>` : ''}
    </article>
  `;
}

function renderLane(columnId: ColumnId, cards: KanbanCard[], state: AppState): string {
  const label = COLUMN_LABEL_MAP[columnId];
  const autoCollapseDone =
    columnId === 'done' && !state.userToggledDone && cards.length > 4 && state.narrowLayout === 'list';
  const collapsed = state.collapsedLanes[columnId] ?? autoCollapseDone;
  const clearKey = 'clear-done';
  const confirmingClear = state.confirmActionKey === clearKey;

  const clearDoneBtn =
    columnId === 'done' && cards.length > 0
      ? `<button type="button" class="kb-btn kb-btn-sm ${confirmingClear ? 'kb-btn-danger' : ''}" data-action="clear-done">${confirmingClear ? 'Confirm?' : 'Clear Done'}</button>`
      : '';

  const bodyHtml =
    cards.length > 0
      ? cards.map((c) => renderCard(c, state)).join('')
      : `<div class="kb-empty-drop">No cards · drag here</div>`;

  return `
    <section class="kb-lane" data-col="${escapeAttr(columnId)}" data-collapsed="${collapsed ? 'true' : 'false'}">
      <header class="kb-lane-header">
        <button type="button" class="kb-lane-title-btn" data-action="toggle-lane" data-col="${escapeAttr(columnId)}">
          <span class="kb-lane-chevron">${collapsed ? '▸' : '▾'}</span>
          <span class="kb-lane-name">${escapeHtml(label)}</span>
          <span class="kb-lane-count">${cards.length}</span>
        </button>
        ${clearDoneBtn}
      </header>
      <div class="kb-lane-body" data-drop-col="${escapeAttr(columnId)}">
        ${bodyHtml}
      </div>
    </section>
  `;
}

function renderBoardPopover(state: AppState): string {
  if (!state.showBoardPopover || !state.board) return '';
  const canDelete = state.boards.length > 1;
  const deleteKey = `delete-board:${state.board.id}`;
  const confirmingDelete = state.confirmActionKey === deleteKey;

  return `
    <div class="kb-popover" role="region" aria-label="Board management">
      <form class="kb-popover-row" data-form="create-board">
        <input type="text" class="kb-input" style="flex: 1 1 140px;" name="newBoardTitle" placeholder="New board name..." autocomplete="off" required />
        <button type="submit" class="kb-btn kb-btn-primary kb-btn-sm">Create</button>
      </form>
      <form class="kb-popover-row" data-form="rename-board">
        <input type="text" class="kb-input" style="flex: 1 1 140px;" name="renameBoardTitle" value="${escapeAttr(state.board.title)}" placeholder="Rename current board..." autocomplete="off" required />
        <button type="submit" class="kb-btn kb-btn-sm">Rename</button>
        ${
          canDelete
            ? `<button type="button" class="kb-btn kb-btn-sm ${confirmingDelete ? 'kb-btn-danger' : ''}" data-action="delete-board" data-board-id="${escapeAttr(state.board.id)}">${confirmingDelete ? 'Confirm?' : 'Delete Board'}</button>`
            : ''
        }
        <button type="button" class="kb-btn kb-btn-sm" data-action="toggle-board-popover">Close</button>
      </form>
    </div>
  `;
}

function renderCreateCardModal(state: AppState): string {
  if (!state.showCreateCardModal) return '';
  return `
    <div class="kb-backdrop" data-action="close-modals">
      <div class="kb-modal" role="dialog" aria-modal="true" aria-label="New Card" data-stop-backdrop="true">
        <header class="kb-modal-header">
          <h2 class="kb-modal-title">Add Card</h2>
          <button type="button" class="kb-btn kb-btn-sm" data-action="close-modals">✕</button>
        </header>
        <form data-form="create-card">
          <div class="kb-modal-body">
            <label class="kb-field">
              <span class="kb-field-label">Title</span>
              <input type="text" class="kb-input" name="title" placeholder="e.g. Run store unit tests" required autocomplete="off" />
            </label>
            <div class="kb-form-grid">
              <label class="kb-field">
                <span class="kb-field-label">Column</span>
                <select class="kb-select" name="column">
                  ${COLUMNS.map((c) => `<option value="${c.id}" ${c.id === 'backlog' ? 'selected' : ''}>${escapeHtml(c.label)}</option>`).join('')}
                </select>
              </label>
              <label class="kb-field">
                <span class="kb-field-label">Priority</span>
                <select class="kb-select" name="priority">
                  <option value="low">Low</option>
                  <option value="normal" selected>Normal</option>
                  <option value="high">High</option>
                </select>
              </label>
            </div>
            <label class="kb-field">
              <span class="kb-field-label">Summary</span>
              <textarea class="kb-textarea" name="summary" placeholder="Short description or expected output..."></textarea>
            </label>
            ${
              state.canSendMessage
                ? `<label class="kb-checkbox-row">
                    <input type="checkbox" name="notifyChat" />
                    <span>Also notify in chat</span>
                  </label>`
                : ''
            }
          </div>
          <footer class="kb-modal-footer">
            <button type="button" class="kb-btn kb-btn-sm" data-action="close-modals">Cancel</button>
            <button type="submit" class="kb-btn kb-btn-primary kb-btn-sm">Add Card</button>
          </footer>
        </form>
      </div>
    </div>
  `;
}

function renderCardDetailModal(state: AppState): string {
  if (!state.selectedCardId || !state.board) return '';
  const card = state.board.cards.find((c) => c.id === state.selectedCardId);
  if (!card) return '';

  const deleteKey = `delete-card:${card.id}`;
  const confirmingDelete = state.confirmActionKey === deleteKey;

  if (state.editingCard) {
    return `
      <div class="kb-backdrop" data-action="close-modals">
        <div class="kb-modal" role="dialog" aria-modal="true" aria-label="Edit Card" data-stop-backdrop="true">
          <header class="kb-modal-header">
            <h2 class="kb-modal-title">Edit Card</h2>
            <button type="button" class="kb-btn kb-btn-sm" data-action="close-modals">✕</button>
          </header>
          <form data-form="edit-card" data-card-id="${escapeAttr(card.id)}">
            <div class="kb-modal-body">
              <label class="kb-field">
                <span class="kb-field-label">Title</span>
                <input type="text" class="kb-input" name="title" value="${escapeAttr(card.title)}" required />
              </label>
              <div class="kb-form-grid">
                <label class="kb-field">
                  <span class="kb-field-label">Column</span>
                  <select class="kb-select" name="column">
                    ${COLUMNS.map((c) => `<option value="${c.id}" ${c.id === card.column ? 'selected' : ''}>${escapeHtml(c.label)}</option>`).join('')}
                  </select>
                </label>
                <label class="kb-field">
                  <span class="kb-field-label">Priority</span>
                  <select class="kb-select" name="priority">
                    <option value="low" ${card.priority === 'low' ? 'selected' : ''}>Low</option>
                    <option value="normal" ${card.priority === 'normal' ? 'selected' : ''}>Normal</option>
                    <option value="high" ${card.priority === 'high' ? 'selected' : ''}>High</option>
                  </select>
                </label>
              </div>
              <div class="kb-form-grid">
                <label class="kb-field">
                  <span class="kb-field-label">Agent</span>
                  <input type="text" class="kb-input" name="agent" value="${escapeAttr(card.agent ?? '')}" placeholder="e.g. UI Builder" />
                </label>
                <label class="kb-field">
                  <span class="kb-field-label">Model</span>
                  <input type="text" class="kb-input" name="model" value="${escapeAttr(card.model ?? '')}" placeholder="e.g. Gemini Pro" />
                </label>
              </div>
              <label class="kb-field">
                <span class="kb-field-label">Summary</span>
                <textarea class="kb-textarea" name="summary">${escapeHtml(card.summary)}</textarea>
              </label>
              <label class="kb-field">
                <span class="kb-field-label">Details</span>
                <textarea class="kb-textarea" name="details">${escapeHtml(card.details ?? '')}</textarea>
              </label>
              <label class="kb-field">
                <span class="kb-field-label">Decision Prompt</span>
                <textarea class="kb-textarea" name="decisionPrompt" style="min-height: 46px;">${escapeHtml(card.decisionPrompt ?? '')}</textarea>
              </label>
              <label class="kb-field">
                <span class="kb-field-label">Tags (comma-separated)</span>
                <input type="text" class="kb-input" name="tags" value="${escapeAttr(card.tags.join(', '))}" placeholder="ui, mcp, approval" />
              </label>
            </div>
            <footer class="kb-modal-footer">
              <button type="button" class="kb-btn kb-btn-sm" data-action="cancel-edit-card">Cancel</button>
              <button type="submit" class="kb-btn kb-btn-primary kb-btn-sm">Save</button>
            </footer>
          </form>
        </div>
      </div>
    `;
  }

  const agentParts = [card.agent, card.model].filter((v): v is string => Boolean(v && v.trim()));
  const live = card.liveSubagent;

  return `
    <div class="kb-backdrop" data-action="close-modals">
      <div class="kb-modal" role="dialog" aria-modal="true" aria-label="${escapeAttr(card.title)}" data-stop-backdrop="true">
        <header class="kb-modal-header">
          <div style="min-width: 0;">
            <h2 class="kb-modal-title">${escapeHtml(card.title)}</h2>
            <div class="kb-chip-row" style="margin-top: 5px;">
              <span class="kb-tag">${escapeHtml(PRIORITY_LABEL_MAP[card.priority])}</span>
              ${agentParts.length > 0 ? `<span class="kb-agent-badge">${escapeHtml(agentParts.join(' · '))}</span>` : ''}
              <span class="kb-tag">id:${escapeHtml(card.id)}</span>
            </div>
          </div>
          <button type="button" class="kb-btn kb-btn-sm" data-action="close-modals">✕</button>
        </header>

        <div class="kb-modal-body">
          <div class="kb-detail-section">
            <span class="kb-detail-heading">Move to Column</span>
            <div class="kb-col-switcher">
              ${COLUMNS.map(
                (col) => `<button type="button" class="kb-col-switch-btn" data-action="move-card-col" data-card-id="${escapeAttr(card.id)}" data-col="${col.id}" aria-pressed="${card.column === col.id ? 'true' : 'false'}">${escapeHtml(col.shortLabel)}</button>`,
              ).join('')}
            </div>
          </div>

          ${
            card.decisionPrompt?.trim()
              ? `<div class="kb-approval-box">
                  <span class="kb-detail-heading">Decision Prompt</span>
                  <p class="kb-approval-prompt">${escapeHtml(card.decisionPrompt)}</p>
                  ${
                    state.canSendMessage && card.column === 'waiting_approval'
                      ? `<div class="kb-approval-actions">
                          <button type="button" class="kb-btn kb-btn-approve" data-action="approve-card" data-card-id="${escapeAttr(card.id)}">✓ Approve</button>
                        </div>`
                      : ''
                  }
                </div>`
              : ''
          }

          ${
            card.summary.trim()
              ? `<div class="kb-detail-section">
                  <span class="kb-detail-heading">Summary</span>
                  <p class="kb-detail-text">${escapeHtml(card.summary)}</p>
                </div>`
              : ''
          }

          ${
            card.details?.trim()
              ? `<div class="kb-detail-section">
                  <span class="kb-detail-heading">Details</span>
                  <p class="kb-detail-text">${escapeHtml(card.details)}</p>
                </div>`
              : ''
          }

          ${
            card.conversationId
              ? `<div class="kb-subagent-card">
                  <div class="kb-subagent-meta">
                    <span><span class="kb-subagent-dot" data-found="${live?.found ? 'true' : 'false'}" style="display:inline-block;margin-right:5px;"></span>Subagent · ${live?.found ? `${live.stepCount} ${live.stepCount === 1 ? 'step' : 'steps'} · ${escapeHtml(formatRelativeTime(live.lastUpdatedAt))}` : 'Not found'}</span>
                    <button type="button" class="kb-btn kb-btn-sm" data-action="copy-conv" data-conv-id="${escapeAttr(card.conversationId)}">Copy ID</button>
                  </div>
                  ${live?.lastSnippet ? `<p class="kb-subagent-snippet">${escapeHtml(live.lastSnippet)}</p>` : ''}
                </div>`
              : ''
          }

          ${
            card.links.length > 0
              ? `<div class="kb-detail-section">
                  <span class="kb-detail-heading">Links</span>
                  <div class="kb-chip-row">${card.links.map(renderLinkChip).join('')}</div>
                </div>`
              : ''
          }

          ${
            card.tags.length > 0
              ? `<div class="kb-detail-section">
                  <span class="kb-detail-heading">Tags</span>
                  <div class="kb-chip-row">${card.tags.map((t) => `<span class="kb-tag">#${escapeHtml(t)}</span>`).join('')}</div>
                </div>`
              : ''
          }

          <div class="kb-detail-section" style="font-family: var(--kb-font-mono); font-size: 10.5px; color: var(--kb-text-muted);">
            Created: ${escapeHtml(formatRelativeTime(card.createdAt))} · Updated: ${escapeHtml(formatRelativeTime(card.updatedAt))}${card.completedAt ? ` · Done: ${escapeHtml(formatRelativeTime(card.completedAt))}` : ''}
          </div>
        </div>

        <footer class="kb-modal-footer">
          <div style="display: flex; flex-wrap: wrap; gap: 5px;">
            <button type="button" class="kb-btn kb-btn-sm" data-action="start-edit-card">Edit</button>
            ${
              state.canUpdateContext
                ? `<button type="button" class="kb-btn kb-btn-sm" data-action="attach-context" data-card-id="${escapeAttr(card.id)}">Attach Context</button>`
                : ''
            }
            ${
              state.canSendMessage
                ? `<button type="button" class="kb-btn kb-btn-sm" data-action="ask-chat" data-card-id="${escapeAttr(card.id)}">Ask in Chat</button>`
                : ''
            }
          </div>
          <button type="button" class="kb-btn kb-btn-sm ${confirmingDelete ? 'kb-btn-danger' : ''}" data-action="delete-card" data-card-id="${escapeAttr(card.id)}">${confirmingDelete ? 'Confirm?' : 'Delete'}</button>
        </footer>
      </div>
    </div>
  `;
}

function attachDelegatedListeners(root: HTMLElement, ctx: BoundContext): void {
  root.addEventListener('click', (ev) => {
    const target = ev.target as HTMLElement | null;
    if (!target) return;

    const actionEl = target.closest<HTMLElement>('[data-action]');
    if (!actionEl) return;

    const action = actionEl.dataset.action;
    const state = ctx.getState();
    const cb = ctx.getCallbacks();

    if (action === 'close-modals') {
      if (target.closest('[data-stop-backdrop="true"]') && actionEl.classList.contains('kb-backdrop')) {
        return;
      }
      cb.onCloseModals();
      return;
    }

    if (action === 'open-card') {
      if (target.closest('[data-stop-card-open="true"]')) return;
      const cardId = actionEl.dataset.cardId;
      if (cardId) cb.onOpenCardDetail(cardId);
      return;
    }

    if (action === 'toggle-board-popover') {
      cb.onToggleBoardPopover();
      return;
    }

    if (action === 'open-create-card') {
      cb.onOpenCreateCard();
      return;
    }

    if (action === 'toggle-live') {
      cb.onToggleAutoRefresh();
      return;
    }

    if (action === 'manual-refresh') {
      cb.onManualRefresh();
      return;
    }

    if (action === 'set-narrow-layout') {
      const mode = actionEl.dataset.mode as NarrowLayoutMode | undefined;
      if (mode === 'list' || mode === 'columns') cb.onSetNarrowLayout(mode);
      return;
    }

    if (action === 'filter-col') {
      const col = actionEl.dataset.col as ColumnId | undefined;
      if (col) cb.onToggleFilterColumn(col);
      return;
    }

    if (action === 'toggle-lane') {
      const col = actionEl.dataset.col as ColumnId | undefined;
      if (col) cb.onToggleLaneCollapse(col);
      return;
    }

    if (action === 'clear-done') {
      const key = 'clear-done';
      if (state.confirmActionKey === key) {
        cb.onSetConfirmKey(null);
        cb.onClearDone();
      } else {
        cb.onSetConfirmKey(key);
      }
      return;
    }

    if (action === 'delete-board') {
      const boardId = actionEl.dataset.boardId;
      if (!boardId) return;
      const key = `delete-board:${boardId}`;
      if (state.confirmActionKey === key) {
        cb.onSetConfirmKey(null);
        cb.onDeleteBoard(boardId);
      } else {
        cb.onSetConfirmKey(key);
      }
      return;
    }

    if (action === 'delete-card') {
      const cardId = actionEl.dataset.cardId;
      if (!cardId) return;
      const key = `delete-card:${cardId}`;
      if (state.confirmActionKey === key) {
        cb.onSetConfirmKey(null);
        cb.onDeleteCard(cardId);
      } else {
        cb.onSetConfirmKey(key);
      }
      return;
    }

    if (action === 'approve-card') {
      const cardId = actionEl.dataset.cardId;
      const card = state.board?.cards.find((c) => c.id === cardId);
      if (card) cb.onApproveCard(card);
      return;
    }

    if (action === 'toggle-reply') {
      const cardId = actionEl.dataset.cardId ?? null;
      cb.onToggleReplyBox(state.replyCardId === cardId ? null : cardId);
      return;
    }

    if (action === 'cancel-reply') {
      cb.onToggleReplyBox(null);
      return;
    }

    if (action === 'open-file') {
      const uri = actionEl.dataset.uri;
      if (uri) cb.onOpenFileLink(uri);
      return;
    }

    if (action === 'open-url') {
      const uri = actionEl.dataset.uri;
      if (uri) cb.onOpenUrlLink(uri);
      return;
    }

    if (action === 'copy-conv') {
      const convId = actionEl.dataset.convId || actionEl.dataset.uri?.replace(/^conversation:\/\//, '');
      if (convId) cb.onCopyConversationId(convId);
      return;
    }

    if (action === 'move-card-col') {
      const cardId = actionEl.dataset.cardId;
      const col = actionEl.dataset.col as ColumnId | undefined;
      if (cardId && col) cb.onMoveCard(cardId, col);
      return;
    }

    if (action === 'start-edit-card') {
      cb.onToggleEditCard(true);
      return;
    }

    if (action === 'cancel-edit-card') {
      cb.onToggleEditCard(false);
      return;
    }

    if (action === 'attach-context') {
      const cardId = actionEl.dataset.cardId;
      const card = state.board?.cards.find((c) => c.id === cardId);
      if (card) cb.onAttachContext(card);
      return;
    }

    if (action === 'ask-chat') {
      const cardId = actionEl.dataset.cardId;
      const card = state.board?.cards.find((c) => c.id === cardId);
      if (card) cb.onAskInChat(card);
      return;
    }

    if (action === 'set-style') {
      const style = actionEl.dataset.style as UiStyle | undefined;
      if (style === 'gruvbox' || style === 'minimal') cb.onSetUiStyle(style);
      return;
    }
  });

  root.addEventListener('change', (ev) => {
    const target = ev.target;
    if (target instanceof HTMLSelectElement && target.matches('[data-select="board"]')) {
      ctx.getCallbacks().onSelectBoard(target.value);
    }
  });

  root.addEventListener('submit', (ev) => {
    const form = ev.target as HTMLFormElement | null;
    if (!form) return;
    const formType = form.dataset.form;
    if (!formType) return;
    ev.preventDefault();

    const state = ctx.getState();
    const cb = ctx.getCallbacks();
    const fd = new FormData(form);

    if (formType === 'create-board') {
      const title = String(fd.get('newBoardTitle') ?? '').trim();
      if (title) cb.onCreateBoard(title);
      return;
    }

    if (formType === 'rename-board') {
      const title = String(fd.get('renameBoardTitle') ?? '').trim();
      if (title && state.board) cb.onRenameBoard(state.board.id, title);
      return;
    }

    if (formType === 'create-card') {
      const title = String(fd.get('title') ?? '').trim();
      if (!title) return;
      const column = (String(fd.get('column') ?? 'backlog') as ColumnId) || 'backlog';
      const priority = (String(fd.get('priority') ?? 'normal') as Priority) || 'normal';
      const summary = String(fd.get('summary') ?? '').trim();
      const notifyChat = fd.get('notifyChat') === 'on';
      cb.onCreateCard({ title, column, priority, summary }, notifyChat);
      return;
    }

    if (formType === 'edit-card') {
      const cardId = form.dataset.cardId;
      if (!cardId) return;
      const title = String(fd.get('title') ?? '').trim();
      if (!title) return;
      const column = (String(fd.get('column') ?? 'backlog') as ColumnId) || 'backlog';
      const priority = (String(fd.get('priority') ?? 'normal') as Priority) || 'normal';
      const summary = String(fd.get('summary') ?? '').trim();
      const details = String(fd.get('details') ?? '').trim();
      const decisionPrompt = String(fd.get('decisionPrompt') ?? '').trim();
      const agent = String(fd.get('agent') ?? '').trim();
      const model = String(fd.get('model') ?? '').trim();
      const tags = parseTagsInput(String(fd.get('tags') ?? ''));
      cb.onUpdateCard({
        id: cardId,
        title,
        column,
        priority,
        summary,
        details: details || undefined,
        decisionPrompt: decisionPrompt || undefined,
        agent: agent || undefined,
        model: model || undefined,
        tags,
      });
      return;
    }

    if (formType === 'inline-reply') {
      const cardId = form.dataset.cardId;
      const text = String(fd.get('replyText') ?? '').trim();
      const card = state.board?.cards.find((c) => c.id === cardId);
      if (card && text) cb.onSubmitReply(card, text);
      return;
    }
  });

  // HTML5 Drag & Drop across columns
  root.addEventListener('dragstart', (ev) => {
    const target = ev.target as HTMLElement | null;
    const cardEl = target?.closest<HTMLElement>('.kb-card[data-card-id]');
    if (!cardEl) return;
    const cardId = cardEl.dataset.cardId ?? null;
    if (!cardId) return;
    ctx.draggedCardId = cardId;
    cardEl.classList.add('kb-dragging');
    if (ev.dataTransfer) {
      ev.dataTransfer.effectAllowed = 'move';
      ev.dataTransfer.setData('text/plain', cardId);
    }
  });

  root.addEventListener('dragend', () => {
    ctx.draggedCardId = null;
    root.querySelectorAll('.kb-dragging, .kb-drop-active, .kb-drop-before').forEach((el) => {
      el.classList.remove('kb-dragging', 'kb-drop-active', 'kb-drop-before');
    });
  });

  root.addEventListener('dragover', (ev) => {
    const target = ev.target as HTMLElement | null;
    const laneBody = target?.closest<HTMLElement>('.kb-lane-body[data-drop-col]');
    if (!laneBody) return;
    ev.preventDefault();
    if (ev.dataTransfer) {
      ev.dataTransfer.dropEffect = 'move';
    }
    root.querySelectorAll('.kb-drop-active').forEach((el) => {
      if (el !== laneBody) el.classList.remove('kb-drop-active');
    });
    laneBody.classList.add('kb-drop-active');

    root.querySelectorAll('.kb-drop-before').forEach((el) => el.classList.remove('kb-drop-before'));
    const overCard = target?.closest<HTMLElement>('.kb-card[data-card-id]');
    if (overCard && overCard.dataset.cardId !== ctx.draggedCardId) {
      overCard.classList.add('kb-drop-before');
    }
  });

  root.addEventListener('dragleave', (ev) => {
    const target = ev.target as HTMLElement | null;
    const laneBody = target?.closest<HTMLElement>('.kb-lane-body[data-drop-col]');
    if (!laneBody) return;
    const related = ev.relatedTarget as Node | null;
    if (related && laneBody.contains(related)) return;
    laneBody.classList.remove('kb-drop-active');
  });

  root.addEventListener('drop', (ev) => {
    const target = ev.target as HTMLElement | null;
    const laneBody = target?.closest<HTMLElement>('.kb-lane-body[data-drop-col]');
    if (!laneBody) return;
    ev.preventDefault();

    const destCol = laneBody.dataset.dropCol as ColumnId | undefined;
    const draggedId = ctx.draggedCardId || ev.dataTransfer?.getData('text/plain') || '';
    const state = ctx.getState();

    root.querySelectorAll('.kb-dragging, .kb-drop-active, .kb-drop-before').forEach((el) => {
      el.classList.remove('kb-dragging', 'kb-drop-active', 'kb-drop-before');
    });
    ctx.draggedCardId = null;

    if (!destCol || !draggedId || !state.board) return;
    const overCard = target?.closest<HTMLElement>('.kb-card[data-card-id]');
    const beforeCardId = overCard?.dataset.cardId && overCard.dataset.cardId !== draggedId
      ? overCard.dataset.cardId
      : null;

    const destCards = getCardsForColumn(state.board.cards, destCol);
    const nextOrder = computeDropOrder(destCards, draggedId, beforeCardId);
    ctx.getCallbacks().onMoveCard(draggedId, destCol, nextOrder);
  });

  // Escape key closes modals / inline reply
  document.addEventListener('keydown', (ev) => {
    if (ev.key !== 'Escape') return;
    const state = ctx.getState();
    const cb = ctx.getCallbacks();
    if (state.showCreateCardModal || state.selectedCardId) {
      cb.onCloseModals();
    } else if (state.replyCardId) {
      cb.onToggleReplyBox(null);
    } else if (state.showBoardPopover) {
      cb.onToggleBoardPopover();
    }
  });
}

export function renderApp(root: HTMLElement, state: AppState, callbacks: AppCallbacks): void {
  let ctx = boundRoots.get(root);
  if (!ctx) {
    ctx = {
      getState: () => state,
      getCallbacks: () => callbacks,
      draggedCardId: null,
    };
    boundRoots.set(root, ctx);
    attachDelegatedListeners(root, ctx);
  } else {
    ctx.getState = () => state;
    ctx.getCallbacks = () => callbacks;
  }

  const board = state.board;
  const counts = board
    ? getColumnCounts(board.cards)
    : { backlog: 0, in_progress: 0, waiting_approval: 0, done: 0 };

  const isWide = typeof window !== 'undefined' && window.innerWidth >= 760;
  const orderedColumns: ColumnId[] =
    isWide || state.narrowLayout === 'columns'
      ? ['backlog', 'in_progress', 'waiting_approval', 'done']
      : getNarrowLaneOrder(counts);

  const visibleColumns = state.filterColumn
    ? orderedColumns.filter((c) => c === state.filterColumn)
    : orderedColumns;

  const boardOptions =
    state.boards.length > 0
      ? state.boards
          .map(
            (b) =>
              `<option value="${escapeAttr(b.id)}" ${board?.id === b.id ? 'selected' : ''}>${escapeHtml(b.title)} (${b.totalCards})</option>`,
          )
          .join('')
      : `<option value="${escapeAttr(board?.id ?? 'default')}">${escapeHtml(board?.title ?? 'Kanban Board')}</option>`;

  const boardHtml = state.loading && !board
    ? `<div class="kb-empty-drop" style="margin-top: 12px;">Loading board…</div>`
    : board
      ? `<main class="kb-board" data-narrow-mode="${escapeAttr(state.narrowLayout)}">
          ${visibleColumns
            .map((col) => renderLane(col, getCardsForColumn(board.cards, col, state.filterColumn), state))
            .join('')}
        </main>`
      : `<div class="kb-empty-drop" style="margin-top: 12px;">No board found.</div>`;

  root.innerHTML = `
    <div class="kb-shell">
      <header class="kb-topbar">
        <div class="kb-board-select-wrap">
          <select class="kb-select" data-select="board" aria-label="Select board">${boardOptions}</select>
          <button type="button" class="kb-btn" data-action="toggle-board-popover" aria-expanded="${state.showBoardPopover ? 'true' : 'false'}">+ Board</button>
        </div>
        <div class="kb-topbar-actions">
          <button type="button" class="kb-btn kb-btn-primary" data-action="open-create-card">+ Card</button>
          <button type="button" class="kb-btn kb-btn-live" data-action="toggle-live" aria-pressed="${state.autoRefresh ? 'true' : 'false'}" title="Live refresh every 2 seconds">
            <span class="kb-live-dot"></span>Live
          </button>
          <div class="kb-layout-toggle" role="group" aria-label="Narrow pane layout">
            <button type="button" class="kb-layout-btn" data-action="set-narrow-layout" data-mode="list" aria-pressed="${state.narrowLayout === 'list' ? 'true' : 'false'}">List</button>
            <button type="button" class="kb-layout-btn" data-action="set-narrow-layout" data-mode="columns" aria-pressed="${state.narrowLayout === 'columns' ? 'true' : 'false'}">Columns</button>
          </div>
          <button type="button" class="kb-btn kb-btn-icon" data-action="manual-refresh" title="Refresh now" ${state.refreshing ? 'disabled' : ''}>↻</button>
        </div>
      </header>

      ${renderBoardPopover(state)}

      ${state.error ? `<div class="kb-banner" role="alert">${escapeHtml(state.error)}</div>` : ''}

      <nav class="kb-status-strip" aria-label="Filter by column">
        ${COLUMNS.map(
          (col) => `<button type="button" class="kb-status-pill" data-action="filter-col" data-col="${col.id}" data-has-items="${counts[col.id] > 0 ? 'true' : 'false'}" aria-pressed="${state.filterColumn === col.id ? 'true' : 'false'}">
            <span class="kb-status-pill-label">${escapeHtml(col.shortLabel)}</span>
            <span class="kb-status-pill-count">${counts[col.id]}</span>
          </button>`,
        ).join('')}
      </nav>

      ${boardHtml}

      <footer class="kb-footer">
        <span>${board ? `v${board.version} · ${board.cards.length} ${board.cards.length === 1 ? 'card' : 'cards'}` : 'Kanban Board'}${state.mockMode ? ' · mock' : ''}${state.lastSyncedAt ? ` · ${escapeHtml(formatRelativeTime(state.lastSyncedAt))}` : ''}</span>
        <span class="kb-style-switcher" aria-label="Theme selection">
          <button type="button" class="kb-style-btn" data-action="set-style" data-style="gruvbox" aria-pressed="${state.uiStyle === 'gruvbox' ? 'true' : 'false'}">gruvbox</button>
          <span>|</span>
          <button type="button" class="kb-style-btn" data-action="set-style" data-style="minimal" aria-pressed="${state.uiStyle === 'minimal' ? 'true' : 'false'}">minimal</button>
        </span>
      </footer>
    </div>

    ${renderCreateCardModal(state)}
    ${renderCardDetailModal(state)}
    ${state.toastMessage ? `<div class="kb-toast" role="status">${escapeHtml(state.toastMessage)}</div>` : ''}
  `;

  // Auto-focus inline reply input when opened
  if (state.replyCardId) {
    const input = root.querySelector<HTMLInputElement>(
      `form[data-form="inline-reply"][data-card-id="${CSS.escape(state.replyCardId)}"] input[name="replyText"]`,
    );
    input?.focus();
  }
}
