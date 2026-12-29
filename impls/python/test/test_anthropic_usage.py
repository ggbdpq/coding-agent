"""Anthropic 真实流形状的 usage 单测（对抗审查 E·Q5 发现的回归锁）。

真实流里 message_start（input_tokens+output_tokens）与 message_delta（output_tokens）
都带 usage——每次模型调用必须恰发一次合并后的 usage，不能逐事件触发
（否则 prompt 双计、Token 预算按约 2 倍速度烧尽）。
"""
from __future__ import annotations

import http.server
import threading
import unittest

from pcode.kernel.types import ChatOptions
from pcode.providers.anthropic import AnthropicProvider

SSE_BODY = (
    'data: {"type":"message_start","message":{"usage":{"input_tokens":25,"output_tokens":1}}}\n\n'
    'data: {"type":"content_block_start","index":0,"content_block":{"type":"text"}}\n\n'
    'data: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"你好"}}\n\n'
    'data: {"type":"content_block_stop","index":0}\n\n'
    'data: {"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":57}}\n\n'
    'data: {"type":"message_stop"}\n\n'
)


class _Sse(http.server.BaseHTTPRequestHandler):
    def do_POST(self) -> None:  # noqa: N802
        self.send_response(200)
        self.send_header('content-type', 'text/event-stream')
        self.end_headers()
        self.wfile.write(SSE_BODY.encode())

    def log_message(self, *args: object) -> None:
        pass


class AnthropicUsageTest(unittest.TestCase):
    def test_usage_fires_once_merged(self) -> None:
        server = http.server.HTTPServer(('127.0.0.1', 0), _Sse)
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            port = server.server_address[1]
            provider = AnthropicProvider(f'http://127.0.0.1:{port}/anthropic', 'k', 'm')
            calls: list[tuple[int, int]] = []
            result = provider.chat(
                [{'role': 'user', 'content': 'hi'}],
                ChatOptions(on_usage=lambda p, c: calls.append((p, c))),
            )
            self.assertEqual(calls, [(25, 57)])
            self.assertEqual(result['finish_reason'], 'stop')
        finally:
            server.shutdown()
            server.server_close()


if __name__ == '__main__':
    unittest.main()
