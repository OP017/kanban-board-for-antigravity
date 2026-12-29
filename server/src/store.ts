import * as fs from 'node:fs';
import * as path from 'node:path';
import {
  COLUMNS,
  type BoardAction,
  type BoardMeta,
  type BoardSummary,
  type CardLink,
  type CardUpsertPatch,
  type ColumnId,
  type KanbanBoard,
  type KanbanCard,
  type Priority,
  type UiBoardOp,
  type UiStyle,
} from './types.js';

export const SAFE_BOARD_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/;
export const DEFAULT_BOARD_ID = 'default';
export const DEFAULT_BOARD_TITLE = 'Kanban Board';
export const DEFAULT_UI_STYLE: UiStyle = 'gruvbox';

interface BoardCacheEntry {
  board: KanbanBoard;
  rawText: string;
  mtimeMs: number;
  size: number;
  dirty: boolean;
}

export function isValidBoardId(id: string): boolean {
  return typeof id === 'string' && SAFE_BOARD_ID_RE.test(id);
}

export function assertSafeBoardId(id: string): string {
  if (!isValidBoardId(id)) {
    throw new Error(
      `Invalid boardId "${String(id)}": must match /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/`,
    );
  }
  return id;
}

export function slugifyId(raw: string, fallbackPrefix = 'item'): string {
  const turkishMap: Record<string, string> = {
    ç: 'c',
    Ç: 'c',
    ğ: 'g',
    Ğ: 'g',
    ı: 'i',
    İ: 'i',
    ö: 'o',
    Ö: 'o',
    ş: 's',
    Ş: 's',
    ü: 'u',
    Ü: 'u',
  };

  let normalized = raw
    .replace(/[çÇğĞıİöÖşŞüÜ]/g, (ch) => turkishMap[ch] ?? ch)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/-{2,}/g, '-')
    .replace(/^[-_]+|[-_]+$/g, '');

  if (!normalized || !/^[a-z0-9]/.test(normalized)) {
    const suffix = Math.random().toString(36).slice(2, 8);
    normalized = `${fallbackPrefix}-${suffix}`;
  }

  return normalized.slice(0, 56);
}

function isColumnId(val: unknown): val is ColumnId {
  return val === 'backlog' || val === 'in_progress' || val === 'waiting_approval' || val === 'done';
}

function isPriority(val: unknown): val is Priority {
  return val === 'low' || val === 'normal' || val === 'high';
}

function isUiStyle(val: unknown): val is UiStyle {
  return val === 'gruvbox' || val === 'minimal';
}

function sanitizeLinks(links: unknown): CardLink[] {
  if (!Array.isArray(links)) return [];
  const out: CardLink[] = [];
  for (const item of links) {
    if (!item || typeof item !== 'object') continue;
    const obj = item as Record<string, unknown>;
    const label = typeof obj.label === 'string' ? obj.label.trim() : '';
    const uri = typeof obj.uri === 'string' ? obj.uri.trim() : '';
    const kind =
      obj.kind === 'file' || obj.kind === 'url' || obj.kind === 'conversation' ? obj.kind : 'url';
    if (label && uri) {
      out.push({ label, uri, kind });
    }
  }
  return out;
}

function sanitizeTags(tags: unknown): string[] {
  if (!Array.isArray(tags)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const t of tags) {
    if (typeof t !== 'string') continue;
    const trimmed = t.trim();
    if (trimmed && !seen.has(trimmed)) {
      seen.add(trimmed);
      out.push(trimmed);
    }
  }
  return out;
}

function stripEphemeralCardFields(card: KanbanCard): KanbanCard {
  const { liveSubagent: _omit, ...persisted } = card;
  return persisted;
}

function cloneBoard(board: KanbanBoard): KanbanBoard {
  return {
    ...board,
    cards: board.cards.map((c) => ({
      ...stripEphemeralCardFields(c),
      links: c.links.map((l) => ({ ...l })),
      tags: [...c.tags],
    })),
  };
}

