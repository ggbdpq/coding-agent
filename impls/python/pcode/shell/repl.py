"""REPL 壳插件：读入 → 命令查表分发 → run_user_turn → 打印。命令本体都是插件，壳只管路由。

已知局限（同步模型的取舍，与 tcode 的 readline 版不同，写进 README）：
- Windows 标准库 input() 无历史记录（上下键不翻历史）。
- 轮中 Ctrl+C 直接退出进程（KeyboardInterrupt 无法像 tcode 那样分场景中止/拒绝）。
  会话文件仍会在退出前补齐断尾（见 core/turn.py），不会留下非法消息序列。
"""
from __future__ import annotations

import json
import os
import sys

from pcode.core.atrefs import capped_read, expand_at_refs
from pcode.core.permission import (
    PermissionDecision,
    PermissionRequest,
    create_permission_gate,
)
from pcode.core.turn import TurnHooks, run_user_turn
from pcode.kernel.app import App, VERSION
from pcode.kernel.plugin import ShellPlugin, define_plugin
from pcode.kernel.types import (
    AgentEvent,
    Compact,
    ContextEdit,
    Limit,
    TextDelta,
    ToolCallEvent,
    ToolError,
    ToolResult,
    Trimmed,
)
from pcode.kernel.ui import bold, cyan, dim, ellipsis, red, yellow


class _ReplPermissionIO:
    """权限 UI 适配：把"打印预览 + 问 y/s/n/a"接进统一闸门。

    带 grant_key 的请求多一档 scoped（R2 四态）；不带（复合 bash 命令等）保持原三档文案。
    """

    def ask(self, req: PermissionRequest) -> PermissionDecision:
        print(f"\n{yellow(f'── {req.tool} 请求执行 ──')}\n{dim(req.preview)}")
        prompt = (
            f'允许? [y=允许 / s={req.grant_label} / n=拒绝 / a=本会话全部允许] '
            if req.grant_key and req.grant_label
            else '允许? [y=允许 / n=拒绝 / a=本会话全部允许] '
        )
        while True:
            try:
                ans = input(bold(prompt)).strip().lower()
            except EOFError:
                return 'deny'
            if ans == 'y':
                return 'allow'
            if ans == 's' and req.grant_key:
                return 'scoped'
            if ans == 'a':
                print(yellow('本会话后续操作不再逐次确认（可用 /yolo 切回）。'))
                return 'always'
            if ans in ('n', ''):
                return 'deny'
            print(dim('请回答 y / s / n / a' if req.grant_key else '请回答 y / n / a'))


def start_repl(app: App) -> None:
    # grants：scoped（"本会话允许此类"）的会话内记忆，进程内、不持久化；always 仍走 yolo（R3 不变）
    grants: set[str] = set()
    gate = create_permission_gate(_ReplPermissionIO(), app.yolo, grants)

    def _render(ev: AgentEvent) -> None:
        """壳只是事件消费者：一个 switch 把规范事件翻译成终端输出。"""
        match ev:
            case TextDelta(delta=delta):
                sys.stdout.write(delta)
                sys.stdout.flush()
            case ToolCallEvent(name=name, args=args):
                print(
                    f"\n{cyan(f'⚙ {name}')} "
                    f"{dim(ellipsis(json.dumps(args, ensure_ascii=False), 120))}"
                )
            case ToolResult(summary=summary, ms=ms):
                print(dim(f'  ↳ {ellipsis(summary, 100)} ({ms}ms)'))
            case ToolError(name=name, kind=kind, detail=detail):
                print(red(f'✗ {name} 参数错误（{kind}）') + dim(f' {ellipsis(detail, 120)}'))
            case Trimmed(count=count):
                print(dim(f'（上下文超预算，已省略 {count} 条早期工具输出）'))
            case ContextEdit(cleared=cleared, saved_tokens=saved):
                # WP2：轮内/轮前清理旧工具输出
                print(dim(f'（已清理 {cleared} 条旧工具输出，节省 {saved} Tokens）'))
            case Limit(kind='model_calls', limit=rounds):
                # WP5：轮次上限
                print(yellow(f'已达工具轮次上限（{rounds}），正在总结'))
            case Compact(saved_tokens=saved):
                print(dim(f'（上下文超预算，已压缩为摘要 + 最近原文，节省约 {saved} tokens）'))
            case _:
                pass  # turn_start/user/usage/turn_end 等在 REPL 无专属展示

    banner = [f'{bold("pcode")} v{VERSION} {dim(f"· {app.config.model} · {os.getcwd()}")}']
    if app.yolo.value:
        banner.append(yellow('当前 --yolo：所有操作免确认'))
    banner.append(dim('输入 /help 查看命令，/exit 退出'))
    print('\n'.join(banner))

    while True:
        try:
            line = input(cyan('pcode❯ ')).strip()
        except EOFError:
            break
        if not line:
            continue

        # @文件引用：把 @path 展开为注入内容块（读取上限 1MB，再由 atrefs 截断）
        line = expand_at_refs(line, capped_read)

        if line.startswith('/'):
            parts = line.split()
            command = next(
                (cmd for cmd in app.registry.commands() if cmd.name == parts[0][1:]), None
            )
            if command is None:
                print(yellow(f'未知命令 {parts[0]}，/help 查看可用命令。'))
                continue
            outcome = command.run(app, parts[1:])
            if outcome is not None and outcome.exit:
                break
            continue

        try:
            run_user_turn(app, line, TurnHooks(emit=_render, check=gate))
            sys.stdout.write('\n')
        except KeyboardInterrupt:
            # 已知局限：同步模型下无法中止本轮后继续，直接退出进程
            print('\n（已退出：pcode 暂不支持轮中 Ctrl+C 后继续对话）')
            break
        except Exception as err:
            print(red(f'出错了：{err}'))


plugin = define_plugin(ShellPlugin(name='repl', kind='shell', start=start_repl))
