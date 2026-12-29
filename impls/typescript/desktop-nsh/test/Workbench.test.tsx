import { open, test, expect } from "nsh/test";

test("可收起会话树，搜索响应快捷键，窄窗不遮挡发送，草稿随多行增长",async()=>{
  const app = await open("./Fake.tsx",{platform:"windows",width:1100,height:780});
  await app.waitFor("text:历史 999");
  expect(app.layout("id:sidebar")?.width).toBe(231);
  expect(app.layout("id:history")?.width).toBe(app.layout("id:composer")?.width);
  await app.keyboard.press("Control+k");
  await app.type("id:search","测试");
  expect(app.count("id:sidebar >> text:任务清单")).toBe(0);
  expect(app.count("id:sidebar >> text:单元测试")).toBe(1);
  await app.press("id:collapse");
  expect(app.count("id:sidebar")).toBe(0);
  await app.press("id:expand");
  await app.setViewport(640,540);
  await app.waitUntil(()=>!app.shows("id:sidebar"));
  const height = app.layout("id:draft")!.height;
  // Windows 的 type 会把换行解释成提交键，按真实快捷键逐行输入。
  await app.type("id:draft","第一行");
  for (const line of ["第二行","第三行","第四行"]) {
    await app.keyboard.press("Shift+Enter");
    await app.type("id:draft",line);
  }
  await app.waitUntil(()=>app.layout("id:draft")!.height>height);
  expect(app.layout("id:send")?.clipped).toBe(false);
  await app.press("id:expand");
  await app.press("id:collapse");
  await app.press("id:theme");
  expect(app.value("id:draft")).toBe("第一行\n第二行\n第三行\n第四行");
});

test("轨迹查看后恢复历史阅读位置与独立草稿",async()=>{
  const app = await open("./Fake.tsx",{platform:"windows",clock:{},width:1100,height:780});
  await app.waitFor("text:历史 999");
  await app.scroll("id:history",-2400);
  await app.waitFor("text:回到底部");
  await app.type("id:draft","未发送");
  const before = app.texts("id:history");
  await app.press("text:轨迹");
  await app.waitFor("id:trajectory");
  await app.press("id:trace-999");
  await app.waitFor("text:收起");
  await app.press("text:对话");
  await app.waitFor("text:回到底部");
  expect(app.texts("id:history")).toEqual(before);
  expect(app.value("id:draft")).toBe("未发送");
});

test("输入区权限变更可取消，选择模型后保留草稿",async()=>{
  const app = await open("./Fake.tsx",{platform:"windows",width:1100,height:780});
  await app.waitFor("text:历史 999");
  await app.type("id:draft","未发送");
  await app.press("text:逐次审批");
  await app.press("text:保留逐次审批");
  await app.press("text:逐次审批");
  await app.press("text:确认全部免审批");
  await app.waitFor("text:全部免审批");
  await app.press("text:全部免审批");
  await app.press("text:恢复逐次审批");
  await app.waitFor("text:逐次审批");
  await app.press("text:设置模型");
  expect(app.texts().some(t=>t.includes("DPAPI") && t.includes("明文"))).toBe(true);
  await app.press("text:本地配置 · loopback");
  await app.waitFor("text:loopback");
  expect(app.value("id:draft")).toBe("未发送");
});

test("工具详情与耗时，扩大授权须确认，子任务仅允许一次",async()=>{
  const app = await open("./Fake.tsx",{platform:"windows",width:1100,height:780});
  await app.waitFor("text:历史 999");
  await app.type("id:draft","审批");
  await app.submit("id:draft");
  await app.waitFor("text:仅允许一次");
  await app.press("text:bash · 查看结果");
  await app.waitFor("text:git status");
  expect(app.texts()).toContain("24 ms");
  expect(app.texts()).toContain("已列出文件");
  expect(app.texts()).toContain("+");
  expect(app.texts()).toContain("b");
  expect(app.shows("text:本会话全部允许")).toBe(false);
  await app.press("text:更多授权");
  await app.press("text:允许此类编辑");
  await app.press("text:确认 · 允许此类编辑");
  await app.waitFor("text:决策 scoped");
  await app.type("id:draft","审批一次");
  await app.submit("id:draft");
  await app.waitFor("text:仅允许一次");
  expect(app.shows("text:更多授权")).toBe(false);
  await app.press("text:拒绝");
  await app.waitFor("text:决策 deny");
});

test("小窗口长草稿与审批同时出现时保留操作按钮",async()=>{
  const app=await open("./Fake.tsx",{platform:"windows",width:560,height:500});
  await app.waitFor("text:历史 999");
  await app.type("id:draft","审批");
  await app.submit("id:draft");
  await app.waitFor("text:仅允许一次");
  await app.type("id:draft","草稿".repeat(64));
  await app.press("text:更多授权");
  await app.press("id:info");
  expect(app.layout("id:send")?.clipped).toBe(false);
  expect(app.layout("id:stop")?.clipped).toBe(false);
  expect(app.layout("text:仅允许一次")?.clipped).toBe(false);
});

