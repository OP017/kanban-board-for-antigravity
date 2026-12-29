import { describe, it } from 'node:test';
import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  BoardStore,
  DEFAULT_BOARD_ID,
  DEFAULT_BOARD_TITLE,
  isValidBoardId,
  slugifyId,
} from '../src/store.js';
import {
  computeSubagentFingerprint,
  isValidConversationId,
  readSubagentLiveInfo,
} from '../src/subagent.js';

function makeTmpDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

describe('BoardStore unit tests', () => {
  it('validates safeBoardId and rejects path traversal', () => {
    assert.equal(isValidBoardId('default'), true);
    assert.equal(isValidBoardId('sprint-1_alpha'), true);
    assert.equal(isValidBoardId('../etc/passwd'), false);
    assert.equal(isValidBoardId('foo/bar'), false);
    assert.equal(isValidBoardId('-starts-with-dash'), false);
    assert.equal(isValidBoardId(''), false);
    assert.equal(isValidBoardId('a'.repeat(65)), false);

    assert.equal(slugifyId('Café & Türkçe Board!'), 'cafe-turkce-board');
    assert.match(slugifyId('!!!', 'card'), /^card-[a-z0-9]+$/);
  });

  it('auto-creates default board on first launch and persists atomically', () => {
    const tmp = makeTmpDir('kb-store-');
    const store = new BoardStore(tmp);
    try {
      const { board, externalChanged } = store.resolveOrCreateBoard();
      assert.equal(externalChanged, false);
      assert.equal(board.id, DEFAULT_BOARD_ID);
      assert.equal(board.title, DEFAULT_BOARD_TITLE);
      assert.equal(board.version, 1);
      assert.deepEqual(board.cards, []);

      const filePath = store.getBoardFilePath(DEFAULT_BOARD_ID);
      assert.ok(fs.existsSync(filePath));
      const meta = store.getMeta();
      assert.equal(meta.activeBoardId, DEFAULT_BOARD_ID);
      assert.equal(meta.uiStyle, 'gruvbox');
    } finally {
      store.close();
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('handles batch actions, completedAt transitions, and column order normalization', () => {
    const tmp = makeTmpDir('kb-actions-');
    const store = new BoardStore(tmp);
    try {
      const res1 = store.applyActions(undefined, [
        {
          type: 'upsert',
          card: { id: 'c1', title: 'Task 1', column: 'backlog', priority: 'high', summary: 'S1' },
        },
        {
          type: 'upsert',
          card: { id: 'c2', title: 'Task 2', column: 'backlog', summary: 'S2' },
        },
        {
          type: 'upsert',
          card: { id: 'c3', title: 'Task 3', column: 'backlog', summary: 'S3' },
        },
      ]);
      assert.equal(res1.board.version, 2);
      assert.deepEqual(
        res1.board.cards.map((c) => [c.id, c.order]),
        [
          ['c1', 0],
          ['c2', 1],
          ['c3', 2],
        ],
      );

      // Reorder c3 to index 0 inside backlog
      const res2 = store.applyUiOp(undefined, {
        type: 'move_card',
        id: 'c3',
        column: 'backlog',
        order: 0,
      });
      const backlogOrder = res2.board.cards
        .filter((c) => c.column === 'backlog')
        .sort((a, b) => a.order - b.order)
        .map((c) => [c.id, c.order]);
      assert.deepEqual(backlogOrder, [
        ['c3', 0],
        ['c1', 1],
        ['c2', 2],
      ]);

      // Move c1 to done -> completedAt set; backlog orders re-normalized to 0, 1
      const res3 = store.applyActions(undefined, [
        { type: 'move', id: 'c1', column: 'done', summary: 'Completed S1' },
      ]);
      const c1Done = res3.board.cards.find((c) => c.id === 'c1')!;
      assert.equal(c1Done.column, 'done');
      assert.equal(c1Done.summary, 'Completed S1');
      assert.ok(c1Done.completedAt, 'completedAt must be set when entering done');

      const remainingBacklog = res3.board.cards
        .filter((c) => c.column === 'backlog')
        .sort((a, b) => a.order - b.order)
        .map((c) => [c.id, c.order]);
      assert.deepEqual(remainingBacklog, [
        ['c3', 0],
        ['c2', 1],
      ]);

      // Move c1 back out of done -> completedAt cleared
      const res4 = store.applyActions(undefined, [
        { type: 'move', id: 'c1', column: 'in_progress' },
      ]);
      const c1Reopened = res4.board.cards.find((c) => c.id === 'c1')!;
      assert.equal(c1Reopened.column, 'in_progress');
      assert.equal(c1Reopened.completedAt, undefined);

      // Move c2 to done, then clear_done
      store.applyActions(undefined, [{ type: 'move', id: 'c2', column: 'done' }]);
      const res5 = store.applyActions(undefined, [
        { type: 'clear_done' },
        { type: 'delete', id: 'c3' },
      ]);
      assert.deepEqual(
        res5.board.cards.map((c) => c.id),
        ['c1'],
      );
    } finally {
      store.close();
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('detects external direct JSON edits and bumps effective version', () => {
    const tmp = makeTmpDir('kb-ext-');
    const store = new BoardStore(tmp);
    try {
      const { board: initial } = store.resolveOrCreateBoard();
      assert.equal(initial.version, 1);

      // Directly edit JSON on disk without bumping version
      const filePath = store.getBoardFilePath(DEFAULT_BOARD_ID);
      const raw = JSON.parse(fs.readFileSync(filePath, 'utf8')) as Record<string, unknown>;
      raw.cards = [
        {
          id: 'ext-1',
          title: 'Edited externally',
          column: 'waiting_approval',
          order: 0,
          priority: 'high',
          summary: 'Written directly by agent',
          links: [],
          tags: ['external'],
          createdAt: '2026-12-29T18:00:00.000Z',
          updatedAt: '2026-12-29T18:00:00.000Z',
        },
      ];
      fs.writeFileSync(filePath, JSON.stringify(raw, null, 2) + '\n', 'utf8');

      const { board: reloaded, externalChanged } = store.readBoard(DEFAULT_BOARD_ID);
      assert.equal(externalChanged, true);
      assert.equal(reloaded.version, 2, 'Effective version must bump even when disk version stayed 1');
      assert.equal(reloaded.cards.length, 1);
      assert.equal(reloaded.cards[0].id, 'ext-1');

      // Second read without further disk change should report externalChanged: false
      const { board: cached, externalChanged: secondChanged } = store.readBoard(DEFAULT_BOARD_ID);
      assert.equal(secondChanged, false);
      assert.equal(cached.version, 2);
    } finally {
      store.close();
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('does not treat own atomic writes as external edits after fs.watch fires', async () => {
    const tmp = makeTmpDir('kb-selfwrite-');
    const store = new BoardStore(tmp);
    try {
      const { board: initial } = store.resolveOrCreateBoard();
      assert.equal(initial.version, 1);

      const { board: updated } = store.applyActions(DEFAULT_BOARD_ID, [
        { type: 'upsert', card: { id: 'c1', title: 'Own Write', column: 'in_progress' } },
      ]);
      assert.equal(updated.version, 2);

      // Allow fs.watch inotify event for our own rename to arrive on the event loop
      await new Promise((r) => setTimeout(r, 60));

      const { board: polled, externalChanged } = store.readBoard(DEFAULT_BOARD_ID);
      assert.equal(externalChanged, false);
      assert.equal(polled.version, 2);
    } finally {
      store.close();
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('supports multi-board create, rename, switch, delete, and protects last board', () => {
    const tmp = makeTmpDir('kb-multi-');
    const store = new BoardStore(tmp);
    try {
      store.resolveOrCreateBoard();
      assert.throws(() => store.deleteBoard(DEFAULT_BOARD_ID), /last remaining board/i);

      const created = store.createBoard({ title: 'Sprint 42' });
      assert.equal(created.id, 'sprint-42');
      assert.equal(store.getMeta().activeBoardId, 'sprint-42');

      const renamed = store.renameBoard('sprint-42', 'Sprint 42 — Core');
      assert.equal(renamed.title, 'Sprint 42 — Core');

      store.setActiveBoard(DEFAULT_BOARD_ID);
      assert.equal(store.getMeta().activeBoardId, DEFAULT_BOARD_ID);

      store.setUiStyle('minimal');
      assert.equal(store.getMeta().uiStyle, 'minimal');

      const { activeBoard } = store.deleteBoard('sprint-42');
      assert.equal(activeBoard.id, DEFAULT_BOARD_ID);
      assert.equal(store.listBoardIds().length, 1);
    } finally {
      store.close();
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});

describe('Subagent transcript reader unit tests', () => {
  it('rejects path traversal and handles missing transcripts gracefully', () => {
    const tmpBrain = makeTmpDir('kb-brain-');
    try {
      assert.equal(isValidConversationId('../etc/passwd'), false);
      assert.equal(isValidConversationId('abc/../../secret'), false);
      assert.equal(isValidConversationId('00000000-0000-4000-8000-000000000011'), true);

      const traversal = readSubagentLiveInfo(tmpBrain, '../etc/passwd');
      assert.equal(traversal.found, false);
      assert.equal(traversal.stepCount, 0);
      assert.equal(traversal.lastSnippet, null);

      const missing = readSubagentLiveInfo(tmpBrain, 'nonexistent-uuid-123');
      assert.equal(missing.found, false);
    } finally {
      fs.rmSync(tmpBrain, { recursive: true, force: true });
    }
  });

  it('parses valid transcript.jsonl, skips malformed lines, strips boilerplate, and truncates snippets', () => {
    const tmpBrain = makeTmpDir('kb-brain-ok-');
    const cid = '00000000-0000-4000-8000-000000000022';
    const logsDir = path.join(tmpBrain, cid, '.system_generated', 'logs');
    fs.mkdirSync(logsDir, { recursive: true });

    const longText = 'Implemented Kanban board drag-and-drop ' + 'x'.repeat(200);
    const lines = [
      JSON.stringify({
        step_index: 0,
        source: 'USER',
        content: 'Build the UI',
      }),
      '{malformed json line',
      JSON.stringify({
        step_index: 4,
        source: 'MODEL',
        content: `Created At: 2026-12-29T21:09:23+03:00\nCompleted At: 2026-12-29T21:09:50+03:00\n${longText}`,
      }),
      JSON.stringify({
        step_index: 5,
        source: 'MODEL',
        content: 'Created At: 2026-12-29T21:09:51+03:00\nCompleted At: 2026-12-29T21:09:52+03:00\nOK',
      }),
    ];
    fs.writeFileSync(path.join(logsDir, 'transcript.jsonl'), lines.join('\n') + '\n', 'utf8');

    try {
      const info = readSubagentLiveInfo(tmpBrain, cid);
      assert.equal(info.found, true);
      assert.equal(info.conversationId, cid);
      assert.equal(info.stepCount, 6);
      assert.ok(info.lastUpdatedAt);
      assert.ok(info.lastSnippet);
      assert.ok(info.lastSnippet.length <= 160);
      assert.ok(info.lastSnippet.startsWith('Implemented Kanban board drag-and-drop'));
      assert.ok(info.lastSnippet.endsWith('…'));

      const fp1 = computeSubagentFingerprint(tmpBrain, [
        {
          id: 'card-1',
          title: 'UI',
          column: 'in_progress',
          order: 0,
          priority: 'normal',
          summary: '',
          conversationId: cid,
          links: [],
          tags: [],
          createdAt: '2026-12-29T18:00:00Z',
          updatedAt: '2026-12-29T18:00:00Z',
        },
      ]);
      assert.ok(fp1.includes(cid));
    } finally {
      fs.rmSync(tmpBrain, { recursive: true, force: true });
    }
  });
});
