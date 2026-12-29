import { expect, type App } from "nsh/test";

export async function conversation(app:App) {
  await app.waitFor("text:已连接", {timeout:18000});
  await app.type("id:draft","你好");
  await app.submit("id:draft");
  await app.waitFor("text:首段😀", {timeout:8000});
  expect(app.shows("id:stop")).toBe(true);
  await app.waitFor("text:首段😀完成", {timeout:5000});
  await app.waitFor("id:send");
}
