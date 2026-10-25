"""断尾修复（session-turn / event R8，移植 tcode core/repair.ts）：
轮内中断（turn 异常路径）与加载旧会话（session.load）共用同一个纯函数，
保证悬空 tool_calls 的补占位语义全项目只有一份（不变式 I2）。

只计算不落盘：调用方决定补出来的占位进内存、写文件还是两者都做。
"""
from __future__ import annotations

from typing import TypedDict

from pcode.kernel.types import ChatMessage, ToolCall


class _ToolCallShape(TypedDict, total=False):
    id: str


# 中断占位文案：轮内断尾与加载修复必须逐字一致（event.md R8 家族统一契约）
INTERRUPTED_TOOL_PLACEHOLDER = '（用户中止，未执行）'


def repair_dangling_tool_calls(messages: list[ChatMessage], from_index: int = 0) -> list[ChatMessage]:
    """找出 from_index（含）之后最后一个带 tool_calls 的 assistant 消息，为其中未获
    tool 回应的调用生成占位 tool 消息。返回补上的占位数组（不修改入参）；
    序列没有悬空调用时返回空数组。
    """
    last_index = -1
    for i in range(len(messages)):
        if i >= from_index and messages[i].get('role') == 'assistant' and messages[i].get('tool_calls'):
            last_index = i
    if last_index < 0:
        return []
    last = messages[last_index]
    calls: list[ToolCall] = list(last.get('tool_calls') or [])
    answered = {
        m.get('tool_call_id')
        for m in messages[last_index + 1 :]
        if m.get('role') == 'tool'
    }
    return [
        {'role': 'tool', 'tool_call_id': tc['id'], 'content': INTERRUPTED_TOOL_PLACEHOLDER}
        for tc in calls
        if tc['id'] not in answered
    ]