function atomicWriteJson(filePath: string, data: unknown): { stat: fs.Stats; serialized: string } {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const rand = Math.random().toString(36).slice(2, 10);
  const tmpPath = `${filePath}.tmp.${process.pid}.${rand}`;
  const serialized = `${JSON.stringify(data, null, 2)}\n`;
  try {
    fs.writeFileSync(tmpPath, serialized, 'utf8');
    fs.renameSync(tmpPath, filePath);
    return { stat: fs.statSync(filePath), serialized };
  } catch (err) {
    try {
      if (fs.existsSync(tmpPath)) {
        fs.unlinkSync(tmpPath);
      }
    } catch {
      // Best-effort cleanup
    }
    throw err;
  }
}

export class BoardStore {
  public readonly dataDir: string;
  public readonly boardsDir: string;
  private readonly metaPath: string;
  private readonly cache = new Map<string, BoardCacheEntry>();
  private watcher: fs.FSWatcher | null = null;

  constructor(dataDir: string) {
    this.dataDir = path.resolve(dataDir);
    this.boardsDir = path.join(this.dataDir, 'boards');
    this.metaPath = path.join(this.dataDir, 'meta.json');
    fs.mkdirSync(this.boardsDir, { recursive: true });
    this.initWatcher();
  }

  private initWatcher(): void {
    try {
      this.watcher = fs.watch(this.boardsDir, { persistent: false }, (_eventType, filename) => {
        if (!filename || typeof filename !== 'string') {
          for (const entry of this.cache.values()) {
            entry.dirty = true;
          }
          return;
        }
        if (!filename.endsWith('.json') || filename.includes('.tmp.')) return;
        const boardId = filename.slice(0, -'.json'.length);
        const cached = this.cache.get(boardId);
        if (cached) {
          cached.dirty = true;
        }
      });
      this.watcher.on('error', () => {
        // Non-fatal; mtime/size stat check handles external edits reliably
      });
    } catch {
      // Non-fatal fallback when fs.watch is unavailable (e.g., ENOSPC)
      this.watcher = null;
    }
  }

  public close(): void {
    if (this.watcher) {
      try {
        this.watcher.close();
      } catch {
        // Ignore close errors
      }
      this.watcher = null;
    }
  }

