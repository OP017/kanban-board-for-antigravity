import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  computeDropOrder,
  escapeAttr,
  escapeHtml,
  extractDisplayPath,
  formatApprovalMessage,
  formatAskMessage,
  formatCardContextText,
  formatNewCardMessage,
  formatRelativeTime,
  formatReplyMessage,
  getCardsForColumn,
  getColumnCounts,
  getNarrowLaneOrder,
  isSafeFileUri,
  isSafeHttpUrl,
  parseTagsInput,
} from '../src/helpers.ts';
import { MockStore } from '../src/mock.ts';
import type { KanbanCard } from '../src/types.ts';

function makeCard(overrides: Partial<KanbanCard> = {}): KanbanCard {
  return {
    id: 'c-1',
    title: 'Test Card',
    column: 'backlog',
    order: 0,
    priority: 'normal',
    summary: 'Summary text',
    links: [],
    tags: [],
    createdAt: '2026-12-29T18:00:00.000Z',
    updatedAt: '2026-12-29T18:00:00.000Z',
    ...overrides,
  };
}

describe('HTML escaping & XSS safety', () => {
  it('escapes HTML special characters strictly', () => {
    const payload = `<script>alert("xss" & 'test')</script>`;
    assert.equal(
      escapeHtml(payload),
      '&lt;script&gt;alert(&quot;xss&quot; &amp; &#39;test&#39;)&lt;/script&gt;',
    );
  });

  it('escapes backticks in attributes as well', () => {
    const payload = '"`onload=alert(1)';
    assert.equal(escapeAttr(payload), '&quot;&#96;onload=alert(1)');
  });
});

describe('Board counts, lane ordering & filtering', () => {
  it('computes exact column counts', () => {
    const cards: KanbanCard[] = [
      makeCard({ id: '1', column: 'backlog' }),
      makeCard({ id: '2', column: 'in_progress' }),
      makeCard({ id: '3', column: 'waiting_approval' }),
      makeCard({ id: '4', column: 'waiting_approval' }),
      makeCard({ id: '5', column: 'done' }),
    ];
    assert.deepEqual(getColumnCounts(cards), {
      backlog: 1,
      in_progress: 1,
      waiting_approval: 2,
      done: 1,
    });
  });

  it('prioritizes waiting_approval first in narrow list mode when non-empty', () => {
    assert.deepEqual(
      getNarrowLaneOrder({ backlog: 2, in_progress: 1, waiting_approval: 1, done: 3 }),
      ['waiting_approval', 'in_progress', 'backlog', 'done'],
    );
    assert.deepEqual(
      getNarrowLaneOrder({ backlog: 2, in_progress: 1, waiting_approval: 0, done: 3 }),
      ['in_progress', 'backlog', 'waiting_approval', 'done'],
    );
  });

  it('sorts cards by order ascending then updatedAt descending and respects filterColumn', () => {
    const cards: KanbanCard[] = [
      makeCard({ id: 'b', column: 'backlog', order: 1, updatedAt: '2026-12-29T18:00:00.000Z' }),
      makeCard({ id: 'a-old', column: 'backlog', order: 0, updatedAt: '2026-12-29T17:00:00.000Z' }),
      makeCard({ id: 'a-new', column: 'backlog', order: 0, updatedAt: '2026-12-29T19:00:00.000Z' }),
      makeCard({ id: 'other', column: 'done', order: 0 }),
    ];

    const backlogSorted = getCardsForColumn(cards, 'backlog', null);
    assert.deepEqual(
      backlogSorted.map((c) => c.id),
      ['a-new', 'a-old', 'b'],
    );

    assert.deepEqual(getCardsForColumn(cards, 'backlog', 'done'), []);
  });
});

describe('Drag-and-drop target order calculation', () => {
  it('computes order at end, before a specific card, and when reordering within same column', () => {
    const colCards: KanbanCard[] = [
      makeCard({ id: 'c1', order: 0 }),
      makeCard({ id: 'c2', order: 1 }),
      makeCard({ id: 'c3', order: 2 }),
    ];

    // Drop external card at end
    assert.equal(computeDropOrder(colCards, 'ext', null), 3);
    // Drop external card before c2
    assert.equal(computeDropOrder(colCards, 'ext', 'c2'), 1);
    // Move c1 before c3 (after removing c1, remaining is [c2, c3], so c3 is index 1)
    assert.equal(computeDropOrder(colCards, 'c1', 'c3'), 1);
    // Drop into empty column
    assert.equal(computeDropOrder([], 'ext', null), 0);
  });
});

