export type ColumnId = 'backlog' | 'in_progress' | 'waiting_approval' | 'done';
export type Priority = 'low' | 'normal' | 'high';
export type UiStyle = 'gruvbox' | 'minimal';
export type LinkKind = 'file' | 'url' | 'conversation';

export const COLUMNS: readonly ColumnId[] = [
  'backlog',
  'in_progress',
  'waiting_approval',
  'done',
] as const;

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

export interface ListBoardsPayload {
  activeBoardId: string;
  uiStyle: UiStyle;
  boards: BoardSummary[];
}

export interface BoardMeta {
  activeBoardId: string;
  uiStyle: UiStyle;
}

export interface CardUpsertPatch {
  id?: string;
  title?: string;
  column?: ColumnId;
  order?: number;
  priority?: Priority;
  summary?: string;
  details?: string;
  decisionPrompt?: string;
  agent?: string;
  model?: string;
  conversationId?: string;
  links?: CardLink[];
  tags?: string[];
}

export type BoardAction =
  | {
      type: 'upsert';
      card: CardUpsertPatch & { id: string };
    }
  | {
      type: 'move';
      id: string;
      column: ColumnId;
      order?: number;
      summary?: string;
      details?: string;
      decisionPrompt?: string;
    }
  | {
      type: 'delete';
      id: string;
    }
  | {
      type: 'clear_done';
    };

export type UiBoardOp =
  | {
      type: 'upsert_card';
      card: CardUpsertPatch;
    }
  | {
      type: 'move_card';
      id: string;
      column: ColumnId;
      order?: number;
    }
  | {
      type: 'delete_card';
      id: string;
    }
  | {
      type: 'clear_done';
    }
  | {
      type: 'create_board';
      id?: string;
      title: string;
    }
  | {
      type: 'rename_board';
      boardId: string;
      title: string;
    }
  | {
      type: 'delete_board';
      boardId: string;
    }
  | {
      type: 'set_active_board';
      boardId: string;
    }
  | {
      type: 'set_ui_style';
      uiStyle: UiStyle;
    };
