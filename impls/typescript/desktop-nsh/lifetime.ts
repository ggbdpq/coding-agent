import { validRoot } from "./tcode.ts";

type Child = {
  on(event: "stdout" | "stderr", listener: (line:string)=>void): unknown;
  on(event: "exit", listener: ()=>void): unknown;
  kill(): void;
};

export function watch(child: Child, ready: (root:string)=>void, fail: (message:string)=>void, timeout=15000) {
  let started = false, done = false;
  function stop() {
    if (done) return;
    done = true;
    clearTimeout(timer);
    child.kill();
  }
  const timer = setTimeout(() => {
    stop();
    fail("后端启动超时，请检查后端资源后重试");
  }, timeout);
  child.on("stdout", line => {
    if (done || started || !validRoot(line)) return;
    started = true;
    clearTimeout(timer);
    ready(line);
  });
  child.on("stderr", () => {});
  child.on("exit", () => {
    if (done) return;
    done = true;
    clearTimeout(timer);
    fail(started ? "后端意外退出，请重试" : "后端未启动，请检查资源或重新打包");
  });
  return stop;
}
