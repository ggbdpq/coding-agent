"""工具参数校验（agent-loop R4 / WP3，移植 tcode core/toolargs.ts）：
非法或被截断的参数不再静默变 {} 去执行工具。

零依赖：只校验 JSON 合法性、顶层必须是对象、schema.required 齐全、required
字段的顶层 primitive 类型；不做完整 JSON Schema 校验（不引入 jsonschema）。
"""
from __future__ import annotations

import json
from typing import Any, Callable

from pcode.kernel.types import FinishReason

# 判定结果：ok=True 携带 args；ok=False 携带 kind/detail（TypedDict 以 dict 形态使用）
ParseResult = dict[str, Any]

# JSON primitive 类型名 → 判定函数（schema 的顶层 primitive 校验只认这几种）
_PRIMITIVE_CHECKS: dict[str, Callable[[Any], bool]] = {
    'string': lambda v: isinstance(v, str),
    'number': lambda v: isinstance(v, (int, float)) and not isinstance(v, bool),
    'integer': lambda v: isinstance(v, int) and not isinstance(v, bool),
    'boolean': lambda v: isinstance(v, bool),
}


def _describe(v: Any) -> str:
    """参数实际值的简短描述（用于 detail 话术）。"""
    if v is None:
        return 'null'
    if isinstance(v, list):
        return '数组'
    return type(v).__name__


def _required_of(schema: dict[str, Any]) -> list[str]:
    """schema.required 的字符串列表（schema 来自插件声明，缺省/形态不对时视作空）。"""
    required = schema.get('required')
    if not isinstance(required, list):
        return []
    return [x for x in required if isinstance(x, str)]


def _reject_constant(value: str) -> None:
    # json.loads 默认接受 NaN 和 ±Infinity，会让非法参数进入工具和 JSONL。
    raise ValueError(f'非法 JSON 常量 {value}')


def parse_tool_args(
    raw: str | None,
    schema: dict[str, Any],
    finish_reason: FinishReason | None = None,
) -> ParseResult:
    """工具参数判定（判定表见 工作包/WP3）：

    1. finishReason === 'length' → truncated_args（R5：截断时即使 JSON 碰巧合法，
       内容也可能只写了一半，一律不执行）；
    2. JSON.parse 失败 / 顶层不是对象 → invalid_args；
    3. 缺 schema.required 字段或 required 字段 primitive 类型不符 → schema_mismatch。
    """
    if finish_reason == 'length':
        return {'ok': False, 'kind': 'truncated_args', 'detail': '模型响应因 max_tokens 被截断，工具参数不完整'}
    try:
        parsed = json.loads(raw or '{}', parse_constant=_reject_constant)
    except ValueError as e:
        return {'ok': False, 'kind': 'invalid_args', 'detail': f'参数不是合法 JSON（{e}）'}
    if not isinstance(parsed, dict):
        return {'ok': False, 'kind': 'invalid_args', 'detail': f'参数顶层必须是 JSON 对象，实际是 {_describe(parsed)}'}
    args = parsed
    required = _required_of(schema)
    missing = [key for key in required if key not in args]
    if missing:
        return {'ok': False, 'kind': 'schema_mismatch', 'detail': f"缺少必需字段：{'、'.join(missing)}"}
    properties = schema.get('properties')
    if not isinstance(properties, dict):
        properties = {}
    for key in required:
        want = properties.get(key)
        want_type = want.get('type') if isinstance(want, dict) else None
        check = _PRIMITIVE_CHECKS.get(want_type) if isinstance(want_type, str) else None
        if check is not None and not check(args[key]):
            return {
                'ok': False,
                'kind': 'schema_mismatch',
                'detail': f'必需字段 {key} 应为 {want_type} 类型，实际是 {_describe(args[key])}',
            }
    return {'ok': True, 'args': args}


def tool_args_error_text(
    name: str,
    raw: str,
    result: ParseResult,
    schema: dict[str, Any],
) -> str:
    """回灌模型的固定话术（spec 锁定）：含工具名、原始参数前 200 字符、必需字段列表、"请重新生成完整参数"。"""
    required = _required_of(schema)
    fields = '、'.join(required) if required else '（无）'
    preview = '（空）' if raw == '' else (f'{raw[:200]}…' if len(raw) > 200 else raw)
    return (
        f'工具 {name} 未执行：参数校验失败（{result["kind"]}：{result["detail"]}）。'
        f'原始参数（前 200 字符）：{preview}。必需字段：{fields}。请重新生成完整、合法的参数后重试。'
    )
