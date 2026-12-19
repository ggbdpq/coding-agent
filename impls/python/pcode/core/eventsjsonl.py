"""事件 JSONL 导出（specs/event.md「JSONL 导出」R10–R13）：壳层订阅侧的追加写消费者，
不改 turn 的唯一生产者地位。评测运行器（evals/）与审计经此采集事件流。
每行 = AgentEvent 原样展开 + 导出契约字段（ts/session_id/depth/parent_call_id），
导出字段固定排在展开之后——事件自身字段不可能覆盖导出契约字段。
"""
from __future__ import annotations

import json
import os
from dataclasses import asdict, dataclass
from datetime import datetime, timezone
from typing import Any, Callable

from pcode.kernel.types import AgentEvent


@dataclass
class EventsJsonlSession:
    id: str
    # 子智能体层级：主 Agent=0，task 派生=1（深度上限 1）
    depth: int | None = None
    # 派生本子智能体的 task 调用 call_id；主 Agent 为 None
    parent_call_id: str | None = None


def _event_to_dict(ev: AgentEvent) -> dict[str, Any]:
    """事件 → 线格式 dict：type 判别字段在前，其余字段按声明顺序展开。"""
    line: dict[str, Any] = {'type': getattr(ev, 'type')}
    line.update(asdict(ev))
    return line


def _now_iso() -> str:
    """ISO 8601 本机时间戳（毫秒精度，UTC 表示——与 TS toISOString 同形）。"""
    return datetime.now(timezone.utc).isoformat(timespec='milliseconds').replace('+00:00', 'Z')


def create_events_jsonl_sink(
    file_path: str,
    session: EventsJsonlSession | dict[str, Any],
) -> Callable[[AgentEvent], None]:
    """追加写 sink：每个事件恰一行、一行恰一个合法 JSON 对象；不截断已有内容。"""

    def _get(name: str) -> Any:
        if isinstance(session, dict):
            return session.get(name)
        return getattr(session, name, None)

    session_id = _get('id')
    depth = _get('depth')
    parent_call_id = _get('parent_call_id')
    if depth is None:
        depth = 0

    prefix = ''
    if os.path.isfile(file_path) and os.path.getsize(file_path):
        with open(file_path, 'rb') as old:
            old.seek(-1, os.SEEK_END)
            if old.read(1) != b'\n':
                prefix = '\n'

    def sink(ev: AgentEvent) -> None:
        nonlocal prefix
        line = _event_to_dict(ev)
        line['ts'] = _now_iso()
        line['session_id'] = session_id
        line['depth'] = depth
        line['parent_call_id'] = parent_call_id
        with open(file_path, 'a', encoding='utf-8', newline='\n') as f:
            f.write(prefix + json.dumps(line, ensure_ascii=False, separators=(',', ':')) + '\n')
            prefix = ''

    return sink