  public getBoardFilePath(boardId: string): string {
    const safeId = assertSafeBoardId(boardId);
    const resolved = path.resolve(this.boardsDir, `${safeId}.json`);
    const rel = path.relative(this.boardsDir, resolved);
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) {
      throw new Error(`Resolved board path escapes boards directory for "${boardId}"`);
    }
    return resolved;
  }

  public getMeta(): BoardMeta {
    try {
      if (fs.existsSync(this.metaPath)) {
        const raw = JSON.parse(fs.readFileSync(this.metaPath, 'utf8')) as Partial<BoardMeta>;
        const activeBoardId =
          typeof raw.activeBoardId === 'string' && isValidBoardId(raw.activeBoardId)
            ? raw.activeBoardId
            : DEFAULT_BOARD_ID;
        const uiStyle: UiStyle = isUiStyle(raw.uiStyle) ? raw.uiStyle : DEFAULT_UI_STYLE;
        return { activeBoardId, uiStyle };
      }
    } catch {
      // Fall back to defaults
    }
    return { activeBoardId: DEFAULT_BOARD_ID, uiStyle: DEFAULT_UI_STYLE };
  }

  private saveMeta(meta: BoardMeta): BoardMeta {
    const sanitized: BoardMeta = {
      activeBoardId: assertSafeBoardId(meta.activeBoardId),
      uiStyle: isUiStyle(meta.uiStyle) ? meta.uiStyle : DEFAULT_UI_STYLE,
    };
    atomicWriteJson(this.metaPath, sanitized);
    return sanitized;
  }

  public setUiStyle(uiStyle: UiStyle): BoardMeta {
    if (!isUiStyle(uiStyle)) {
      throw new Error(`Invalid uiStyle "${String(uiStyle)}"`);
    }
    const meta = this.getMeta();
    return this.saveMeta({ ...meta, uiStyle });
  }

  public setActiveBoard(boardId: string): BoardMeta {
    const safeId = assertSafeBoardId(boardId);
    if (!this.boardExists(safeId)) {
      throw new Error(`Board "${safeId}" does not exist.`);
    }
    const meta = this.getMeta();
    return this.saveMeta({ ...meta, activeBoardId: safeId });
  }

  public boardExists(boardId: string): boolean {
    if (!isValidBoardId(boardId)) return false;
    const filePath = this.getBoardFilePath(boardId);
    try {
      return fs.existsSync(filePath) && fs.statSync(filePath).isFile();
    } catch {
      return false;
    }
  }

  private normalizeBoardFromDisk(raw: unknown, fallbackId: string): KanbanBoard {
    const now = new Date().toISOString();
    const obj = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
    const id = typeof obj.id === 'string' && isValidBoardId(obj.id) ? obj.id : fallbackId;
    const title =
      typeof obj.title === 'string' && obj.title.trim()
        ? obj.title.trim()
        : id === DEFAULT_BOARD_ID
          ? DEFAULT_BOARD_TITLE
          : id;
    const version =
      typeof obj.version === 'number' && Number.isFinite(obj.version) && obj.version >= 1
        ? Math.floor(obj.version)
        : 1;
    const createdAt = typeof obj.createdAt === 'string' && obj.createdAt ? obj.createdAt : now;
    const updatedAt = typeof obj.updatedAt === 'string' && obj.updatedAt ? obj.updatedAt : createdAt;

    const cards: KanbanCard[] = [];
    if (Array.isArray(obj.cards)) {
      for (const item of obj.cards) {
        if (!item || typeof item !== 'object') continue;
        const c = item as Record<string, unknown>;
        const cardId = typeof c.id === 'string' && c.id.trim() ? c.id.trim() : '';
        if (!cardId) continue;
        const column: ColumnId = isColumnId(c.column) ? c.column : 'backlog';
        const card: KanbanCard = {
          id: cardId,
          title: typeof c.title === 'string' && c.title.trim() ? c.title.trim() : cardId,
          column,
          order: typeof c.order === 'number' && Number.isFinite(c.order) ? c.order : cards.length,
          priority: isPriority(c.priority) ? c.priority : 'normal',
          summary: typeof c.summary === 'string' ? c.summary : '',
          links: sanitizeLinks(c.links),
          tags: sanitizeTags(c.tags),
          createdAt: typeof c.createdAt === 'string' && c.createdAt ? c.createdAt : now,
          updatedAt: typeof c.updatedAt === 'string' && c.updatedAt ? c.updatedAt : now,
        };
        if (typeof c.details === 'string' && c.details.length > 0) card.details = c.details;
        if (typeof c.decisionPrompt === 'string' && c.decisionPrompt.length > 0) {
          card.decisionPrompt = c.decisionPrompt;
        }
        if (typeof c.agent === 'string' && c.agent.length > 0) card.agent = c.agent;
        if (typeof c.model === 'string' && c.model.length > 0) card.model = c.model;
        if (typeof c.conversationId === 'string' && c.conversationId.length > 0) {
          card.conversationId = c.conversationId;
        }
        if (column === 'done') {
          card.completedAt =
            typeof c.completedAt === 'string' && c.completedAt ? c.completedAt : card.updatedAt;
        }
        cards.push(card);
      }
    }

    const board: KanbanBoard = {
      id,
      title,
      version,
      createdAt,
      updatedAt,
      cards,
    };
    this.normalizeAllColumns(board.cards);
    return board;
  }

  private persistBoard(board: KanbanBoard): KanbanBoard {
    const filePath = this.getBoardFilePath(board.id);
    const clean = cloneBoard(board);
    const { stat, serialized } = atomicWriteJson(filePath, clean);
    this.cache.set(clean.id, {
      board: clean,
      rawText: serialized,
      mtimeMs: stat.mtimeMs,
      size: stat.size,
      dirty: false,
    });
    return cloneBoard(clean);
  }

  public createBoard(options: { id?: string; title: string; setActive?: boolean }): KanbanBoard {
    const title = options.title.trim() || DEFAULT_BOARD_TITLE;
    let boardId: string;
    if (options.id && options.id.trim()) {
      boardId = assertSafeBoardId(options.id.trim());
      if (this.boardExists(boardId)) {
        throw new Error(`Board "${boardId}" already exists.`);
      }
    } else {
      const base = slugifyId(title, 'board');
      boardId = base;
      let counter = 2;
      while (this.boardExists(boardId)) {
        boardId = `${base.slice(0, 56)}-${counter++}`;
      }
    }

    const now = new Date().toISOString();
    const board: KanbanBoard = {
      id: boardId,
      title,
      version: 1,
      createdAt: now,
      updatedAt: now,
      cards: [],
    };
    const saved = this.persistBoard(board);
    if (options.setActive !== false) {
      const meta = this.getMeta();
      this.saveMeta({ ...meta, activeBoardId: saved.id });
    }
    return saved;
  }

  public readBoard(boardId: string): { board: KanbanBoard; externalChanged: boolean } {
    const safeId = assertSafeBoardId(boardId);
    const filePath = this.getBoardFilePath(safeId);
    if (!fs.existsSync(filePath)) {
      throw new Error(`Board "${safeId}" not found.`);
    }

    const stat = fs.statSync(filePath);
    const cached = this.cache.get(safeId);

    if (cached && !cached.dirty && stat.mtimeMs === cached.mtimeMs && stat.size === cached.size) {
      return { board: cloneBoard(cached.board), externalChanged: false };
    }

    const rawText = fs.readFileSync(filePath, 'utf8');
    if (cached && rawText === cached.rawText) {
      cached.mtimeMs = stat.mtimeMs;
      cached.size = stat.size;
      cached.dirty = false;
      return { board: cloneBoard(cached.board), externalChanged: false };
    }

    const parsed = JSON.parse(rawText) as unknown;
    const diskBoard = this.normalizeBoardFromDisk(parsed, safeId);

    let externalChanged = false;
    if (cached) {
      externalChanged = true;
      if (diskBoard.version <= cached.board.version) {
        diskBoard.version = cached.board.version + 1;
      }
    }

    this.cache.set(safeId, {
      board: diskBoard,
      rawText,
      mtimeMs: stat.mtimeMs,
      size: stat.size,
      dirty: false,
    });

    return { board: cloneBoard(diskBoard), externalChanged };
  }

  public resolveOrCreateBoard(
    boardId?: string,
    title?: string,
    setActive = false,
  ): { board: KanbanBoard; externalChanged: boolean } {
    if (boardId && boardId.trim()) {
      const safeId = assertSafeBoardId(boardId.trim());
      if (this.boardExists(safeId)) {
        const res = this.readBoard(safeId);
        if (setActive) {
          this.setActiveBoard(safeId);
        }
        return res;
      }
      const created = this.createBoard({
        id: safeId,
        title: title?.trim() || (safeId === DEFAULT_BOARD_ID ? DEFAULT_BOARD_TITLE : safeId),
        setActive: setActive || this.listBoardIds().length === 0,
      });
      return { board: created, externalChanged: false };
    }

    const meta = this.getMeta();
    if (this.boardExists(meta.activeBoardId)) {
      return this.readBoard(meta.activeBoardId);
    }

    const existingIds = this.listBoardIds();
    if (existingIds.length > 0) {
      const fallbackId = existingIds.includes(DEFAULT_BOARD_ID) ? DEFAULT_BOARD_ID : existingIds[0];
      this.saveMeta({ ...meta, activeBoardId: fallbackId });
      return this.readBoard(fallbackId);
    }

    const created = this.createBoard({
      id: DEFAULT_BOARD_ID,
      title: title?.trim() || DEFAULT_BOARD_TITLE,
      setActive: true,
    });
    return { board: created, externalChanged: false };
  }

  public listBoardIds(): string[] {
    try {
      const entries = fs.readdirSync(this.boardsDir);
      const ids: string[] = [];
      for (const name of entries) {
        if (!name.endsWith('.json') || name.includes('.tmp.')) continue;
        const id = name.slice(0, -'.json'.length);
        if (isValidBoardId(id)) {
          ids.push(id);
        }
      }
      return ids.sort();
    } catch {
      return [];
    }
  }

  public listBoardSummaries(): BoardSummary[] {
    let ids = this.listBoardIds();
    if (ids.length === 0) {
      this.resolveOrCreateBoard();
      ids = this.listBoardIds();
    }

    const summaries: BoardSummary[] = [];
    for (const id of ids) {
      try {
        const { board } = this.readBoard(id);
        const counts: Record<ColumnId, number> = {
          backlog: 0,
          in_progress: 0,
          waiting_approval: 0,
          done: 0,
        };
        for (const card of board.cards) {
          counts[card.column] = (counts[card.column] ?? 0) + 1;
        }
        summaries.push({
          id: board.id,
          title: board.title,
          version: board.version,
          updatedAt: board.updatedAt,
          counts,
          totalCards: board.cards.length,
        });
      } catch {
        // Skip unreadable board files
      }
    }

    const activeId = this.getMeta().activeBoardId;
    summaries.sort((a, b) => {
      if (a.id === activeId && b.id !== activeId) return -1;
      if (b.id === activeId && a.id !== activeId) return 1;
      return b.updatedAt.localeCompare(a.updatedAt);
    });
    return summaries;
  }

  public renameBoard(boardId: string, newTitle: string): KanbanBoard {
    const safeId = assertSafeBoardId(boardId);
    const trimmed = newTitle.trim();
    if (!trimmed) {
      throw new Error('Board title cannot be empty.');
    }
    const { board } = this.readBoard(safeId);
    board.title = trimmed;
    board.version += 1;
    board.updatedAt = new Date().toISOString();
    return this.persistBoard(board);
  }

  public deleteBoard(boardId: string): { activeBoard: KanbanBoard } {
    const safeId = assertSafeBoardId(boardId);
    if (!this.boardExists(safeId)) {
      throw new Error(`Board "${safeId}" does not exist.`);
    }

    const existingIds = this.listBoardIds();
    if (existingIds.length <= 1) {
      throw new Error('Cannot delete the last remaining board.');
    }

    const filePath = this.getBoardFilePath(safeId);
    fs.unlinkSync(filePath);
    this.cache.delete(safeId);

    const remaining = this.listBoardIds();
    const meta = this.getMeta();
    let nextActiveId = meta.activeBoardId;
    if (nextActiveId === safeId || !remaining.includes(nextActiveId)) {
      nextActiveId = remaining.includes(DEFAULT_BOARD_ID) ? DEFAULT_BOARD_ID : remaining[0];
      this.saveMeta({ ...meta, activeBoardId: nextActiveId });
    }

    const { board } = this.readBoard(nextActiveId);
    return { activeBoard: board };
  }

  private normalizeColumnOrders(cards: KanbanCard[], column: ColumnId): void {
    const colCards = cards
      .filter((c) => c.column === column)
      .sort((a, b) => {
        if (a.order !== b.order) return a.order - b.order;
        return a.id.localeCompare(b.id);
      });
    for (let i = 0; i < colCards.length; i++) {
      colCards[i].order = i;
    }
  }

  private normalizeAllColumns(cards: KanbanCard[]): void {
    for (const col of COLUMNS) {
      this.normalizeColumnOrders(cards, col);
    }
  }

  private placeCardInColumn(
    cards: KanbanCard[],
    card: KanbanCard,
    targetColumn: ColumnId,
    targetOrder?: number,
    preserveCurrentOrderIfSameColumn = false,
  ): void {
    const prevColumn = card.column;
    const sameColumn = prevColumn === targetColumn;

    if (sameColumn && preserveCurrentOrderIfSameColumn && targetOrder === undefined) {
      this.normalizeColumnOrders(cards, targetColumn);
      return;
    }

    card.column = targetColumn;
    const others = cards
      .filter((c) => c.id !== card.id && c.column === targetColumn)
      .sort((a, b) => {
        if (a.order !== b.order) return a.order - b.order;
        return a.id.localeCompare(b.id);
      });

    let insertIdx: number;
    if (typeof targetOrder === 'number' && Number.isFinite(targetOrder)) {
      insertIdx = Math.max(0, Math.min(Math.floor(targetOrder), others.length));
    } else {
      insertIdx = others.length;
    }

    others.splice(insertIdx, 0, card);
    for (let i = 0; i < others.length; i++) {
      others[i].order = i;
    }

    if (!sameColumn) {
      this.normalizeColumnOrders(cards, prevColumn);
    }
  }

  private generateUniqueCardId(board: KanbanBoard, title?: string): string {
    const base = slugifyId(title || 'card', 'card');
    const existing = new Set(board.cards.map((c) => c.id));
    if (!existing.has(base)) return base;
    let i = 2;
    while (existing.has(`${base.slice(0, 54)}-${i}`)) {
      i++;
    }
    return `${base.slice(0, 54)}-${i}`;
  }

  private applyUpsertCardInPlace(board: KanbanBoard, patch: CardUpsertPatch, nowIso: string): {
    card: KanbanCard;
    created: boolean;
  } {
    const rawId = patch.id?.trim();
    const id = rawId && rawId.length > 0 ? rawId : this.generateUniqueCardId(board, patch.title);
    const existing = board.cards.find((c) => c.id === id);

    if (!existing) {
      const column: ColumnId = patch.column ?? 'backlog';
      const card: KanbanCard = {
        id,
        title: patch.title?.trim() || id,
        column,
        order: 0,
        priority: patch.priority ?? 'normal',
        summary: patch.summary ?? '',
        links: patch.links ? sanitizeLinks(patch.links) : [],
        tags: patch.tags ? sanitizeTags(patch.tags) : [],
        createdAt: nowIso,
        updatedAt: nowIso,
      };
      if (patch.details !== undefined && patch.details !== '') card.details = patch.details;
      if (patch.decisionPrompt !== undefined && patch.decisionPrompt !== '') {
        card.decisionPrompt = patch.decisionPrompt;
      }
      if (patch.agent !== undefined && patch.agent !== '') card.agent = patch.agent;
      if (patch.model !== undefined && patch.model !== '') card.model = patch.model;
      if (patch.conversationId !== undefined && patch.conversationId !== '') {
        card.conversationId = patch.conversationId.trim();
      }
      if (column === 'done') {
        card.completedAt = nowIso;
      }

      board.cards.push(card);
      this.placeCardInColumn(board.cards, card, column, patch.order, false);
      return { card, created: true };
    }

    const prevColumn = existing.column;
    const nextColumn = patch.column ?? prevColumn;

    if (patch.title !== undefined) {
      existing.title = patch.title.trim() || existing.id;
    }
    if (patch.priority !== undefined) {
      existing.priority = patch.priority;
    }
    if (patch.summary !== undefined) {
      existing.summary = patch.summary;
    }
    if (patch.details !== undefined) {
      if (patch.details === '') delete existing.details;
      else existing.details = patch.details;
    }
    if (patch.decisionPrompt !== undefined) {
      if (patch.decisionPrompt === '') delete existing.decisionPrompt;
      else existing.decisionPrompt = patch.decisionPrompt;
    }
    if (patch.agent !== undefined) {
      if (patch.agent === '') delete existing.agent;
      else existing.agent = patch.agent;
    }
    if (patch.model !== undefined) {
      if (patch.model === '') delete existing.model;
      else existing.model = patch.model;
    }
    if (patch.conversationId !== undefined) {
      const trimmedCid = patch.conversationId.trim();
      if (!trimmedCid) delete existing.conversationId;
      else existing.conversationId = trimmedCid;
    }
    if (patch.links !== undefined) {
      existing.links = sanitizeLinks(patch.links);
    }
    if (patch.tags !== undefined) {
      existing.tags = sanitizeTags(patch.tags);
    }

    existing.updatedAt = nowIso;

    if (prevColumn !== 'done' && nextColumn === 'done') {
      existing.completedAt = nowIso;
    } else if (prevColumn === 'done' && nextColumn !== 'done') {
      delete existing.completedAt;
    } else if (nextColumn === 'done' && !existing.completedAt) {
      existing.completedAt = nowIso;
    }

    this.placeCardInColumn(board.cards, existing, nextColumn, patch.order, true);
    return { card: existing, created: false };
  }

  private applyMoveCardInPlace(
    board: KanbanBoard,
    params: {
      id: string;
      column: ColumnId;
      order?: number;
      summary?: string;
      details?: string;
      decisionPrompt?: string;
    },
    nowIso: string,
  ): KanbanCard {
    const card = board.cards.find((c) => c.id === params.id);
    if (!card) {
      throw new Error(`Card "${params.id}" not found on board "${board.id}".`);
    }

    const prevColumn = card.column;
    const nextColumn = params.column;

    if (params.summary !== undefined) card.summary = params.summary;
    if (params.details !== undefined) {
      if (params.details === '') delete card.details;
      else card.details = params.details;
    }
    if (params.decisionPrompt !== undefined) {
      if (params.decisionPrompt === '') delete card.decisionPrompt;
      else card.decisionPrompt = params.decisionPrompt;
    }

    card.updatedAt = nowIso;
    if (prevColumn !== 'done' && nextColumn === 'done') {
      card.completedAt = nowIso;
    } else if (prevColumn === 'done' && nextColumn !== 'done') {
      delete card.completedAt;
    }

    this.placeCardInColumn(board.cards, card, nextColumn, params.order, false);
    return card;
  }

  private applyDeleteCardInPlace(board: KanbanBoard, cardId: string): boolean {
    const idx = board.cards.findIndex((c) => c.id === cardId);
    if (idx === -1) return false;
    const [removed] = board.cards.splice(idx, 1);
    this.normalizeColumnOrders(board.cards, removed.column);
    return true;
  }

  private applyClearDoneInPlace(board: KanbanBoard): number {
    const before = board.cards.length;
    board.cards = board.cards.filter((c) => c.column !== 'done');
    return before - board.cards.length;
  }

  public applyActions(
    boardId: string | undefined,
    actions: BoardAction[],
    boardTitle?: string,
  ): { board: KanbanBoard; summaryLines: string[] } {
    const { board } = this.resolveOrCreateBoard(boardId, boardTitle, false);
    const nowIso = new Date().toISOString();
    const summaryLines: string[] = [];

    if (boardTitle && boardTitle.trim() && boardTitle.trim() !== board.title) {
      board.title = boardTitle.trim();
      summaryLines.push(`Renamed board to "${board.title}"`);
    }

    for (const action of actions) {
      switch (action.type) {
        case 'upsert': {
          const { card, created } = this.applyUpsertCardInPlace(board, action.card, nowIso);
          summaryLines.push(
            `${created ? 'Added' : 'Updated'} [${card.id}] "${card.title}" (${card.column})`,
          );
          break;
        }
        case 'move': {
          const card = this.applyMoveCardInPlace(board, action, nowIso);
          summaryLines.push(`Moved [${card.id}] "${card.title}" -> ${card.column}`);
          break;
        }
        case 'delete': {
          const deleted = this.applyDeleteCardInPlace(board, action.id);
          summaryLines.push(
            deleted ? `Deleted [${action.id}]` : `Delete skipped: [${action.id}] not found`,
          );
          break;
        }
        case 'clear_done': {
          const removedCount = this.applyClearDoneInPlace(board);
          summaryLines.push(`Cleared ${removedCount} done card(s)`);
          break;
        }
      }
    }

    board.version += 1;
    board.updatedAt = nowIso;
    const saved = this.persistBoard(board);
    return { board: saved, summaryLines };
  }

  public applyUiOp(
    boardId: string | undefined,
    op: UiBoardOp,
  ): { board: KanbanBoard; summary: string } {
    switch (op.type) {
      case 'upsert_card': {
        const { board } = this.resolveOrCreateBoard(boardId);
        const nowIso = new Date().toISOString();
        const { card, created } = this.applyUpsertCardInPlace(board, op.card, nowIso);
        board.version += 1;
        board.updatedAt = nowIso;
        const saved = this.persistBoard(board);
        return {
          board: saved,
          summary: `${created ? 'Created' : 'Updated'} card "${card.title}" (${card.id})`,
        };
      }
      case 'move_card': {
        const { board } = this.resolveOrCreateBoard(boardId);
        const nowIso = new Date().toISOString();
        const card = this.applyMoveCardInPlace(board, op, nowIso);
        board.version += 1;
        board.updatedAt = nowIso;
        const saved = this.persistBoard(board);
        return {
          board: saved,
          summary: `Moved card "${card.title}" (${card.id}) to ${card.column}`,
        };
      }
      case 'delete_card': {
        const { board } = this.resolveOrCreateBoard(boardId);
        const nowIso = new Date().toISOString();
        const deleted = this.applyDeleteCardInPlace(board, op.id);
        if (deleted) {
          board.version += 1;
          board.updatedAt = nowIso;
          const saved = this.persistBoard(board);
          return { board: saved, summary: `Deleted card ${op.id}` };
        }
        return { board, summary: `Card ${op.id} not found` };
      }
      case 'clear_done': {
        const { board } = this.resolveOrCreateBoard(boardId);
        const nowIso = new Date().toISOString();
        const removedCount = this.applyClearDoneInPlace(board);
        board.version += 1;
        board.updatedAt = nowIso;
        const saved = this.persistBoard(board);
        return { board: saved, summary: `Cleared ${removedCount} done card(s)` };
      }
      case 'create_board': {
        const created = this.createBoard({ id: op.id, title: op.title, setActive: true });
        return { board: created, summary: `Created board "${created.title}" (${created.id})` };
      }
      case 'rename_board': {
        const renamed = this.renameBoard(op.boardId, op.title);
        return { board: renamed, summary: `Renamed board ${renamed.id} to "${renamed.title}"` };
      }
      case 'delete_board': {
        const { activeBoard } = this.deleteBoard(op.boardId);
        return {
          board: activeBoard,
          summary: `Deleted board ${op.boardId}; active board is now ${activeBoard.id}`,
        };
      }
      case 'set_active_board': {
        this.setActiveBoard(op.boardId);
        const { board } = this.readBoard(op.boardId);
        return { board, summary: `Switched active board to ${board.id}` };
      }
      case 'set_ui_style': {
        this.setUiStyle(op.uiStyle);
        const { board } = this.resolveOrCreateBoard(boardId);
        return { board, summary: `Set UI style to ${op.uiStyle}` };
      }
    }
  }
}
