// 事件 JSONL 导出单测（specs/event.md R11–R13）：每个事件一行且合法 JSON、
// 导出契约字段齐全、usage 字段保留、子智能体层级字段可注入。
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createEventsJsonlSink, type ExportedAgentEvent } from '../src/core/eventsjsonl.ts';
import type { AgentEvent } from '../src/kernel/types.ts';

function workdir(): string {
  return mkdtempSync(path.join(tmpdir(), 'tcode-jsonl-'));
}

function readLines(file: string): ExportedAgentEvent[] {
  return readFileSync(file, 'utf8')
    .split('\n')
    .filter((line) => line.trim())
    .map((line) => JSON.parse(line) as ExportedAgentEvent);
}

test('每个事件恰一行、合法 JSON、导出契约字段齐全（R11/R12）', () => {
  const file = path.join(workdir(), 'events.jsonl');
  const sink = createEventsJsonlSink(file, { id: '2026-10-25T00-00-00-000Z-ab12.jsonl' });
  const events: AgentEvent[] = [
    { type: 'turn_start', id: 't1' },
    { type: 'user', text: '任务' },
    { type: 'usage', prompt_tokens: 100, completion_tokens: 20 },
    { type: 'turn_end', reason: 'completed' },
  ];
  for (const ev of events) sink(ev);
  const lines = readLines(file);
  assert.equal(lines.length, 4);
  assert.deepEqual(lines.map((l) => l.type), ['turn_start', 'user', 'usage', 'turn_end']);
  for (const line of lines) {
    assert.ok(!Number.isNaN(Date.parse(line.ts)), `ts 应为合法时间：${line.ts}`);
    assert.equal(line.session_id, '2026-10-25T00-00-00-000Z-ab12.jsonl');
    assert.equal(line.depth, 0);
    assert.equal(line.parent_call_id, null);
  }
});

test('usage 事件的 provider 用量字段保留（评测成本口径依赖，R13）', () => {
  const file = path.join(workdir(), 'events.jsonl');
  const sink = createEventsJsonlSink(file, { id: 's.jsonl' });
  sink({ type: 'usage', prompt_tokens: 1234, completion_tokens: 56 });
  const [line] = readLines(file);
  assert.equal(line.type, 'usage');
  assert.equal(line.prompt_tokens, 1234);
  assert.equal(line.completion_tokens, 56);
});

test('子智能体层级与父调用 id 经 session 注入（R11 depth/parent_call_id）', () => {
  const file = path.join(workdir(), 'events.jsonl');
  const sink = createEventsJsonlSink(file, { id: 's.jsonl', depth: 1, parentCallId: 'call-9' });
  sink({ type: 'tool_call', call_id: 'c2', name: 'read', args: {} });
  const [line] = readLines(file);
  assert.equal(line.depth, 1);
  assert.equal(line.parent_call_id, 'call-9');
});
