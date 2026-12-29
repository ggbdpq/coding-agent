import assert from "node:assert/strict";
import test from "node:test";
import { resolve } from "node:path";
import { run, scenarios } from "./http.mjs";

const dir = resolve(process.env.TCODE_BENCH_DIR || ".nsh/phase3/new/Tcode");
test("未知后端与场景必须拒绝，不能启动默认实例", async () => {
  await assert.rejects(run({dir, backend:"unknown", scenario:"empty"}), /backend/);
  await assert.rejects(run({dir, backend:"ts", scenario:"unknown"}), /scenario/);
});

for (const scenario of scenarios.filter(s => s !== "idle")) {
  test("包内双端 · " + scenario, async () => {
    const pair = [];
    for (const backend of ["ts", "go"]) {
      const pids = [];
      let samples=0;
      const row = await run({dir, backend, scenario, observe:pid => pids.push(pid),cpu:()=>++samples});
      assert.equal(row.exitCode, 0);
      assert.equal(pids.length, scenario === "restore" ? 2 : 1);
      for (const pid of pids) assert.throws(() => process.kill(pid, 0), {code:"ESRCH"});
      const m = row.metrics;
      assert.ok(m.addressMs > 0 && m.helloMs >= m.addressMs && m.readyMs >= m.helloMs);
      if (row.requests) {
        assert.equal(m.cpuMs,1);
        assert.ok(m.firstSseMs > 0 && m.idleMs >= m.lastSseMs && m.idleMs >= m.firstSseMs);
        assert.equal(m.localMs + m.modelWaitMs, m.idleMs);
      }
      if (scenario === "resident") {
        assert.equal(row.firstRequest.messages,2);
        assert.equal(row.messages,4);
      }
      if (scenario === "disconnect") {
        assert.equal(row.recovery.requests,1);
        assert.ok(m.recoveryMs>0 && m.recoveryMs>=row.recovery.metrics.idleMs);
      }
      assert.ok(!/\/t\/|apiKey|Bearer|127\.0\.0\.1/.test(JSON.stringify(row)));
      pair.push([row.events, row.requests, row.usage, row.messages, row.bytes,
        row.model?.map(call=>[call.status,call.sha256,call.responseBytes])]);
    }
    assert.deepEqual(...pair);
  });
}