test("新会话遵守原型边界、快捷任务保留草稿，840 宽使用抽屉",async()=>{
  const app=await open("./Fake.tsx",{platform:"windows",width:1102,height:812});
  await app.waitFor("text:历史 999");
  await app.keyboard.press("Control+j");
  await app.waitFor("text:今天想写点什么？",{timeout:1500});
  for (const [id,width,height] of [["sidebar",231,812],["header",871,54],["mascot",112,79],["composer",704,148],["footer",871,38]] as const) {
    const rect=app.layout("id:"+id)!;
    expect(Math.abs(rect.width-width)<=1 && Math.abs(rect.height-height)<=1).toBe(true);
  }
  await app.type("id:draft","不要覆盖");
  await app.press("text:审查代码");
  expect(app.value("id:draft")?.startsWith("不要覆盖\n")).toBe(true);
  await app.setViewport(1366,900);
  await app.waitUntil(()=>app.layout("id:sidebar")?.width===258);
  await app.setViewport(840,680);
  await app.waitUntil(()=>!app.shows("id:sidebar"));
  await app.press("id:expand");
  await app.press("id:project-0");
  expect(app.count("id:sidebar >> text:单元测试")).toBe(0);
  await app.press("id:project-0");
  await app.waitFor("id:sidebar >> text:单元测试");
  await app.press("id:collapse");
  await app.press("id:continue");
  await app.waitFor("text:历史 999");
},60000);

test("125% 界面缩放仍能操作输入区、侧栏和审批",async()=>{
  const app=await open("./Fake.tsx",{platform:"windows",width:1378,height:1015,uiScale:1.25});
  await app.waitFor("text:历史 999");
  await app.press("text:新建会话");
  await app.waitFor("id:mascot");
  for (const id of ["sidebar","header","mascot","composer","send","footer"]) expect(app.layout("id:"+id)?.clipped).toBe(false);
  await app.type("id:draft","审批");
  await app.submit("id:draft");
  await app.waitFor("text:仅允许一次");
  await app.press("text:轨迹");
  await app.press("text:查看差异");
  expect(app.layout("id:allow")?.clipped).toBe(false);
  await app.press("id:deny");
  await app.waitFor("text:决策 deny");
});
test("进程重启后相同审批 ID 只能绑定本轮，历史只供查看",async()=>{
  const app=await open("./Fake.tsx",{platform:"windows",width:1102,height:812});
  await app.waitFor("text:历史 999");
  await app.type("id:draft","审批重复");
  await app.submit("id:draft");
  await app.waitFor("id:allow");
  expect(app.count("id:allow")).toBe(1);
  await app.press("text:轨迹");
  expect(app.count("text:查看差异")).toBe(2);
  await app.press("text:返回对话处理审批");
  await app.press("id:deny");
  await app.waitFor("text:决策 deny");
});

test("文件引用保留原稿，斜杠命令通过真实命令入口，规划中不显示免审批",async()=>{
  const app=await open("./Fake.tsx",{platform:"windows",width:1100,height:780});
  await app.waitFor("text:历史 999");
  await app.type("id:draft","定位 @");
  await app.press("text:选择变更文件，或直接输入相对路径");
  await app.press("text:demo.ts");
  expect(app.value("id:draft")).toBe("定位 @demo.ts ");
  await app.press("text:新建会话");
  await app.type("id:draft","/pl");
  await app.press("text:/plan");
  await app.submit("id:draft");
  await app.waitFor("text:只读规划");
  await app.press("text:只读规划");
  expect(app.shows("text:确认全部免审批")).toBe(false);
  expect(app.shows("text:退出只读规划")).toBe(true);
});
test("差异标题整行支持折叠并保留有效审批，设置字号包含 17 px",async()=>{
  const app=await open("./Fake.tsx",{platform:"windows",width:1366,height:900});
  await app.waitFor("text:历史 999");
  await app.type("id:draft","审批");
  await app.submit("id:draft");
  await app.waitFor("id:allow");
  expect(app.layout("id:patch-title")?.width).toBe(702);
  expect(app.layout("id:diff-sign-1")?.width).toBe(20);
  await app.press("id:patch-title");
  await app.waitUntil(()=>!app.shows("id:diff-sign-1"));
  expect(app.shows("id:allow")).toBe(true);
  await app.press("id:patch-title");
  await app.waitFor("id:diff-sign-1");
  expect(app.texts()).toContain("b");
  await app.press("text:设置");
  await app.press("text:浅色");
  await app.press("text:深色");
  await app.waitUntil(()=>!app.shows("text:浅色"));
  await app.press("text:深色");
  await app.press("text:浅色");
  await app.waitUntil(()=>!app.shows("text:深色"));
  expect(app.shows("text:17 px")).toBe(false);
  await app.press("text:15 px");
  await app.waitFor("text:17 px");
  await app.keyboard.press("End");
  await app.keyboard.press("Enter");
  await app.waitUntil(()=>!app.shows("text:15 px"));
  expect(app.shows("text:17 px")).toBe(true);
  await app.press("text:Enter");
  await app.press("text:Ctrl + Enter");
  await app.waitUntil(()=>!app.shows("text:Enter"));
  await app.keyboard.press("Escape");
  await app.press("id:deny");
  await app.waitFor("text:决策 deny");
});
