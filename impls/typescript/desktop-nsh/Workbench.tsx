import { cleanup, computed, keymap, List, Scroll, setColorScheme, signal, Storage, Text, View, type InputRef, type ListRef } from "nsh";
import { Button, Input, Select, Tooltip } from "nsh/base";
import { Application, Window } from "nsh/desktop";
import type { Backend, Launcher, Prompt } from "./runtime";
import { controller, empty } from "./switch";
import { Brand, Btn, Icon, Mascot, dark, edge, font, hint, hover, ink, line, muted, selected, soft, surface } from "./Studio";
import { conversation, Message, Trace, trajectory } from "./Conversation";

const field="h-10 rounded-lg px-3 focus:ring-2 border "+edge+" "+ink+" "+surface;
const warning="text-amber-800 dark:text-amber-300";
const quick=[
  ["code","blue","审查代码","审查最近的代码改动，按风险排序，先不要修改文件。"],
  ["bug","orange","排查问题","帮我定位最近一次失败的原因，给出最小修复方案。"],
  ["flask","green","补充测试","补一条覆盖边界情况的回归测试，先让我确认差异。"],
  ["book","purple","理解项目","梳理项目入口、关键模块和一次请求的执行路径。"],
] as const;

function sessionDate(ms:number) {
  const now=new Date(), then=new Date(ms);
  const day=(d:Date)=>Date.UTC(d.getFullYear(),d.getMonth(),d.getDate())/86400000;
  const age=day(now)-day(then);
  if (age===0) return "今天";
  if (age===1) return "昨天";
  if (age>1 && age<7) return "周"+"日一二三四五六"[then.getDay()];
  return (then.getMonth()+1)+"/"+then.getDate();
}

function SettingSelect(p:{label:string; values:string[]; value:string; width:number; choose:(value:string)=>void}) {
  return <Select accessibilityLabel={p.label} items={p.values.map(value=>({value,title:value}))} value={p.value}
    popupClass={"rounded-lg border p-1 shadow-md "+surface+" "+edge}
    itemClass={"rounded-md py-2 px-3 text-[13px] focus:bg-zinc-100 dark:focus:bg-zinc-700 "+ink}
    trigger={<View class={"h-8 pl-[10px] pr-1 border rounded-lg flex-row items-center "+edge+" "+hover} style={{width:p.width}}>
      <Text class={"flex-1 text-[13px] "+ink}>{p.value}</Text>
      <Icon name="down" size={15}/>
    </View>}
    onChange={e=>{if(e.value) p.choose(e.value)}}/>;
}

