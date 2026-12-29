import process from "process";
import { watch } from "./lifetime.ts";
import { connect } from "./tcode.ts";
import type { Backend, Publish, RuntimeClient } from "./runtime.ts";

export function start(script:string, go:string, backend:Backend, publish:Publish, fail:(message:string)=>void): RuntimeClient {
  let closed = false, client: RuntimeClient | undefined, stop: (()=>void) | undefined;
  function failed(message:string) {
    if (closed) return;
    client?.close();
    fail(message);
  }
  async function launch() {
    // NSH 仅从 PATH 中的绝对目录解析 node.exe，显式扩展名排除 node.com。
    const executable = process.env.TCODE_NSH_NODE || "node.exe";
    if (backend === "TypeScript") {
      const node = "请将 Node 24.21 或更新的 24.x 版本置于 PATH 首位，或改选 Go";
      let version;
      try { version = await process.run(executable, ["--version"], {timeoutMs:3000}); }
      catch { return failed(node); }
      if (closed) return;
      const match = /^v24\.(\d+)\.\d+$/.exec(version.stdout.trim());
      if (version.code !== 0 || !match || Number(match[1]) < 21) return failed(node);
    }
    try {
      // 使用默认应用数据目录作为 cwd，项目只由后端选定。
      const child = backend === "Go"
        ? process.spawn(go, ["web","--desktop"], {lines:true})
        : process.spawn(executable, [script, "web", "--desktop"], {lines:true});
      stop = watch(child, root => { client = connect(root, publish); }, failed);
    } catch { failed("无法启动后端，请检查应用资源和执行权限"); }
  }
  void launch();
  return {
    act(action) {
      if (!client || closed) throw Error("后端尚未连接");
      return client.act(action);
    },
    reserve(step) {
      if (!client || closed) throw Error("后端尚未连接");
      return client.reserve(step);
    },
    close() { closed = true; client?.close(); stop?.(); }
  };
}
