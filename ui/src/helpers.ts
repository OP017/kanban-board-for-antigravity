import type { ColumnId, KanbanCard, Priority } from './types.ts';

export interface ColumnMeta {
  id: ColumnId;
  label: string;
  shortLabel: string;
}

export const COLUMNS: readonly ColumnMeta[] = [
  { id: 'backlog', label: 'Backlog', shortLabel: 'Backlog' },
  { id: 'in_progress', label: 'In Progress', shortLabel: 'In Progress' },
  { id: 'waiting_approval', label: 'Waiting Approval', shortLabel: 'Approval' },
  { id: 'done', label: 'Done', shortLabel: 'Done' },
] as const;

export const COLUMN_LABEL_MAP: Record<ColumnId, string> = {
  backlog: 'Backlog',
  in_progress: 'In Progress',
  waiting_approval: 'Waiting Approval',
  done: 'Done',
};

export const PRIORITY_LABEL_MAP: Record<Priority, string> = {
  low: 'Low',
  normal: 'Normal',
  high: 'High',
};

export function escapeHtml(input: string): string {
  return input
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

export function escapeAttr(input: string): string {
  return escapeHtml(input).replaceAll('`', '&#96;');
}

export function getColumnCounts(cards: readonly KanbanCard[]): Record<ColumnId, number> {
  const counts: Record<ColumnId, number> = {
    backlog: 0,
    in_progress: 0,
    waiting_approval: 0,
    done: 0,
  };
  for (const card of cards) {
    if (card.column in counts) {
      counts[card.column] += 1;
    }
  }
  return counts;
}

/**
 * In narrow side-pane list mode, attention order puts `waiting_approval` first
 * whenever there is at least one item waiting for approval/decision.
 */
export function getNarrowLaneOrder(counts: Record<ColumnId, number>): ColumnId[] {
  if (counts.waiting_approval > 0) {
    return ['waiting_approval', 'in_progress', 'backlog', 'done'];
  }
  return ['in_progress', 'backlog', 'waiting_approval', 'done'];
}

export function getCardsForColumn(
  cards: readonly KanbanCard[],
  column: ColumnId,
  filterColumn: ColumnId | null = null,
): KanbanCard[] {
  if (filterColumn !== null && filterColumn !== column) {
    return [];
  }
  return cards
    .filter((c) => c.column === column)
    .sort((a, b) => {
      if (a.order !== b.order) return a.order - b.order;
      return b.updatedAt.localeCompare(a.updatedAt);
    });
}

/**
 * Computes the target 0-based order index for dropping `draggedId` into `targetColumnCards`
 * optionally before `beforeCardId`.
 */
export function computeDropOrder(
  targetColumnCards: readonly KanbanCard[],
  draggedId: string,
  beforeCardId?: string | null,
): number {
  const remaining = targetColumnCards
    .filter((c) => c.id !== draggedId)
    .sort((a, b) => a.order - b.order);

  if (!beforeCardId) {
    return remaining.length;
  }

  const idx = remaining.findIndex((c) => c.id === beforeCardId);
  return idx === -1 ? remaining.length : idx;
}

export function formatRelativeTime(
  iso: string | null | undefined,
  nowMs: number = Date.now(),
): string {
  if (!iso) return '—';
  const parsed = Date.parse(iso);
  if (Number.isNaN(parsed)) return '—';
  const diffSec = Math.max(0, Math.floor((nowMs - parsed) / 1000));
  if (diffSec < 45) return 'now';
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m`;
  const diffHour = Math.floor(diffMin / 60);
  if (diffHour < 24) return `${diffHour}h`;
  const diffDay = Math.floor(diffHour / 24);
  if (diffDay < 30) return `${diffDay}d`;
  const diffMonth = Math.floor(diffDay / 30);
  return `${diffMonth}mo`;
}

export function formatApprovalMessage(card: Pick<KanbanCard, 'id' | 'title'>): string {
  return `[Kanban Board] ✅ Approved: "${card.title}" (id: ${card.id})`;
}

export function formatReplyMessage(
  card: Pick<KanbanCard, 'id' | 'title'>,
  replyText: string,
): string {
  const clean = replyText.trim();
  return `[Kanban Board] 💬 Reply ("${card.title}", id: ${card.id}): ${clean}`;
}

export function formatAskMessage(card: Pick<KanbanCard, 'id' | 'title'>): string {
  return `[Kanban Board] 📌 What is the status / next step for "${card.title}" (id: ${card.id})?`;
}

export function formatNewCardMessage(
  card: Pick<KanbanCard, 'id' | 'title' | 'column' | 'priority' | 'summary'>,
): string {
  const colLabel = COLUMN_LABEL_MAP[card.column] ?? card.column;
  const base = `[Kanban Board] 🆕 New card: "${card.title}" (id: ${card.id}, column: ${colLabel})`;
  const summary = card.summary.trim();
  return summary ? `${base}\nSummary: ${summary}` : base;
}

export function formatCardContextText(card: KanbanCard, boardTitle: string): string {
  const lines: string[] = [
    `# Kanban Board Card: ${card.title}`,
    `- Board: ${boardTitle}`,
    `- ID: ${card.id}`,
    `- Column: ${COLUMN_LABEL_MAP[card.column]} (${card.column})`,
    `- Priority: ${PRIORITY_LABEL_MAP[card.priority]} (${card.priority})`,
  ];
  if (card.agent || card.model) {
    lines.push(`- Agent: ${[card.agent, card.model].filter(Boolean).join(' · ')}`);
  }
  if (card.conversationId) {
    lines.push(`- Conversation: conversation://${card.conversationId}`);
  }
  if (card.tags.length > 0) {
    lines.push(`- Tags: ${card.tags.join(', ')}`);
  }
  if (card.summary.trim()) {
    lines.push('', '## Summary', card.summary.trim());
  }
  if (card.decisionPrompt?.trim()) {
    lines.push('', '## Decision Prompt', card.decisionPrompt.trim());
  }
  if (card.details?.trim()) {
    lines.push('', '## Details', card.details.trim());
  }
  if (card.links.length > 0) {
    lines.push('', '## Links');
    for (const link of card.links) {
      lines.push(`- ${link.label}: ${link.uri}`);
    }
  }
  return lines.join('\n');
}

export function parseTagsInput(raw: string): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const part of raw.split(',')) {
    const clean = part.trim();
    if (!clean) continue;
    const key = clean.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(clean);
  }
  return result;
}

export function extractDisplayPath(uri: string): string {
  if (uri.startsWith('file://')) {
    const raw = uri.slice('file://'.length);
    try {
      return decodeURIComponent(raw);
    } catch {
      return raw;
    }
  }
  return uri;
}

export function isSafeHttpUrl(uri: string): boolean {
  try {
    const parsed = new URL(uri);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

export function isSafeFileUri(uri: string): boolean {
  return uri.startsWith('file:///') && uri.length > 'file:///'.length;
}