export function Workbench(props:{start:Launcher}) {
  const view = signal(empty()), draft = signal(""), storageError = signal(false);
  const state = computed(()=>view().state);
  const confirm = signal(false), settings = signal(false), rename = signal(false);

  const endpoint = signal(""), model = signal(""), protocol = signal("auto"), limit = signal(""), key = signal("");
  const title = signal(""), away = signal(false);
  const narrow=signal(false), short=signal(false), collapsed=signal(false), drawer=signal(false), query=signal("");
  const sidebar=computed(()=>narrow()?drawer():!collapsed());
  const trace=signal(false), diagnostics=signal(false), permissions=signal(false);
  const inputHeight=signal(0), width=signal(1100), height=signal(780);
  const searching=signal(false), folded=signal(false), files=signal(false), options=signal(false);
  const engine=signal(false), notice=signal(""), revert=signal(""), chatSize=signal(15), ctrlEnter=signal(false);
  const tight=computed(()=>width()<=680);
  const rail=computed(()=>narrow()?250:Math.max(222,Math.min(258,Math.round(width()*.21))));
  const tabSeen=signal(false);
  let draftField:InputRef | undefined, searchField:InputRef | undefined;
  let list:ListRef | undefined, composing = false, compositionEnd = -Infinity;
  const unavailable = computed(()=>!state().online || view().writing || view().preparing);
  const fixed = computed(()=>unavailable() || state().busy || !!state().pending.length || !!state().queued || !!view().target);
  const rows = computed(()=>state().rows);

  const fresh=computed(()=>!rows().length && !state().pending.length && !state().busy);
  const entries=computed(()=>conversation(state()));
  const timeline=computed(()=>tabSeen()?trajectory(entries(),state().marks):[]);
  const pending = computed(()=>state().pending);
  const projects = computed(()=>state().projects);
  const sessions = computed(()=>state().sessions);
  const drafts = new Map<string,string>();
  let activeSession = "";

  const host = controller(props.start,next=>{
    const session = next.active ? JSON.stringify([next.active,next.state.project,next.state.session]) : "";
    const changed = session !== activeSession;
    if (changed) {
      if (activeSession && draft()) drafts.set(activeSession,draft());
      else drafts.delete(activeSession);
      activeSession = session;
      draft.set(drafts.get(session) ?? "");
      rename.set(false);
      tabSeen.set(false);
      notice.set("");
      folded.set(false);
      files.set(false);
      searching.set(false);
      revert.set("");
      inputHeight.set(0);
      composing=false;
      engine.set(false);
      title.set("");
      away.set(false);
      trace.set(false);
      drawer.set(false);
      permissions.set(false);
      query.set("");
    }
    if (next.state.busy || !next.state.online || next.target) permissions.set(false);
    if (!next.active) {
      settings.set(false);
      options.set(false);
      key.set("");
      endpoint.set("");
      model.set("");
    }
    if (next.state.busy) revert.set("");
    view.set(next);
    if (changed) list?.scrollToEnd();
  },backend=>void Storage.setItem("backend",backend).catch(()=>storageError.set(true)));
  const {act,choose,close:shutdown} = host;
  cleanup(shutdown);
  void Storage.getItem("backend").then(last=>choose(last==="Go"?"Go":"TypeScript"),
    ()=>{ storageError.set(true); choose("TypeScript"); });
  function answer(p:Prompt,choice:"deny"|"allow"|"scoped"|"always") {
    if (pending().includes(p)) void act({kind:"answer",id:p.id,choice});
  }

  const command=computed(()=>draft().trim().startsWith("/"));
  const allowed=computed(()=>!unavailable() && !view().target && !!draft().trim() &&
    (command()?!fixed():state().ready && (!state().busy || state().canQueue)));
  const commands=computed(()=>state().commands.filter(c=>("/"+c.name).startsWith(draft().trim())));
  async function submit() {
    if (!allowed() || composing || settings() || options() || files() || confirm()) return;
    const text=draft(), s=state(), session=activeSession;
    notice.set("");
    const ref=/(^|\s)@\S/.test(text);
    if (!command() && ref && !s.tools.includes("read")) {
      notice.set("当前后端不支持 read，无法读取引用文件。");
      return;
    }
    // Web 服务没有 REPL 的本地 @ 展开。沿用模型的受控读取工具，文件内容不在客户端拼接。
    const message=ref?text+"\n\n请用 read 读取上面 @ 引用的项目文件，如果读取失败请说明原因。":text;
    const ok=await act(command()?{kind:"command",line:text.trim()}:{kind:s.busy?"queue":"send",text:message});
    if (ok && draft()===text && session===activeSession) draft.set("");
  }
  function preset(text:string) {
    if (composing) return;
    const old=draft();
    draft.set(old?old+"\n"+text:text);
    if (!old && allowed()) void submit();
    else draftField?.focus();
  }
  function openFiles() {
    engine.set(false);
    files.set(true);
    revert.set("");
    drawer.set(false);
    if (state().project && !unavailable()) void act({kind:"changes"});
  }
  function reference(path:string) {
    const value=draft().replace(/(^|\s)@[^\s]*$/,"$1");
    draft.set(value+(value&&!/\s$/.test(value)?" ":"")+"@"+(/\s/.test(path)?JSON.stringify(path):path)+" ");
    files.set(false);
    draftField?.focus();
  }
  function switchTrace(show:boolean) {
    if (show) tabSeen.set(true);
    trace.set(show);
  }
  async function stopTask() {
    if (await act({kind:"stop"})) notice.set("已请求停止。已启动的命令可能仍有写入，请核对项目文件。");
  }
  function task() {
    engine.set(false);
    drawer.set(false);
    switchTrace(false);
    list?.scrollToEnd();
  }
  const mode=computed(()=>state().plan?"只读规划":state().yolo?"全部免审批":"逐次审批");
  function toggleTheme() { setColorScheme(dark()?"light":"dark"); }
  function showOptions() { if (modal()) return; drawer.set(false); engine.set(false); options.set(true); }
  function openSettings() {
    drawer.set(false);
    permissions.set(false);
    const m = state().model;
    endpoint.set(m.endpoint);
    model.set(m.name);
    protocol.set(m.protocol);
    limit.set(String(m.limit));
    key.set("");
    options.set(false);
    settings.set(true);
  }
  async function save() {
    const value = key();
    key.set("");
    if (await act({kind:"model",key:value,model:{endpoint:endpoint().trim(),name:model().trim(),protocol:protocol(),limit:Number(limit())}}))
      settings.set(false);
  }
  function close() {
    shutdown();
    Application.quit();
  }
  function requestClose() {
    if (state().busy || view().writing || view().preparing || (view().active && !state().online)) confirm.set(true);
    else close();
  }
  cleanup(Application.on("quitRequest", requestClose));

  const search = computed(()=>query().trim().toLowerCase());
  const filtered = computed(()=>sessions().filter(s=>(s.id!==state().session || !fresh()) && (s.title || "新会话").toLowerCase().includes(search())));
  const activeProject = computed(()=>projects().find(p=>p.path===state().project)?.name);
  const canNew = computed(()=>!fixed() && state().ready && !settings() && !options() && !files());
  function showSidebar(visible:boolean) {
    if (narrow()) drawer.set(visible);
    else collapsed.set(!visible);
  }
  function leaveSettings() {
    key.set("");
    settings.set(false);
    draftField?.focus();
  }
  function newChat() {
    if (canNew()) void act({kind:"new"}).then(ok=>{ if (ok) draftField?.focus(); });
  }
  function changeTitle() {
    if (fixed() || !state().ready || (rename() && !title().trim())) return;
    if (!rename()) { title.set(state().title); rename.set(true); }
    else void act({kind:"rename",title:title(),id:state().session}).then(ok=>{if (ok) rename.set(false)});
  }

  const recent=computed(()=>sessions().find(s=>s.id!==state().session && s.label!==""));
  function resume(id:string) {
    if(fixed()) return;
    drawer.set(false);
    searching.set(false);
    query.set("");
    void act({kind:"select",id});
  }
  function searchSessions() {
    if (modal()) return;
    showSidebar(true);
    folded.set(false);
    searching.set(true);
    setTimeout(()=>searchField?.focus(),0);
  }
  const busyReason=computed(()=>pending().length?"请先处理待审批的操作":state().queued?"任务已排队，请先取消或等待完成":
    state().busy?"任务运行中，请先停止或等待完成":!state().online?"后端离线，正在重连":view().writing?"请求正在处理":"");
  function escape() {
    if (composing) return;
    if (confirm()) confirm.set(false);
    else if (engine()) engine.set(false);
    else if (files()) files.set(false);
    else if (settings()) leaveSettings();
    else if (options()) options.set(false);
    else if (permissions()) permissions.set(false);
    else if (rename()) rename.set(false);
    else if (diagnostics()) diagnostics.set(false);
    else if (searching()) { searching.set(false); query.set(""); }
    else if (drawer()) drawer.set(false);
    else if (notice()) notice.set("");
    else draftField?.focus();
  }
  cleanup(keymap.bind({
    "mod+n":newChat,"mod+j":newChat,"mod+,":showOptions,
    "mod+k":searchSessions,"mod+b":()=>{if(!modal())showSidebar(!sidebar())},"escape":escape,
    "mod+enter":()=>{if (Date.now()-compositionEnd>40 && !trace()) void submit()},
  }));
  const status=computed(()=>!view().active?state().status:!state().online?"离线 · 正在重连":
    pending().length?"待审批":state().busy?"运行中":!state().project?"请选择项目":!state().ready?"模型未配置":"已连接");
  const sideBtn="h-[37px] px-[11px] gap-[11px]";
  const modal=computed(()=>settings() || options() || files());

  return <Window id="main" title="Tcode" defaultSize={{width:1100,height:780}} minSize={{width:560,height:500}}
    closeOnPress={false} onClosePress={requestClose}>
    <View class={"flex-1 flex-row "+surface} onLayout={e=>{
      width.set(e.bounds.size.width);
      height.set(e.bounds.size.height);
      short.set(height()<=650);
      const small=width()<=840;
      if (small!==narrow()) { narrow.set(small); drawer.set(false); }
    }}>
      {sidebar() && <View testID="sidebar" style={narrow()?{width:rail(),position:"absolute",top:0,left:0,bottom:0,zIndex:10}:{width:rail()}}
        class={"bg-[#f7f7f8] dark:bg-[#17181a] px-3 border-r "+line}>
        <View class="flex-row items-center gap-[10px] pl-[9px] pr-[3px] h-16">
          <Brand/>
          <Text class={"font-semibold flex-1 "+ink} style={{fontFamily:font,fontSize:19,letterSpacing:-.65}}>Tcode</Text>
          <Btn id="collapse" icon="panel" size={18} compact label="收起侧栏" run={()=>showSidebar(false)}/>
        </View>
        <View class="gap-[3px] pt-[5px]">
          <Btn label="新建会话" icon="add" size={18} left text={"text-sm "+ink} active={fresh()} extra={sideBtn} hint="Ctrl J" run={newChat} disabled={!canNew()}/>
          {searching()?<View class={"flex-row h-[37px] px-2 rounded-lg items-center focus-within:ring-2 "+surface}>
            <Icon name="search"/>
            <Input testID="search" ref={node=>{searchField=node}} accessibilityLabel="搜索会话" placeholder="搜索当前项目"
              class={"flex-1 px-2 h-9 text-sm "+ink} value={query()} onChange={e=>query.set(e.value)} onSubmit={()=>{if(filtered().length)resume(filtered()[0].id)}}/>
            <Btn label="关闭搜索" compact icon="close" run={escape}/>
          </View>:<Btn label="搜索会话" icon="search" size={18} left text={"text-sm "+ink} extra={sideBtn} hint="Ctrl K" run={searchSessions}/>}
        </View>
        <View class="flex-row items-center justify-between mt-[22px] pl-[11px] pr-[5px] pb-[6px]">
          <Text class={"text-xs font-medium "+hint}>项目</Text>
          <Btn icon="plus" label="选择项目目录" compact extra="w-[26px] h-[26px]" run={()=>void act({kind:"pick"})} disabled={fixed()}/>
        </View>
        <Scroll class="flex-1">
          <View>
            {projects().map((project,index)=><View>
              <Btn id={"project-"+index} label={project.name} tip={project.path} left icon={project.path===state().project&&!folded()?"open":"folder"}
                size={18} extra="h-[39px] pl-[10px] gap-[9px] disabled:opacity-90" text={"text-sm font-medium "+ink}
                disabled={!project.available || (project.path!==state().project && fixed())}
                run={()=>project.path===state().project?folded.set(!folded()):void act({kind:"project",path:project.path})}/>
              {project.path===state().project && !folded() && <View class="mb-[5px]">
                {filtered().map(s=><View class={"flex-row items-center rounded-lg "+(s.id===state().session?selected:"")}>
                  <View class="flex-1 min-w-0">
                    <Btn label={s.title || "新会话"} tip={s.title} left disabled={fixed() && s.id!==state().session}
                      text={"text-[13px] "+(s.id===state().session?ink:muted)} extra="pl-[37px] pr-[6px] h-[34px] disabled:opacity-90"
                      run={()=>s.id===state().session?task():resume(s.id)}/>
                  </View>
                  {s.id===state().session && state().busy ? <View class="mr-[14px] w-[7px] h-[7px] rounded-full bg-[#e28a39]"/>:
                    !!s.mtime && <Text class={"pr-[10px] text-[11.5px] "+hint}>{sessionDate(s.mtime)}</Text>}
                </View>)}
                {!!filtered().length && <View class={"absolute left-[18px] top-[5px] bottom-[6px] border-l "+edge} style={{pointerEvents:"none"}}/>}
                {searching() && !filtered().length && <Text class={"px-2 py-1 text-xs "+muted}>当前项目无匹配会话</Text>}
              </View>}
            </View>)}
          </View>
        </Scroll>
        <View class={"pt-2 pb-3 border-t "+line}>
          <Btn label="设置" extra={sideBtn} icon="settings" size={18} left hint="Ctrl ," run={showOptions}/>
        </View>
      </View>}
      {narrow() && drawer() && <Button accessibilityLabel="关闭侧栏" onPress={()=>drawer.set(false)}
        class="absolute inset-0 bg-black/20" style={{zIndex:5}}/>}
      <View class="flex-1 min-w-0">
        <View testID="header" class={"flex-row items-center gap-[6px] h-[54px] "+(width()>1060?"pl-5 pr-[18px] ":tight()?"px-[9px] ":"px-[14px] ")+(fresh()?"":"border-b pb-px "+line)}>
          {!sidebar() && <Btn id="expand" icon="panel" compact label="展开侧栏" run={()=>showSidebar(true)}/>}
          <View class="flex-1 min-w-0 flex-row items-center gap-[5px]">
            {(fresh()||width()>1060) && !rename() && <View style={{maxWidth:narrow()?"60%":"45%"}}>
              <Btn label={activeProject()||"打开项目"} icon="folder" size={16} arrow tip={state().project || "选择项目目录"}
                text={"text-[13.5px] font-medium "+muted}
                run={()=>state().project?showSidebar(!sidebar()):void act({kind:"pick"})}/>
            </View>}
            {(fresh()||width()>1060) && !rename() && <Text class="text-[#dcdcde] dark:text-[#414249] mx-[3px]">/</Text>}
            {rename()?<View class="flex-1 flex-row gap-1">
              <Input testID="title" autoFocus class={"flex-1 "+field} value={title()} onChange={e=>title.set(e.value)} onSubmit={changeTitle}/>
              <Btn label="保存标题" disabled={!title().trim() || fixed()} icon="check" compact run={changeTitle}/>
            </View>:<View class="shrink min-w-0">
              <Btn id="rename" label={state().title||"新会话"} tip={(state().title||"新会话")+" · 重命名"} arrow={!fresh()} text={"text-sm font-semibold "+ink}
                disabled={fixed()||!state().ready} extra="px-[5px] disabled:opacity-100" run={changeTitle}/>
            </View>}
          </View>
          {!fresh() && <View class={"flex-row gap-px p-[3px] rounded-[10px] mr-[11px] "+soft}>
            {["对话","轨迹"].map((label,i)=><Btn label={label} active={trace()===!!i}
              extra={"w-[50px] h-7 "+(trace()===!!i?surface+" shadow-sm":"")} run={()=>switchTrace(!!i)}/>)}
          </View>}
          <View class="flex-row items-center gap-[3px]">
            <Button testID="engine" accessibilityLabel="切换后端" class={"flex-row h-8 items-center gap-2 rounded-lg px-[9px] "+hover}
              onPress={()=>engine.set(!engine())} disabled={!!view().target}>
              <View class={"w-[6px] h-[6px] rounded-full "+(!state().online?"bg-zinc-400":state().busy||!state().ready?"bg-[#e28a39]":"bg-[#25a575]")}/>
              <Text testID={"backend-"+view().active} style={{fontFamily:font}} class={"text-[13px] "+muted}>{view().active==="TypeScript" && tight()?"TS":view().active || view().target || "选择后端"}</Text>
              <Icon name="down" size={13}/>
            </Button>
            {!tight() && <View class={"h-[15px] border-l mx-[5px] "+line}/>}
            <Btn label="查看项目文件" icon="folder" size={18} compact run={openFiles} disabled={unavailable()}/>
            <Btn label="切换明暗主题" id="theme" icon={dark()?"sun":"moon"} size={18} compact run={toggleTheme}/>
          </View>
        </View>
        {engine() && <View testID="engines" class={"absolute right-[18px] top-[48px] w-[260px] p-[6px] border rounded-[14px] shadow-lg "+surface+" "+line} style={{zIndex:4}}>
          {(["TypeScript","Go"] as Backend[]).map(b=><Btn id={"choose-"+b} label={b} left active={view().active===b}
            icon={b===view().active?"check":"terminal"} run={()=>{engine.set(false);choose(b)}} disabled={fixed() && !view().failed}/>)}
          {!!busyReason() && view().active && <Text class={"px-2 py-2 text-xs "+warning}>{busyReason()}</Text>}
          {(state().busy || !!pending().length) && <Btn label="返回任务" icon="back" run={task}/>}
        </View>}
        {diagnostics() && <Scroll class={(short()?"max-h-12 ":"max-h-36 ")+soft}>
          <View class="px-5 py-2 gap-1">
            {!!(state().input||state().output) && <Text class={"text-sm "+ink}>{"输入 "+state().input+" · 输出 "+state().output}</Text>}
            <Text class={"text-xs "+muted}>非活动后端的自动化调度暂停 · 配置与会话独立</Text>
            <View selectable><Text class={"text-xs "+muted}>{state().project || "尚未选择项目"}</Text></View>
          </View>
        </Scroll>}
        {view().target && <View class={"px-5 py-2 flex-row items-center "+soft}>
          <Text class={"flex-1 text-sm "+muted}>{(view().active?
            (view().preparing?"正在确认空闲":"任务仍在处理，可等待结束或停止任务")+" → ":"正在启动 ")+view().target}</Text>
          {!!view().active && <Btn label="取消切换" run={host.cancel}/>}
        </View>}
        {confirm() && <View class={"p-3 gap-2 "+soft}>
          <Text class={warning}>仍有任务或请求正在处理。退出会中断执行，确定退出？</Text>
          <View class="flex-row gap-2"><Btn label="继续工作" primary run={()=>confirm.set(false)}/><Btn label="退出并停止" run={close}/></View>
        </View>}
        {!modal() && !!view().error && <Text class="px-6 py-2 text-red-700 dark:text-red-300">{view().error}</Text>}
        {storageError() && <Text class={"px-6 py-2 "+warning}>无法保存或读取后端偏好</Text>}
        {!!state().warning && <Text class={"px-6 py-2 "+warning}>{state().warning}</Text>}
        {!!view().failed && <Btn label="重试启动" run={()=>choose(view().failed!)}/>}
        {view().active && !state().online && <Text class={"px-6 py-2 "+warning}>正在重连。恢复后请先核对会话和队列，避免重复提交。</Text>}

        {!!notice() && <View class={"flex-row items-center px-5 "+soft}>
          <Text class={"flex-1 text-[13px] "+ink}>{notice()}</Text>
          <Btn compact icon="close" label="关闭提示" run={()=>notice.set("")}/>
        </View>}
        <View class={"flex-1 self-center w-full "+(tight()?"px-4 ":"px-8 ")} style={{maxWidth:tight()?736:768}}>
          {fresh() && <View style={{flexGrow:.86,flexBasis:20}}/>}
          {fresh() && <View class="items-center">
            <Mascot small={short()}/>
            <Text testID="greeting" class={"text-center font-semibold "+ink} style={{fontFamily:font,letterSpacing:-.7,
              fontSize:short()?24:29,lineHeight:short()?34:41,marginTop:short()?8:14,marginBottom:short()?16:29}}>今天想写点什么？</Text>
          </View>}
          {!fresh() && <View class="flex-1">
            <List testID="history" ref={node=>{list=node}} each={entries()} class="flex-1" initialScrollAtEnd
              style={{visibility:trace()?"hidden":"visible"}} contentClass="pt-6 pb-[10px]"
              scrollbar={{mode:"scrolling",vertical:{class:"w-1",thumbClass:"rounded-full bg-zinc-400/60"}}}
              keyExtractor={(_,i)=>String(i)} estimatedItemSize={70}
              maintainVisibleContentPosition={{autoscrollToBottomThreshold:40}}
              onScroll={e=>away.set(e.contentSize.height-e.size.height-e.offset.y>40)}>
              {(item,index)=><Message row={item()} model={state().model.name} size={chatSize()} plan={!!state().plan}
                files={openFiles} reply={item().preview && entries()[index()-1]?.role==="助手"?entries()[index()-1].text:undefined}
                answer={answer} disabled={unavailable()} trace={()=>switchTrace(true)} notify={s=>notice.set(s)}/>}
            </List>
            {!trace() && (away() || !!pending().length && entries().length>6) && <View class={"absolute bottom-2 self-center rounded-xl border shadow-sm "+surface+" "+line}>
              <Btn label={pending().length?"返回审批":"回到底部"} icon="down" run={()=>list?.scrollToEnd()}/>
            </View>}
          </View>}
          <View class={fresh()?"":"pt-2"} style={{visibility:trace()?"hidden":"visible"}}>
            {!!state().queued && <View class="flex-row items-center gap-3">
              <Text class={"flex-1 text-sm "+muted} style={{numberOfLines:1}}>{"待执行 · "+state().queued?.text}</Text>
              <Btn label="取消排队" disabled={unavailable()} run={async()=>{
                const q=state().queued;
                if(q && await act({kind:"cancel",id:q.id}) && !draft()) draft.set(q.text);
              }}/>
            </View>}
            <View testID="composer" class={"pt-[15px] px-[13px] pb-3 border rounded-[20px] focus-within:border-[#a3a3a7] "+edge+" "+surface}
              style={{boxShadow:dark()?"0 9px 30px -8px #00000044, 0 2px 6px #00000022":"0 10px 30px -10px #1c202c16, 0 2px 5px #1c202c08, 0 1px 1px #1c202c03"}}>
              <Input testID="draft" ref={node=>{draftField=node}} disabled={!view().active}
                accessibilityLabel="输入消息" class={"px-[6px] pb-2 "+ink}
                style={{fontSize:chatSize(),lineHeight:chatSize()*1.65,fontFamily:font,placeholderColor:dark()?"#9b9ca5":"#787a82",
                  height:Math.max(fresh()?short()?64:85:short()?38:60,Math.min(short()?76:152,inputHeight()))}}
                placeholder={state().busy?"输入下一条任务，可排队一条":fresh()?"描述任务，@ 引用文件，/ 查看命令":"继续描述你的想法…"}
                value={draft()} multiline submitBehavior={ctrlEnter()?"newline":"submit"}
                onContentSizeChange={e=>inputHeight.set(Math.ceil(e.size.height))}
                onCompositionChange={e=>{
                  composing=e.composing;
                  if (!composing) compositionEnd=Date.now();
                }}
                onChange={e=>draft.set(e.value)}
                onSubmit={()=>{if (Date.now()-compositionEnd>40) void submit()}}/>
              <View class="flex-row h-[34px] gap-[3px] items-center">
                <Btn icon="plus" size={21} label="引用项目文件" compact run={openFiles} disabled={unavailable()}/>
                <View class={"h-[14px] border-l mx-[3px] "+line}/>
                {state().yolo!=null && <Btn icon={state().plan?"book":"shield"} size={16} label={mode()} arrow
                  disabled={fixed()} run={()=>permissions.set(!permissions())}/>}
                <View class="flex-1 min-w-0 items-end">
                  <Btn label={state().model.name || "设置模型"} tip="模型设置" disabled={fixed()} icon="box" size={16} arrow run={openSettings}/>
                </View>
                {state().busy && <Btn id="stop" label="停止" icon="stop" compact primary extra="h-[34px] w-[34px] rounded-full" disabled={unavailable()} run={()=>void stopTask()}/>}
                {(!state().busy || !!draft()) && <Button testID="send" accessibilityLabel={state().busy?"排队":"发送"} disabled={!allowed()}
                  class={"w-[34px] h-[34px] ml-[5px] rounded-full items-center justify-center focus-visible:ring-2 "+(allowed()?"bg-[#242427] dark:bg-[#f3f3f4] hover:opacity-80":selected)}
                  onPress={()=>void submit()}><Icon name={state().busy?"clock":"send"} size={20} tone={allowed()?"inverse":"dim"}/></Button>}
              </View>
            </View>
            {(permissions() || command() && !!commands().length || /(^|\s)@[^\s]*$/.test(draft())) &&
              <View class={"absolute left-2 bottom-[55px] rounded-xl border shadow-lg w-[330px] p-2 "+line+" "+surface} style={{zIndex:3}}>
                {permissions()?<View class="gap-1">
                  {state().commands.some(c=>c.name==="plan") && <Btn icon="book" left label={state().plan?"退出只读规划":"只读规划"}
                    run={()=>{permissions.set(false);void act({kind:"command",line:"/plan"})}}/>}
                  {!state().plan && <Btn left icon="shield" label={state().yolo?"恢复逐次审批":"保留逐次审批"}
                    run={()=>{permissions.set(false);if(state().yolo)void act({kind:"yolo",value:false})}}/>}
                  {!state().plan && !state().yolo && <View class="gap-1">
                    <Text class={"px-2 text-xs "+warning}>全部免审批会放行后续文件修改和命令，仅用于可信项目。</Text>
                    <Btn left label="确认全部免审批" run={()=>{permissions.set(false);void act({kind:"yolo",value:true})}}/>
                  </View>}
                </View>:command()?<Scroll class="max-h-36">
                  {commands().map(c=><Btn label={"/"+c.name} hint={c.description} left run={()=>{draft.set("/"+c.name+" ");draftField?.focus()}}/>)}
                </Scroll>:<Btn icon="file" label="选择变更文件，或直接输入相对路径" run={openFiles}/>}
              </View>}
          </View>
          {tabSeen() && <View class={"absolute inset-y-0 "+(tight()?"inset-x-4 ":"inset-x-8 ")+surface} style={{visibility:trace()?"visible":"hidden"}}>
            <List testID="trajectory" each={timeline()} class="flex-1"
              contentClass="pt-[29px] pb-3"
              header={<View class="flex-row h-[55px] justify-between">
                <Text class={"text-xl font-semibold pt-[2px] "+ink} style={{fontFamily:font}}>执行轨迹</Text>
                <Text class={"text-xs pt-2 "+hint}>{timeline().length+" 个事件"}</Text>
              </View>}
              keyExtractor={(_,i)=>String(i)} estimatedItemSize={100} initialScrollAtEnd
              maintainVisibleContentPosition={{autoscrollToBottomThreshold:40}}>
              {(item,index)=><Trace row={item().row} index={index()} locate={()=>{
                const at=item().index;
                switchTrace(false);
                list?.scrollToIndex({index:at,viewPosition:.5});
              }}/>}
            </List>
            <View class="h-[60px] items-center pt-[9px]">
            <Btn label={pending().length?"返回对话处理审批":"返回对话"} icon="back" size={15} text={"text-[13px] "+ink} extra={"h-9 px-[10px] border "+edge} run={()=>switchTrace(false)}/>
          </View>
          </View>}
          {fresh() && <View class="items-center pb-[5px]">
            <View class="flex-row gap-[10px] justify-center mt-[19px] flex-wrap">
              {quick.map(([icon,tone,label,q])=><Btn label={label} icon={icon} tone={tone} size={16} tip={q} text={"text-[13px] "+ink}
                extra={"w-[105px] h-9 rounded-full border "+line} run={()=>preset(q)}/>)}
            </View>
            {!!recent() && <View class={short()?"mt-[14px]":"mt-[38px]"}>
              <Button testID="continue" accessibilityLabel={"继续上次任务 "+recent()!.title} disabled={fixed()}
                tooltip={<Tooltip class="bg-zinc-800 rounded-lg px-3 py-1 max-w-96"><Text class="text-xs text-white">{recent()!.title}</Text></Tooltip>}
                class={"h-[34px] px-[10px] flex-row items-center gap-[10px] rounded-lg disabled:opacity-50 "+hover}
                onPress={()=>resume(recent()!.id)}>
                <Icon name="history" size={15}/>
                <Text class={"text-[12.5px] "+hint}>继续上次任务</Text>
                <Text style={{fontFamily:font,numberOfLines:1}} class="shrink text-[13px] text-[#424348] dark:text-[#dcdce0]">{recent()!.title}</Text>
                {!!recent()!.mtime && <Text class={"rounded-md min-w-[48px] text-center px-[7px] py-[2px] text-[11.5px] "+soft+" "+muted}>{sessionDate(recent()!.mtime!)}</Text>}
                <Icon name="next" size={14}/>
              </Button>
            </View>}
          </View>}
          {fresh() && <View style={{flexGrow:1.14,flexBasis:20}}/>}
        </View>
        <View testID="footer" class={"flex-row items-center justify-between px-[23px] "+(short()?"h-[30px]":"h-[38px]")}>
          <View class="shrink min-w-0">
            <Btn icon="folder" size={14} label={activeProject() || "打开项目"} tip={state().project || "选择项目目录"}
              text={"text-xs "+hint} disabled={fixed()} run={()=>state().project?openFiles():void act({kind:"pick"})}/>
          </View>
          <Btn id="info" icon="info" size={14} label={status()} text={"text-xs "+(state().busy || !state().ready?warning:hint)}
            run={()=>!state().project && !fixed()?void act({kind:"pick"}):!state().ready && !fixed()?openSettings():diagnostics.set(!diagnostics())}/>
        </View>
      </View>
      {modal() && <View class="absolute inset-0 items-center justify-center" style={{zIndex:15,backgroundColor:dark()?"#00000077":"#10121640",backdropFilter:dark()?undefined:"blur(3px)"}}>
        <View class={"rounded-[19px] border px-[22px] pt-[19px] pb-[21px] w-full "+line+" "+surface}
          style={{maxWidth:settings()||files()?Math.min(width()-40,620):460,maxHeight:height()*.86,boxShadow:"0 14px 48px -9px #0e152126, 0 2px 10px #0e15210c"}}>
          <View class="flex-row items-center mb-[14px]">
            <Text class={"flex-1 font-semibold text-[17px] "+ink}>{files()?"项目文件":settings()?"模型设置":"设置"}</Text>
            <Btn icon="close" compact label="关闭" run={escape}/>
          </View>
          {!!view().error && <Text class="text-red-700 dark:text-red-300 py-2">{view().error}</Text>}
          {files()?<Scroll class="shrink">
            <View class="gap-2">
              <Text class={"text-[13px] "+muted}>列出 Git 变更。其他文件可在消息中输入 @相对路径，请模型调用 read 读取。</Text>
              {!state().tools.includes("read") && <Text class={warning}>后端未提供 read 工具，无法读取文件。</Text>}
              <Btn label="刷新变更" left icon="redo" disabled={unavailable()} run={openFiles}/>
              {state().changes?.error && <Text class={warning}>{state().changes?.error}</Text>}
              {!state().changes?.error && state().changes?.files.length===0 && <Text class={muted}>没有 Git 变更</Text>}
              {state().changes?.truncated && <Text class={warning}>变更过多，后端仅返回部分文件。</Text>}
              {state().changes?.files.map(f=><View class={"border-t py-2 gap-1 "+line}>
                <View class="flex-row items-center">
                  <View class="flex-1 min-w-0">
                    <Btn label={f.path} tip={f.path} icon="file" left disabled={f.deleted||!state().tools.includes("read")} run={()=>reference(f.path)}/>
                  </View>
                  {f.revertable && <Btn label={revert()===f.path?"确认撤销":"撤销"} icon="redo" disabled={fixed()||!!state().plan}
                    run={async()=>{
                      if(revert()!==f.path) {revert.set(f.path);return}
                      if(await act({kind:"revert",path:f.path})) {revert.set("");files.set(false);notice.set("已撤销 "+f.path)}
                    }}/>}
                </View>
                {revert()===f.path && <Text class={warning}>将恢复此文件的写前快照。再次点击确认。</Text>}
                {!f.revertable && <Text class={"text-xs "+muted}>没有可撤销的本轮快照</Text>}
              </View>)}
              <Btn label="运行测试" icon="play" disabled={fixed()||!state().ready||!!state().plan||!state().tools.includes("bash")}
                run={()=>{files.set(false);preset("请确认当前项目的测试命令并运行相关测试，报告实际输出。")}}/>
              {(state().plan || !state().tools.includes("bash")) && <Text class={warning}>{state().plan?"只读规划中不能撤销或运行命令":"当前模型没有命令工具"}</Text>}
            </View>
          </Scroll>:settings()?<Scroll class="shrink">
            <View class="gap-3 pb-1">
            <Text class={"font-semibold text-lg "+ink}>当前模型</Text>
            {state().profiles.map(profile=>
              <Btn label={profile.name+" · "+profile.model} left active={state().profile===profile.id}
                disabled={fixed() || !profile.hasApiKey || profile.id===state().profile}
                run={async()=>{ if (await act({kind:"profile",id:profile.id})) leaveSettings(); }}/>)}
            <Text class={muted}>服务端点</Text>
            <Input testID="endpoint" class={field} value={endpoint()} placeholder="https://…/v1" onChange={e=>endpoint.set(e.value)}/>
            <Text class={muted}>模型名称</Text>
            <Input testID="model" class={field} value={model()} onChange={e=>model.set(e.value)}/>
            <View class="flex-row gap-2">{["auto","openai","anthropic"].map(v=>
              <Btn label={v==="auto"?"自动识别":v} primary={protocol()===v} run={()=>protocol.set(v)}/>)}</View>
            <Text class={muted}>上下文上限</Text>
            <Input testID="limit" class={field} value={limit()} onChange={e=>limit.set(e.value)}/>
            <Text class={muted}>密钥 · 更换端点须重新填写</Text>
            <Text class={"text-sm "+warning}>Windows 默认使用当前用户的 DPAPI 保护新密钥。旧配置或显式关闭保护时仍可能保留明文。</Text>
            <Input testID="key" masked autoComplete="off" class={field} value={key()} onChange={e=>key.set(e.value)}
              placeholder={state().hasKey?"已保存，留空沿用":"输入 API Key"}/>
            <View class="flex-row gap-2"><Btn label="保存配置" primary disabled={fixed()} run={()=>void save()}/>
              <Btn label="取消" run={leaveSettings}/></View>

            </View>
          </Scroll>:<Scroll class="shrink">
            <View class={"flex-row items-center border-t h-[60px] "+line}>
              <Text class={"flex-1 text-sm "+ink}>外观</Text>
              <SettingSelect label="外观" values={["浅色","深色"]} value={dark()?"深色":"浅色"} width={66} choose={v=>setColorScheme(v==="深色"?"dark":"light")}/>
            </View>
            <View class={"flex-row items-center border-t h-[60px] "+line}>
              <Text class={"flex-1 text-sm "+ink}>对话字号</Text>
              <SettingSelect label="对话字号" values={["14 px","15 px","16 px","17 px"]} value={chatSize()+" px"} width={71} choose={v=>chatSize.set(parseInt(v,10))}/>
            </View>
            <View class={"flex-row items-center border-t h-[70px] "+line}>
              <View class="flex-1">
                <Text class={"text-sm "+ink}>发送快捷键</Text>
                <Text class={"text-xs mt-[3px] "+hint}>Shift + Enter 换行</Text>
              </View>
              <SettingSelect label="发送快捷键" values={["Enter","Ctrl + Enter"]} value={ctrlEnter()?"Ctrl + Enter":"Enter"} width={106} choose={v=>ctrlEnter.set(v==="Ctrl + Enter")}/>
            </View>
            <View class={"flex-row items-center border-t h-[70px] "+line}>
              <View class="flex-1 min-w-0">
                <Text class={"text-sm "+ink}>模型</Text>
                <Text class={"text-xs "+hint} style={{numberOfLines:1}}>{state().model.name || "模型未配置"}</Text>
              </View>
              <Btn label="模型设置" icon="box" extra={"border "+edge} disabled={fixed()} run={openSettings}/>
            </View>
            <View class={"flex-row items-center border-t h-[70px] "+line}>
              <View class="flex-1">
                <Text class={"text-sm "+ink}>执行权限</Text>
                <Text class={"text-xs "+hint}>{fixed()?"任务结束后可修改":"下次发送生效"}</Text>
              </View>
              <Btn label={mode()} icon="shield" extra={"border "+edge} disabled={fixed()} run={()=>{options.set(false);trace.set(false);permissions.set(true)}}/>
            </View>
            <View class={"flex-row items-center border-t h-[72px] "+line}>
              <View class="flex-1 min-w-0">
                <Text class={"text-sm "+ink}>工作目录</Text>
                <Text class={"text-xs "+hint} style={{numberOfLines:1}}>{activeProject() || "尚未选择项目"}</Text>
              </View>
              <Btn label="选择项目" extra={"border "+edge} disabled={fixed()} run={()=>{options.set(false);void act({kind:"pick"})}}/>
            </View>
          </Scroll>}
        </View>
      </View>}
    </View>
  </Window>;
}
