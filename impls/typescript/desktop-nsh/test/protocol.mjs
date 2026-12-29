import test from "node:test";
import assert from "node:assert/strict";
import { validRoot, readEvents } from "../tcode.ts";
import { watch } from "../lifetime.ts";

const root = "http://127.0.0.1:65535/t/" + "a".repeat(16) + "/";
test("只接受子进程独占一行的回环认证根", () => {
  assert.ok(validRoot(root));
  for (const bad of ["", "x" + root, root+"?", root+"../", root+"\n", root.replace("65535","65536"),
    root.replace("65535","0"), root.replace("127.0.0.1","localhost"), root.replace("/t/","/"), root.slice(0,-1)])
    assert.ok(!validRoot(bad));
});

test("超时终止自有后端，晚到输出无效", async () => {
  const handlers = {};
  let kills = 0, fails = 0;
  const stop = watch({on(k,fn){ handlers[k]=fn },kill(){kills++}}, () => assert.fail(), () => fails++, 5);
  handlers.stdout("untrusted");
  await new Promise(r=>setTimeout(r,30));
  handlers.stdout(root);
  handlers.exit({});
  stop();
  assert.deepEqual([kills,fails],[1,1]);
});

test("只处理一次就绪和退出，持续消费输出且不回显原始信息", () => {
  const handlers = {};
  let starts = 0;
  const errors = [];
  const stop = watch({on(k,fn){handlers[k]=fn},kill(){assert.fail()}},
    value=>{assert.ok(value===root); starts++}, message=>errors.push(message));
  handlers.stdout(root);
  handlers.stdout(root);
  handlers.stderr(root);
  handlers.exit({error:root});
  handlers.exit({});
  stop();
  assert.equal(starts,1);
  assert.equal(errors.length,1);
  assert.ok(!errors[0].includes(root));
});

test("逐字节拆分和粘包得到相同 SSE，忽略心跳与不完整帧", async () => {
  const bytes = new TextEncoder().encode(':hi\r\n\r\ndata: {"delta":\r\ndata:"你😀"}\r\n\r\ndata: {}\n\ndata: {');
  for(const parts of [[bytes],Array.from(bytes,b=>Uint8Array.of(b))]){
    const frames = [];
    await readEvents(new ReadableStream({start(c){for(const p of parts)c.enqueue(p);c.close()}}), v=>frames.push(v));
    assert.deepEqual(frames,[{delta:"你😀"},{}]);
  }
});
