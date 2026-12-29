import * as fs from 'node:fs';
import * as path from 'node:path';
import type { KanbanBoard, KanbanCard, SubagentLiveInfo } from './types.js';

const SAFE_CONVERSATION_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/;
const MAX_TAIL_BYTES = 65_536;
const MAX_SNIPPET_LEN = 160;

export function isValidConversationId(conversationId: string): boolean {
  if (typeof conversationId !== 'string' || !conversationId) return false;
  if (conversationId.includes('..') || conversationId.includes('/') || conversationId.includes('\\')) {
    return false;
  }
  return SAFE_CONVERSATION_ID_RE.test(conversationId);
}

export function getSubagentTranscriptPath(brainDir: string, conversationId: string): string | null {
  if (!brainDir || !isValidConversationId(conversationId)) {
    return null;
  }
  const resolvedBase = path.resolve(brainDir);
  const candidate = path.resolve(
    resolvedBase,
    conversationId,
    '.system_generated',
    'logs',
    'transcript.jsonl',
  );
  const rel = path.relative(resolvedBase, candidate);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) {
    return null;
  }
  return candidate;
}

function readTailUtf8(filePath: string, fileSize: number): { text: string; truncatedStart: boolean } {
  if (fileSize <= 0) {
    return { text: '', truncatedStart: false };
  }
  const readLen = Math.min(fileSize, MAX_TAIL_BYTES);
  const startOffset = fileSize - readLen;
  const buf = Buffer.allocUnsafe(readLen);
  const fd = fs.openSync(filePath, 'r');
  try {
    let totalRead = 0;
    while (totalRead < readLen) {
      const n = fs.readSync(fd, buf, totalRead, readLen - totalRead, startOffset + totalRead);
      if (n <= 0) break;
      totalRead += n;
    }
    return {
      text: buf.subarray(0, totalRead).toString('utf8'),
      truncatedStart: startOffset > 0,
    };
  } finally {
    fs.closeSync(fd);
  }
}

function cleanSnippetText(raw: string): string {
  // Strip leading Antigravity transcript metadata lines (Created At / Completed At)
  const lines = raw
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0 && !/^(Created At|Completed At):/i.test(l));

  const joined = lines.join(' ').replace(/\s+/g, ' ').trim();
  if (!joined) return '';
  if (joined.length <= MAX_SNIPPET_LEN) return joined;
  return `${joined.slice(0, MAX_SNIPPET_LEN - 1).trimEnd()}…`;
}

function extractEntryText(entry: Record<string, unknown>): string {
  const stringFields = ['summary', 'tool_summary', 'text', 'message', 'content'];
  for (const key of stringFields) {
    const val = entry[key];
    if (typeof val === 'string') {
      const cleaned = cleanSnippetText(val);
      if (cleaned) return cleaned;
    } else if (Array.isArray(val)) {
      const parts: string[] = [];
      for (const item of val) {
        if (typeof item === 'string') {
          parts.push(item);
        } else if (item && typeof item === 'object') {
          const obj = item as Record<string, unknown>;
          if (typeof obj.text === 'string') parts.push(obj.text);
          else if (typeof obj.content === 'string') parts.push(obj.content);
        }
      }
      const cleaned = cleanSnippetText(parts.join(' '));
      if (cleaned) return cleaned;
    }
  }

  if (typeof entry.tool_name === 'string' && entry.tool_name.trim()) {
    return cleanSnippetText(`Tool: ${entry.tool_name.trim()}`);
  }
  if (typeof entry.type === 'string' && entry.type.trim()) {
    const status = typeof entry.status === 'string' ? ` (${entry.status})` : '';
    return cleanSnippetText(`${entry.type}${status}`);
  }
  return '';
}

export function readSubagentLiveInfo(brainDir: string, conversationId: string): SubagentLiveInfo {
  const empty: SubagentLiveInfo = {
    conversationId,
    found: false,
    stepCount: 0,
    lastUpdatedAt: null,
    lastSnippet: null,
  };

  const transcriptPath = getSubagentTranscriptPath(brainDir, conversationId);
  if (!transcriptPath) {
    return empty;
  }

  try {
    const stat = fs.statSync(transcriptPath);
    if (!stat.isFile()) {
      return empty;
    }

    const { text, truncatedStart } = readTailUtf8(transcriptPath, stat.size);
    const rawLines = text.split('\n');
    const lines = truncatedStart ? rawLines.slice(1) : rawLines;

    let validLineCount = 0;
    let maxStepIndex = -1;
    let fallbackSnippet: string | null = null;
    let bestSnippet: string | null = null;

    const parsedEntries: Record<string, unknown>[] = [];
    for (const rawLine of lines) {
      const trimmed = rawLine.trim();
      if (!trimmed) continue;
      try {
        const parsed = JSON.parse(trimmed) as unknown;
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          const obj = parsed as Record<string, unknown>;
          parsedEntries.push(obj);
          validLineCount++;
          const idx =
            typeof obj.step_index === 'number'
              ? obj.step_index
              : typeof obj.stepIndex === 'number'
                ? obj.stepIndex
                : -1;
          if (Number.isFinite(idx) && idx > maxStepIndex) {
            maxStepIndex = Math.floor(idx);
          }
        }
      } catch {
        // Ignore malformed JSONL lines
      }
    }

    for (let i = parsedEntries.length - 1; i >= 0; i--) {
      const snippet = extractEntryText(parsedEntries[i]);
      if (!snippet) continue;
      if (!fallbackSnippet) {
        fallbackSnippet = snippet;
      }
      if (snippet.toUpperCase() !== 'OK') {
        bestSnippet = snippet;
        break;
      }
    }

    const stepCount = maxStepIndex >= 0 ? Math.max(maxStepIndex + 1, validLineCount) : validLineCount;

    return {
      conversationId,
      found: true,
      stepCount,
      lastUpdatedAt: stat.mtime.toISOString(),
      lastSnippet: bestSnippet ?? fallbackSnippet,
    };
  } catch {
    return empty;
  }
}

export function computeSubagentFingerprint(brainDir: string, cards: KanbanCard[]): string {
  const cids = new Set<string>();
  for (const card of cards) {
    if (card.conversationId && card.conversationId.trim()) {
      cids.add(card.conversationId.trim());
    }
  }
  if (cids.size === 0) return '';

  const parts: string[] = [];
  for (const cid of Array.from(cids).sort()) {
    const transcriptPath = getSubagentTranscriptPath(brainDir, cid);
    if (!transcriptPath) {
      parts.push(`${cid}:invalid`);
      continue;
    }
    try {
      const stat = fs.statSync(transcriptPath);
      if (stat.isFile()) {
        parts.push(`${cid}:${stat.mtimeMs}:${stat.size}`);
      } else {
        parts.push(`${cid}:missing`);
      }
    } catch {
      parts.push(`${cid}:missing`);
    }
  }
  return parts.join('|');
}

export function enrichBoardWithSubagents(board: KanbanBoard, brainDir: string): KanbanBoard {
  return {
    ...board,
    cards: board.cards.map((card) => {
      const cid = card.conversationId?.trim();
      if (!cid) {
        const { liveSubagent: _omit, ...rest } = card;
        return rest;
      }
      return {
        ...card,
        liveSubagent: readSubagentLiveInfo(brainDir, cid),
      };
    }),
  };
}
