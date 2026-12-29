// SSE 共用件：从响应体流中逐块产出 data 字段内容，OpenAI 与 Anthropic 两种协议通用。
export async function* sseData(body: ReadableStream<Uint8Array>): AsyncGenerator<string> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let partial = '';
  let data: string[] = [];
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      // 只扫描新分片，长行到换行时才拼接；CRLF 即使跨分片也只算一次。
      const lines = decoder.decode(value, { stream: true }).split('\n');
      if (lines.length === 1) {
        partial += lines[0];
        continue;
      }
      lines[0] = partial + lines[0];
      partial = lines.pop()!;
      for (const line of lines) {
        if (line.startsWith('data:')) data.push(line.slice(5).trim());
        else if ((line === '' || line === '\r') && data.length) {
          const event = data.join('\n');
          data = [];
          if (event) yield event;
        }
      }
    }
  } finally {
    reader.releaseLock();
  }
}
