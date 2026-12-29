import { describe, it } from 'node:test';
import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import {
  APP_MIME_TYPE,
  APP_RESOURCE_URI,
  createKanbanBoardServer,
} from '../src/index.js';
import type { BoardPayload, ListBoardsPayload, PollBoardPayload } from '../src/types.js';

function makeTmpDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

async function setupClientAndServer() {
  const dataDir = makeTmpDir('kb-mcp-data-');
  const brainDir = makeTmpDir('kb-mcp-brain-');
  const server = createKanbanBoardServer({ dataDir, brainDir });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'kanban-board-test', version: '0.1.0' });

  await server.connect(serverTransport);
  await client.connect(clientTransport);

  const cleanup = async () => {
    await client.close();
    await server.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(brainDir, { recursive: true, force: true });
  };

  return { client, server, dataDir, brainDir, cleanup };
}

describe('Kanban Board MCP Server e2e (InMemoryTransport)', () => {
  it('exposes UI resource and exact 5 tools with required metadata', async () => {
    const { client, cleanup } = await setupClientAndServer();
    try {
      const resources = await client.listResources();
      const appRes = resources.resources.find((r) => r.uri === APP_RESOURCE_URI);
      assert.ok(appRes, 'ui://kanban-board/app.html must be registered');
      assert.equal(appRes.mimeType, APP_MIME_TYPE);

      const readRes = await client.readResource({ uri: APP_RESOURCE_URI });
      assert.equal(readRes.contents.length, 1);
      const first = readRes.contents[0];
      assert.equal(first.mimeType, APP_MIME_TYPE);
      assert.ok('text' in first && first.text.toLowerCase().includes('<!doctype html>'));

      const toolsList = await client.listTools();
      assert.equal(toolsList.tools.length, 5, 'Must register exactly 5 tools');

      const byName = new Map(toolsList.tools.map((t) => [t.name, t]));
      const openTool = byName.get('open_kanban_board');
      const updateTool = byName.get('update_kanban_board');
      const pollTool = byName.get('get_board_state');
      const mutateTool = byName.get('mutate_board_ui');
      const listTool = byName.get('list_boards');
      assert.ok(openTool && updateTool && pollTool && mutateTool && listTool);

      const openMeta = openTool._meta as Record<string, unknown>;
      assert.deepEqual(openMeta.ui, {
        resourceUri: APP_RESOURCE_URI,
        visibility: ['model', 'app'],
      });
      const agyUi = openMeta['com.google.antigravity/ui'] as {
        entrypoints: Array<Record<string, unknown>>;
      };
      assert.equal(agyUi.entrypoints.length, 2);
      assert.deepEqual(agyUi.entrypoints[0], {
        type: 'aux_pane',
        title: 'Kanban Board',
        hideFloatingComposer: true,
      });
      assert.deepEqual(agyUi.entrypoints[1], {
        type: 'global',
        title: 'Kanban Board',
      });

      const updateMeta = updateTool._meta as { ui: Record<string, unknown> };
      assert.equal(updateMeta.ui.resourceUri, undefined, 'update_kanban_board must NOT have resourceUri');
      assert.deepEqual(updateMeta.ui, { visibility: ['model', 'app'] });

      assert.deepEqual((pollTool._meta as Record<string, unknown>).ui, { visibility: ['app'] });
      assert.deepEqual((mutateTool._meta as Record<string, unknown>).ui, { visibility: ['app'] });
      assert.deepEqual((listTool._meta as Record<string, unknown>).ui, { visibility: ['app'] });
    } finally {
      await cleanup();
    }
  });

  it('supports empty {} open_kanban_board, batch update_kanban_board, and drag-and-drop reordering', async () => {
    const { client, cleanup } = await setupClientAndServer();
    try {
      // 1. Empty {} launch
      const openRes = await client.callTool({ name: 'open_kanban_board', arguments: {} });
      const openPayload = openRes.structuredContent as unknown as BoardPayload;
      assert.equal(openPayload.board.id, 'default');
      assert.equal(openPayload.board.title, 'Kanban Board');
      assert.equal(openPayload.board.version, 1);
      assert.equal(openPayload.uiStyle, 'gruvbox');
      assert.equal(openPayload.boards.length, 1);

      // 2. Batch update_kanban_board
      const updRes = await client.callTool({
        name: 'update_kanban_board',
        arguments: {
          actions: [
            {
              type: 'upsert',
              card: {
                id: 'server-build',
                title: 'Build MCP Server',
                column: 'in_progress',
                priority: 'high',
                summary: 'Implementing store and tools',
                agent: 'Server Builder',
                model: 'Neon Medium',
                tags: ['backend', 'mcp'],
              },
            },
            {
              type: 'upsert',
              card: {
                id: 'ui-build',
                title: 'Build Kanban UI',
                column: 'in_progress',
                summary: 'Implementing Gruvbox board',
              },
            },
            {
              type: 'upsert',
              card: {
                id: 'qa-check',
                title: 'Run QA checks',
                column: 'backlog',
              },
            },
          ],
        },
      });
      const updPayload = updRes.structuredContent as unknown as BoardPayload;
      assert.equal(updPayload.board.version, 2);
      assert.equal(updPayload.board.cards.length, 3);

      // 3. Reorder ui-build above server-build via mutate_board_ui
      const moveRes = await client.callTool({
        name: 'mutate_board_ui',
        arguments: {
          op: { type: 'move_card', id: 'ui-build', column: 'in_progress', order: 0 },
        },
      });
      const movePayload = moveRes.structuredContent as unknown as BoardPayload;
      const inProg = movePayload.board.cards
        .filter((c) => c.column === 'in_progress')
        .sort((a, b) => a.order - b.order);
      assert.deepEqual(
        inProg.map((c) => [c.id, c.order]),
        [
          ['ui-build', 0],
          ['server-build', 1],
        ],
      );

      // 4. Move to done & verify completedAt, then clear_done
      const doneRes = await client.callTool({
        name: 'update_kanban_board',
        arguments: {
          actions: [{ type: 'move', id: 'server-build', column: 'done', summary: 'All tests green' }],
        },
      });
      const donePayload = doneRes.structuredContent as unknown as BoardPayload;
      const doneCard = donePayload.board.cards.find((c) => c.id === 'server-build')!;
      assert.ok(doneCard.completedAt);

      const clearRes = await client.callTool({
        name: 'update_kanban_board',
        arguments: {
          actions: [{ type: 'clear_done' }, { type: 'delete', id: 'qa-check' }],
        },
      });
      const clearPayload = clearRes.structuredContent as unknown as BoardPayload;
      assert.deepEqual(
        clearPayload.board.cards.map((c) => c.id),
        ['ui-build'],
      );
    } finally {
      await cleanup();
    }
  });

  it('detects external JSON edits AND live subagent transcript updates in get_board_state', async () => {
    const { client, brainDir, cleanup } = await setupClientAndServer();
    try {
      const cid = 'aaaaaaaa-1111-2222-3333-bbbbbbbbbbbb';
      const logsDir = path.join(brainDir, cid, '.system_generated', 'logs');
      fs.mkdirSync(logsDir, { recursive: true });
      const transcriptPath = path.join(logsDir, 'transcript.jsonl');
      fs.writeFileSync(
        transcriptPath,
        JSON.stringify({ step_index: 0, source: 'MODEL', content: 'Initial subagent step' }) + '\n',
        'utf8',
      );

      // Add a card with valid conversationId and one with path-traversal attempt
      const updRes = await client.callTool({
        name: 'update_kanban_board',
        arguments: {
          actions: [
            {
              type: 'upsert',
              card: {
                id: 'sub-card',
                title: 'Subagent Task',
                column: 'in_progress',
                conversationId: cid,
              },
            },
            {
              type: 'upsert',
              card: {
                id: 'bad-card',
                title: 'Traversal Attempt',
                column: 'backlog',
                conversationId: '../etc/passwd',
              },
            },
          ],
        },
      });
      const updPayload = updRes.structuredContent as unknown as BoardPayload;
      const subCard = updPayload.board.cards.find((c) => c.id === 'sub-card')!;
      assert.equal(subCard.liveSubagent?.found, true);
      assert.equal(subCard.liveSubagent?.stepCount, 1);
      assert.equal(subCard.liveSubagent?.lastSnippet, 'Initial subagent step');

      const badCard = updPayload.board.cards.find((c) => c.id === 'bad-card')!;
      assert.equal(badCard.liveSubagent?.found, false);

      // Poll with matching knownVersion -> unchanged: true
      const poll1Res = await client.callTool({
        name: 'get_board_state',
        arguments: { knownVersion: updPayload.board.version },
      });
      const poll1 = poll1Res.structuredContent as unknown as PollBoardPayload;
      assert.equal(poll1.unchanged, true);
      assert.equal(poll1.board, undefined);

      // Append to subagent transcript while board JSON stays untouched -> unchanged: false!
      fs.appendFileSync(
        transcriptPath,
        JSON.stringify({ step_index: 1, source: 'MODEL', content: 'Finished building UI bundle' }) + '\n',
        'utf8',
      );

      const poll2Res = await client.callTool({
        name: 'get_board_state',
        arguments: { knownVersion: updPayload.board.version },
      });
      const poll2 = poll2Res.structuredContent as unknown as PollBoardPayload;
      assert.equal(poll2.unchanged, false, 'Subagent transcript update must trigger poll refresh');
      const updatedSub = poll2.board!.cards.find((c) => c.id === 'sub-card')!;
      assert.equal(updatedSub.liveSubagent?.stepCount, 2);
      assert.equal(updatedSub.liveSubagent?.lastSnippet, 'Finished building UI bundle');

      // Direct external JSON edit on disk -> unchanged: false & version bumped!
      const rawDisk = JSON.parse(fs.readFileSync(updPayload.dataFile, 'utf8')) as {
        cards: Array<Record<string, unknown>>;
      };
      rawDisk.cards.push({
        id: 'disk-card',
        title: 'Direct JSON Card',
        column: 'waiting_approval',
        order: 0,
        priority: 'high',
        summary: 'Injected directly into JSON',
        links: [],
        tags: [],
        createdAt: '2026-12-29T18:10:00Z',
        updatedAt: '2026-12-29T18:10:00Z',
      });
      fs.writeFileSync(updPayload.dataFile, JSON.stringify(rawDisk, null, 2) + '\n', 'utf8');

      const poll3Res = await client.callTool({
        name: 'get_board_state',
        arguments: { knownVersion: poll2.version },
      });
      const poll3 = poll3Res.structuredContent as unknown as PollBoardPayload;
      assert.equal(poll3.unchanged, false);
      assert.ok(poll3.version > poll2.version);
      assert.ok(poll3.board!.cards.some((c) => c.id === 'disk-card'));
    } finally {
      await cleanup();
    }
  });

  it('supports multi-board lifecycle, uiStyle persistence, and list_boards', async () => {
    const { client, cleanup } = await setupClientAndServer();
    try {
      await client.callTool({ name: 'open_kanban_board', arguments: {} });

      // Create second board
      const createRes = await client.callTool({
        name: 'mutate_board_ui',
        arguments: { op: { type: 'create_board', title: 'Release Sprint' } },
      });
      const created = createRes.structuredContent as unknown as BoardPayload;
      assert.equal(created.board.id, 'release-sprint');
      assert.equal(created.boards.length, 2);

      // Rename second board
      const renameRes = await client.callTool({
        name: 'mutate_board_ui',
        arguments: {
          op: { type: 'rename_board', boardId: 'release-sprint', title: 'Release 2027' },
        },
      });
      const renamed = renameRes.structuredContent as unknown as BoardPayload;
      assert.equal(renamed.board.title, 'Release 2027');

      // Change uiStyle to minimal
      const styleRes = await client.callTool({
        name: 'mutate_board_ui',
        arguments: { op: { type: 'set_ui_style', uiStyle: 'minimal' } },
      });
      const styled = styleRes.structuredContent as unknown as BoardPayload;
      assert.equal(styled.uiStyle, 'minimal');

      // Switch back to default
      await client.callTool({
        name: 'mutate_board_ui',
        arguments: { op: { type: 'set_active_board', boardId: 'default' } },
      });

      const listRes = await client.callTool({ name: 'list_boards', arguments: {} });
      const listed = listRes.structuredContent as unknown as ListBoardsPayload;
      assert.equal(listed.activeBoardId, 'default');
      assert.equal(listed.uiStyle, 'minimal');
      assert.equal(listed.boards.length, 2);

      // Delete release-sprint
      const delRes = await client.callTool({
        name: 'mutate_board_ui',
        arguments: { op: { type: 'delete_board', boardId: 'release-sprint' } },
      });
      const afterDel = delRes.structuredContent as unknown as BoardPayload;
      assert.equal(afterDel.board.id, 'default');
      assert.equal(afterDel.boards.length, 1);
    } finally {
      await cleanup();
    }
  });
});