describe('Relative time & message formatting', () => {
  it('formats relative timestamps cleanly', () => {
    const now = Date.parse('2026-12-29T20:00:00.000Z');
    assert.equal(formatRelativeTime('2026-12-29T19:59:40.000Z', now), 'now');
    assert.equal(formatRelativeTime('2026-12-29T19:55:00.000Z', now), '5m');
    assert.equal(formatRelativeTime('2026-12-29T17:00:00.000Z', now), '3h');
    assert.equal(formatRelativeTime('2026-12-26T20:00:00.000Z', now), '3d');
    assert.equal(formatRelativeTime(null, now), '—');
    assert.equal(formatRelativeTime('not-a-date', now), '—');
  });

  it('formats approval, reply, ask, new card, and context strings accurately', () => {
    const card = makeCard({
      id: 'task-42',
      title: 'CSP Check',
      column: 'waiting_approval',
      priority: 'high',
      summary: 'No external resources.',
      decisionPrompt: 'Proceed to packaging?',
      agent: 'UI Builder',
      model: 'Agent',
      tags: ['ui', 'csp'],
    });

    assert.equal(
      formatApprovalMessage(card),
      '[Kanban Board] ✅ Approved: "CSP Check" (id: task-42)',
    );
    assert.equal(
      formatReplyMessage(card, '  Yes, proceed  '),
      '[Kanban Board] 💬 Reply ("CSP Check", id: task-42): Yes, proceed',
    );
    assert.equal(
      formatAskMessage(card),
      '[Kanban Board] 📌 What is the status / next step for "CSP Check" (id: task-42)?',
    );
    assert.equal(
      formatNewCardMessage(card),
      '[Kanban Board] 🆕 New card: "CSP Check" (id: task-42, column: Waiting Approval)\nSummary: No external resources.',
    );

    const ctx = formatCardContextText(card, 'Kanban Board v0.1.0');
    assert.match(ctx, /# Kanban Board Card: CSP Check/);
    assert.match(ctx, /- Board: Kanban Board v0\.1\.0/);
    assert.match(ctx, /- Column: Waiting Approval \(waiting_approval\)/);
    assert.match(ctx, /- Priority: High \(high\)/);
    assert.match(ctx, /Proceed to packaging\?/);
    assert.match(ctx, /UI Builder · Agent/);
  });
});

describe('Tag & URI helpers', () => {
  it('parses comma-separated tags with deduplication', () => {
    assert.deepEqual(parseTagsInput(' ui, mcp , UI, , approval '), ['ui', 'mcp', 'approval']);
  });

  it('validates file and http URIs safely', () => {
    assert.equal(isSafeFileUri('file:///workspace/project/test.ts'), true);
    assert.equal(isSafeFileUri('file://'), false);
    assert.equal(isSafeHttpUrl('https://github.com/modelcontextprotocol/ext-apps'), true);
    assert.equal(isSafeHttpUrl('javascript:alert(1)'), false);
    assert.equal(extractDisplayPath('file:///workspace/project/my%20file.md'), '/workspace/project/my file.md');
    assert.equal(extractDisplayPath('file:///workspace/project/%ZZbad.md'), '/workspace/project/%ZZbad.md');
  });
});

describe('MockStore offline payload & mutations', () => {
  it('provides cards across all 4 columns and supports full mutations', () => {
    const store = new MockStore();
    const initial = store.getInitialPayload();

    assert.equal(initial.uiStyle, 'gruvbox');
    assert.ok(initial.boards.length >= 2);
    const counts = getColumnCounts(initial.board.cards);
    assert.ok(counts.backlog > 0);
    assert.ok(counts.in_progress > 0);
    assert.ok(counts.waiting_approval > 0);
    assert.ok(counts.done > 0);

    // Poll with knownVersion -> unchanged
    const pollSame = store.poll(initial.board.id, initial.board.version);
    assert.equal(pollSame.unchanged, true);
    assert.equal(pollSame.board, undefined);

    // Upsert new card bumps version
    const afterAdd = store.mutate(initial.board.id, {
      type: 'upsert_card',
      card: { title: 'New Task', column: 'backlog', priority: 'high', summary: 'Test' },
    });
    assert.equal(afterAdd.board.version, initial.board.version + 1);
    const added = afterAdd.board.cards.find((c) => c.title === 'New Task');
    assert.ok(added);
    if (!added) throw new Error('Expected newly created card');

    // Move card to done sets completedAt
    const afterMove = store.mutate(initial.board.id, {
      type: 'move_card',
      id: added.id,
      column: 'done',
      order: 0,
    });
    const moved = afterMove.board.cards.find((c) => c.id === added.id);
    assert.equal(moved?.column, 'done');
    assert.ok(moved?.completedAt);

    // Clear done removes done cards
    const afterClear = store.mutate(initial.board.id, { type: 'clear_done' });
    assert.equal(afterClear.board.cards.filter((c) => c.column === 'done').length, 0);

    // Switch style
    const afterStyle = store.mutate(initial.board.id, { type: 'set_ui_style', uiStyle: 'minimal' });
    assert.equal(afterStyle.uiStyle, 'minimal');

    // Create & switch board
    const afterNewBoard = store.mutate(undefined, { type: 'create_board', title: 'Test Board' });
    assert.equal(afterNewBoard.board.title, 'Test Board');
    assert.equal(afterNewBoard.boards.length, initial.boards.length + 1);
  });
});
