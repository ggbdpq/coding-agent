"""权限闸门：write/edit/bash/web_fetch 等写类操作逐次确认；--yolo / 回答"本会话全部允许"放行整个会话。

这是 pcode 的核心安全边界。闸门语义全项目只有这一份：
壳（REPL/web）只提供 ask 的 UI 适配，返回 allow/deny/always/scoped 四态决定。
按分层规则留在 core：安全边界不开放替换，也不进插件注册表。
WP4：新增第四态 scoped（"本会话允许此类"）——按授权键的会话内记忆，进程内
set[str]、不持久化；always（R3 契约：进程内全局布尔）语义不变。
"""
from __future__ import annotations

from dataclasses import dataclass
from typing import Callable, Literal, Protocol

from pcode.kernel.types import YoloRef

PermissionDecision = Literal['allow', 'deny', 'always', 'scoped']


@dataclass
class PermissionRequest:
    tool: str
    preview: str
    # 授权键：scoped 决定按它记忆粒度；为空 = 不可 scoped（如复合 bash 命令），壳不显示该选项
    grant_key: str | None = None
    # 给 UI 的 scoped 选项文案，例如"本会话允许所有 edit"/"本会话允许 npm 命令"
    grant_label: str | None = None


class PermissionIO(Protocol):
    def ask(self, req: PermissionRequest) -> PermissionDecision: ...


def grant_label_for(grant_key: str) -> str:
    """授权键 → scoped 选项文案（WP4 表格）：`bash:npm` → "本会话允许 npm 命令"，其余 → "本会话允许所有 <键>"。"""
    prefix = 'bash:'
    if grant_key.startswith(prefix):
        return f'本会话允许 {grant_key[len(prefix):]} 命令'
    return f'本会话允许所有 {grant_key}'


def create_permission_gate(
    io: PermissionIO,
    yolo_ref: YoloRef,
    grants: set[str] | None = None,
) -> Callable[..., bool]:
    """统一闸门：yolo → 全放行；scoped 记忆键命中 → 放行；其余走 ask 四态决定。"""

    def gate(tool_name: str, preview: str, grant_key: str | None = None) -> bool:
        if yolo_ref.value:
            return True
        if grant_key and grants is not None and grant_key in grants:
            return True
        decision = io.ask(
            PermissionRequest(
                tool=tool_name,
                preview=preview,
                # grant_key 为空 = 不可 scoped，请求不带键，壳保持原三档
                **(
                    {'grant_key': grant_key, 'grant_label': grant_label_for(grant_key)}
                    if grant_key
                    else {}
                ),
            )
        )
        if decision == 'always':
            yolo_ref.value = True
        if decision == 'scoped' and grant_key and grants is not None:
            grants.add(grant_key)
        return decision != 'deny'

    return gate
