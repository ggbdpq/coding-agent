import { cleanup, computed, effect, keymap, List, Scroll, setColorScheme, signal, Storage, Text, View, type InputRef, type ListRef, type ScrollRef } from "nsh";
import { Button, Dialog, Input, Menu, MenuItem, Select, Tooltip } from "nsh/base";
import { Application, titleBar, Window } from "nsh/desktop";
import { backends, type Launcher, type Prompt, type State } from "./runtime";
import { controller, empty } from "./switch";
import { Brand, Btn, Icon, ThemePreview, dark, edge, font, hint, hover, ink, line, mac, muted, os, selected, shortcut, soft, surface } from "./Studio";
import { conversation, Message, Trace, trajectory } from "./Conversation";
import { appearance, defaults, field, groups, quick, readPreferences, selectItem, selectPopup,
  Filter, Personal, Projects, Sessions, SettingRow, PreferenceRows, findSettings, Tools, Usage, type Page } from "./Settings";

const warning="text-amber-800 dark:text-amber-300";
const prefKey="workbench.preferences.v1";

function sessionDate(ms:number) {
  const now=new Date(), then=new Date(ms);
  const day=(d:Date)=>Date.UTC(d.getFullYear(),d.getMonth(),d.getDate())/86400000;
  const age=day(now)-day(then);
  if (age===0) return "今天";
  if (age===1) return "昨天";
  if (age>1 && age<7) return "周"+"日一二三四五六"[then.getDay()];
  return (then.getMonth()+1)+"/"+then.getDate();
}

export function Workbench(props:{start:Launcher}) {
  const view = signal(empty()), draft = signal(""), storageError = signal(false);
  const state = computed(()=>view().state);
  const confirm = signal(false), rename = signal(false);

  const endpoint = signal(""), model = signal(""), protocol = signal("auto"), limit = signal(""), key = signal("");
  const folder=signal<string|null>(null);
  const editing=signal<{workspace:string; id:string} | null>(null), archivesOpen=signal(false);
  const title = signal(""), away = signal(false);
  const narrow=signal(false), short=signal(false), collapsed=signal(false), drawer=signal(false), query=signal("");
  const sidebar=computed(()=>narrow()?drawer():!collapsed());
  const trace=signal(false), diagnostics=signal(false), permissions=signal(false);
  const draftFocused=signal(false), inputHeight=signal(0), width=signal(1100), height=signal(780);
  const searching=signal(false), projectsFolded=signal(false), sessionsFolded=signal(true);
  const expanded=signal(new Set<string>()), pinExpanded=signal<boolean | null>(null);
  const files=signal(false), page=signal<Page|null>(null);
  const notice=signal(""), revert=signal("");
  const prefs=signal(defaults);
  const chatWidth=computed(()=>prefs().wide?1008:768);
  const tight=computed(()=>width()<=680);
  const linux=os==="linux";
  const rail=computed(()=>{
    if (narrow()) return linux?272:250;
    return Math.max(linux?248:222,Math.min(linux?280:258,Math.round(width()*.21)));
  });
  // 原生红绿灯留在标题栏；抽屉和收起后的工具栏也必须避开它们。
  const controls=computed(()=>mac?(titleBar().left || 80):0);
  const tabSeen=signal(false);
  let draftField:InputRef | undefined, searchField:InputRef | undefined;
  let list:ListRef | undefined, composing = false, compositionEnd = -Infinity;
  const unavailable = computed(()=>!state().online || view().writing || view().preparing);
  const fixed = computed(()=>unavailable() || state().busy || !!state().pending.length || !!state().queued || !!view().target);
  const isBlank=(s:State)=>!s.rows.length && !s.pending.length && !s.busy;
  const fresh=computed(()=>isBlank(state()));
  const breadcrumb=computed(()=>!fresh() && !rename() && width()-(sidebar()?rail():0)>=800);
  const entries=computed(()=>conversation(state()));
  // 只记录用户反转过的工具行；切换会话或展开偏好后重新采用默认值。
  const toolOverrides=signal(new Set<number>());
  function toggleTool(source:number) {
    const open=new Set(toolOverrides());
    if (open.has(source)) open.delete(source);
    else open.add(source);
    toolOverrides.set(open);
  }
  const timeline=computed(()=>tabSeen()?trajectory(entries(),state().marks):[]);
  const pending = computed(()=>state().pending);
  const projects = computed(()=>state().projects);
  const sessions = computed(()=>state().sessions);
  const drafts = new Map<string,string>();
  let activeSession = "";

  const host = controller(props.start,next=>{
    const session = next.active ? JSON.stringify([next.active,next.state.project,next.state.session]) : "";
    const changed = session !== activeSession;
    if (view().active!==next.active) {
      expanded.set(new Set());
      pinExpanded.set(null);
    }
    if (changed) {
      // 后端重启会为未发送过的新会话重新分配 ID。仅跨后端交接时按项目暂存这份草稿。
      const saveKey=!next.active && fresh()?JSON.stringify([view().active,state().project]):activeSession;
      if (activeSession && draft()) drafts.set(saveKey,draft());
      else drafts.delete(saveKey);
      const loadKey=!activeSession && isBlank(next.state)?JSON.stringify([next.active,next.state.project]):session;
      draft.set(drafts.get(loadKey) ?? drafts.get(session) ?? "");
      drafts.delete(loadKey);
      activeSession = session;
      rename.set(false);
      editing.set(null);
      tabSeen.set(false);
      toolOverrides.set(new Set());
      notice.set("");
      if (next.state.project) expanded.set(new Set(expanded()).add(next.state.project));
      files.set(false);
      closeSearch();
      revert.set("");
      inputHeight.set(0);
      composing=false;
      title.set("");
      away.set(false);
      trace.set(false);
      drawer.set(false);
      permissions.set(false);
    }
    if (next.state.busy || !next.state.online || next.target) permissions.set(false);
    if (!next.active) {
      page.set(null);
      folder.set(null);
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
  // 模型和密钥由各后端管理。客户端只在用户更改偏好时写入白名单字段。
  void Storage.getItem(prefKey).then(raw=>{
    if (prefs()!==defaults) return;
    const saved=readPreferences(raw);
    prefs.set(saved);
    collapsed.set(saved.startCollapsed);
    if (raw) setColorScheme(saved.theme);
  },()=>storageError.set(true));
  void Storage.getItem("backend").then(last=>choose(backends.find(b=>b===last) ?? "TypeScript"),
    ()=>{ storageError.set(true); choose("TypeScript"); });
  function updatePrefs(patch:Partial<typeof defaults>) {
    const next={...prefs(),...patch};
    if (next.expandTools!==prefs().expandTools) toolOverrides.set(new Set());
    prefs.set(next);
    if (patch.theme) setColorScheme(next.theme);
    void Storage.setItem(prefKey,JSON.stringify(next)).catch(()=>storageError.set(true));
  }
  function answer(p:Prompt,choice:"deny"|"allow"|"scoped"|"always") {
    if (pending().includes(p)) void act({kind:"answer",id:p.id,choice});
  }

  const command=computed(()=>draft().trim().startsWith("/"));
  const allowed=computed(()=>!unavailable() && !view().target && !!draft().trim() &&
    (command()?!fixed():state().ready && (!state().busy || state().canQueue)));
  const commands=computed(()=>state().commands.filter(c=>("/"+c.name).startsWith(draft().trim())));
  async function submit() {
    if (!allowed() || composing || modal() || confirm()) return;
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
  function insertMessage(text:string) {
    if (composing) return;
    draft.set(draft() ? draft()+"\n"+text : text);
    draftField?.focus();
  }
  function preset(text:string,draftOnly=false) {
    if (composing) return;
    const old=draft();
    draft.set(old?old+"\n"+text:text);
    if (!draftOnly && !old && allowed()) void submit();
    else draftField?.focus();
  }
  function openFiles() {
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
    drawer.set(false);
    switchTrace(false);
    list?.scrollToEnd();
  }
  const mode=computed(()=>state().plan?"只读规划":state().yolo?"全部免审批":"逐次审批");
  function toggleTheme() { updatePrefs({theme:dark()?"light":"dark"}); }
  const prefSearch=signal(""), changedOnly=signal(false);
  function clearFind() { prefSearch.set(""); changedOnly.set(false); }
  function showOptions() { if (!modal()) selectPage("通用"); }
  function openSettings() { selectPage("模型设置"); }
  function selectPage(name:Page) {
    clearFind();
    if (page()===name) return;
    drawer.set(false);
    permissions.set(false);
    key.set("");
    page.set(name);
    if (name!=="模型设置") return;
    const m = state().model;
    endpoint.set(m.endpoint);
    model.set(m.name);
    protocol.set(m.protocol);
    limit.set(String(m.limit));
  }
  async function save() {
    const value = key();
    key.set("");
    if (await act({kind:"model",key:value,model:{endpoint:endpoint().trim(),name:model().trim(),protocol:protocol(),limit:Number(limit())}}))
      leaveSettings();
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
  // 固定项在导航中只出现一次；搜索仍覆盖整个当前项目。
  const filtered = computed(()=>sessions().filter(s=>!s.archived && (searching() || !s.pinned) &&
    (s.id!==state().session || !fresh()) && (s.title || "新会话").toLowerCase().includes(search())));
  const marked=computed(()=>projects().flatMap(p=>
    (p.path===state().project?sessions():p.sessions??[]).filter(s=>s.pinned || s.archived)
      .map(s=>({...s,path:p.path,project:p.name}))));
  const archived=computed(()=>marked().filter(s=>s.archived));
  const pinned=computed(()=>marked().filter(s=>s.pinned && !s.archived).sort((a,b)=>(b.mtime??0)-(a.mtime??0)));
  const pinsOpen=computed(()=>pinExpanded()??(pinned().length>0));
  const activeProject = computed(()=>projects().find(p=>p.path===state().project)?.name);
  const modal=computed(()=>folder()!==null || !!editing() || !!page() || files());
  const pipeBackend=computed(()=>["Python","Rust","C#"].includes(view().active ?? ""));
  const canEdit=computed(()=>!fixed() && (state().ready || (pipeBackend() && !!state().project)));
  const canNew = computed(()=>canEdit() && !modal());

  function pickProject() {
    if (pipeBackend()) folder.set(state().project);
    else void act({kind:"pick"});
  }
  async function openFolder() {
    const path=folder()?.trim();
    if (path && !fixed() && await act({kind:"project",path})) folder.set(null);
  }
  function ProjectPicker() {
    return <View class="max-w-full items-center">
      {!projects().length ?
        <Btn id="project-picker" label="选择项目" icon="folder" disabled={fixed()} run={pickProject}/>:
        <Select testID="project-picker" accessibilityLabel="切换项目" disabled={fixed()}
          value={state().project || null}
          items={[...projects().map(p=>({value:p.path,title:p.name,disabled:!p.available})),{value:"pick",title:"打开其他目录…"}]}
          popupClass={selectPopup}
          itemClass={selectItem}
          trigger={<View class={"h-8 max-w-[300px] px-2 rounded-lg flex-row gap-[6px] items-center "+hover}>
            <Icon name="folder" size={16}/>
            <Text class={"shrink "+(fresh()?"text-[15px] ":"text-[13px] ")+muted} style={{fontFamily:font,numberOfLines:1}}>{activeProject()||"选择项目"}</Text>
            <Icon name="down" size={14}/>
          </View>}
          onChange={({value})=>{
            if (!value || fixed() || value===state().project) return;
            if (value==="pick") pickProject(); else void act({kind:"project",path:value});
          }}/>}
    </View>;
  }

  function showSidebar(visible:boolean) {
    if (!visible) closeSearch();
    if (narrow()) drawer.set(visible);
    else collapsed.set(!visible);
  }
  function leaveSettings() {
    key.set("");
    page.set(null);
  }
  function newChat() { void startChat(state().project); }
  async function startChat(path:string) {
    if (!canNew()) return;
    if (path!==state().project && !await act({kind:"project",path})) return;
    if (path===state().project && canNew() && await act({kind:"new"})) draftField?.focus();
  }
  function changeTitle() {
    if (!canEdit() || (rename() && !title().trim())) return;
    if (!rename()) { title.set(state().title); rename.set(true); }
    else void act({kind:"rename",title:title(),id:state().session}).then(ok=>{if (ok) rename.set(false)});
  }

  async function saveTitle() {
    const target=editing();
    if (target && canEdit() && title().trim() && await act({kind:"rename",...target,title:title().trim()})) editing.set(null);
  }
  async function pin(workspace:string,id:string,value:boolean) {
    if (!canEdit() || !await act({kind:"pin",workspace,id,pinned:value})) return;
    if (value || !pinned().length) pinExpanded.set(null);
  }
  function archive(workspace:string,id:string,archived:boolean) {
    if (canEdit()) void act({kind:"archive",workspace,id,archived});
  }
  const recent=computed(()=>sessions().find(s=>!s.archived && s.id!==state().session && s.label!==""));
  function closeSearch() {
    searching.set(false);
    query.set("");
  }
  function resume(id:string, path=state().project) {
    const current=path===state().project && id===state().session;
    if (!current && fixed()) return;
    if (searching()) dismissSearch();
    if (current) return task();
    drawer.set(false);
    void act({kind:"select",id,workspace:path===state().project?undefined:path});
  }
  // 只展开导航树。选择具体会话时才由 resume 切换工作区。
  function toggleProject(path:string) {
    const open=new Set(expanded());
    if (open.has(path)) open.delete(path);
    else open.add(path);
    expanded.set(open);
  }
  let restoreSidebar=false;
  function dismissSearch() {
    if (restoreSidebar) showSidebar(false);
    else closeSearch();
    if (!drawer() && !trace()) draftField?.focus();
  }
  function searchSessions() {
    if (modal()) return;
    if (!searching()) restoreSidebar=!sidebar();
    showSidebar(true);
    searching.set(true);
    setTimeout(()=>{
      searchField?.focus();
      searchField?.setSelection(0,query().length);
    },0);
  }
  const busyReason=computed(()=>pending().length?"请先处理待审批的操作":state().queued?"任务已排队，请先取消或等待完成":
    state().busy?"任务运行中，请先停止或等待完成":!state().online?"后端离线，正在重连":view().writing?"请求正在处理":"");
  function escape() {
    if (composing) return;
    if (confirm()) confirm.set(false);
    else if (folder()!==null) folder.set(null);
    else if (editing()) editing.set(null);
    else if (files()) files.set(false);
    else if (page() && (prefSearch() || changedOnly())) clearFind();
    else if (page()) leaveSettings();
    else if (permissions()) permissions.set(false);
    else if (rename()) rename.set(false);
    else if (searching()) dismissSearch();
    else if (diagnostics()) diagnostics.set(false);
    else if (drawer()) drawer.set(false);
    else if (notice()) notice.set("");
    else draftField?.focus();
  }
  // 设置、搜索和侧栏改名都允许在原生输入框内按 Esc 取消。
  effect(()=>keymap.bind("escape",escape,{when:editing() || page() || (searching() && sidebar() && !modal() && !rename())?"always":undefined}));
  cleanup(keymap.bind({
    "mod+n":newChat,"mod+j":newChat,"mod+,":showOptions,
    "mod+k":searchSessions,"mod+b":()=>{if(!modal())showSidebar(!sidebar())},
  }));
  // 多行框默认吞掉组合回车。只有消息输入框允许用它发送，搜索或改名时不提交草稿。
  effect(()=>draftFocused()?keymap.bind("mod+enter",()=>{
    if (Date.now()-compositionEnd>40 && !trace()) void submit();
  },{when:"always"}):undefined);
  const status=computed(()=>!view().active?state().status:!state().online?"离线 · 正在重连":
    pending().length?"待审批":state().busy?"运行中":!state().project?"请选择项目":
      pipeBackend() && state().model.name && !state().hasKey?"请重新填写密钥":!state().ready?"模型未配置":"已连接");
  const sideBtn=(linux?"h-9 ":"h-[34px] ")+"px-[10px] gap-[9px]";
  const groupTitle="text-xs font-medium "+muted;

  const menuItem="flex-row items-center gap-[10px] px-[10px] h-[34px] rounded-[7px] focus:bg-zinc-100 dark:focus:bg-zinc-700 "+hover;
  function Thread(p:{path:string; project?:string; item:State["sessions"][number]; active:boolean; index:number}) {
    const over=signal(false), focus=signal(false), menu=signal(false);
    const label=p.item.title || "新会话";
    const height=p.project?"h-11 ":linux?"h-9 ":"h-8 ";
    return <View class={height+"flex-row items-center rounded-lg pr-1 "+(p.active?selected:menu()?soft:hover)}
      onMouseEnter={()=>over.set(true)} onMouseLeave={()=>over.set(false)}
      onFocusIn={()=>focus.set(!over())} onFocusOut={()=>focus.set(false)}>
      <Button accessibilityLabel={p.project?label+" · "+p.project:label} accessibilityState={{selected:p.active}}
        class={height+"flex-1 min-w-0 pl-[10px] rounded-lg justify-center focus-visible:ring-2"}
        tooltip={<Tooltip class="bg-zinc-800 rounded-lg px-3 py-1 max-w-96"><Text class="text-xs text-white">{p.project?label+" · "+p.path:label}</Text></Tooltip>}
        disabled={fixed() && !p.active} onPress={()=>resume(p.item.id,p.path)}>
        <Text class={"text-[13px] "+(p.active?"font-medium ":"")+ink} style={{fontFamily:font,numberOfLines:1}}>{label}</Text>
        {p.project && <Text class={"text-[11px] "+hint} style={{numberOfLines:1}}>{p.project}</Text>}
      </Button>
      <View class="w-[34px] h-8 items-center justify-center">
        {menu() || (canEdit() && (over() || focus())) ?
          <Menu accessibilityLabel={label+" 的更多操作"}
            open={menu()} onOpenChange={e=>menu.set(e.open)} offset={3} align="end"
            popupClass={"w-[148px] rounded-xl p-[5px] border shadow-lg "+line+" "+surface}
            trigger={<View testID={"thread-more-"+p.index} class={"items-center justify-center w-7 h-7 rounded-[7px] "+(menu()?selected:"hover:bg-black/5 dark:hover:bg-white/10")}>
              <Icon name="more" size={18} tone="ink"/>
            </View>}>
            <MenuItem class={menuItem} disabled={!canEdit()} onSelect={()=>void pin(p.path,p.item.id,!p.item.pinned)}>
              <Icon name={p.item.pinned?"unpin":"pin"} size={16}/>
              <Text class={"text-[13px] "+ink}>{p.item.pinned?"取消固定":"固定"}</Text>
            </MenuItem>
            <MenuItem class={menuItem} disabled={!canEdit()} onSelect={()=>{
              rename.set(false); title.set(label); editing.set({workspace:p.path,id:p.item.id});
            }}>
              <Icon name="edit" size={16}/><Text class={"text-[13px] "+ink}>重命名</Text>
            </MenuItem>
            <MenuItem class={menuItem} disabled={!canEdit()} onSelect={()=>archive(p.path,p.item.id,true)}>
              <Icon name="archive" size={16}/><Text class={"text-[13px] "+ink}>归档</Text>
            </MenuItem>
          </Menu>:p.active && state().busy ? <View class="w-[7px] h-[7px] rounded-full bg-[#e28a39]"/>:
            prefs().dates && !!p.item.mtime && <Text testID={"thread-date-"+p.index} class={"text-[11px] "+hint}>{sessionDate(p.item.mtime)}</Text>}
      </View>
    </View>;
  }
  function Threads(p:{path:string; items:State["sessions"]; id?:string}) {
    const all=signal(false);
    const active=(id:string)=>p.path===state().project && id===state().session;
    const visible=computed(()=>!p.id || all()?p.items:p.items.filter((s,i)=>i<prefs().limit || active(s.id)));
    return <View testID={p.id} class={p.id?"ml-5 mb-1 gap-px":"gap-px"}>
      {visible().map((s,i)=><Thread path={p.path} item={s} active={active(s.id)} index={i}/>)}
      {p.id && !p.items.length && <Text class={"px-[10px] py-1 text-xs "+hint}>{pinned().some(s=>s.path===p.path)?"暂无其他会话":"暂无会话"}</Text>}
      {p.id && (all() || visible().length<p.items.length) && <Btn left text={"text-xs "+muted}
        label={all()?"收起会话":"显示更多"} run={()=>all.set(!all())}/>}
    </View>;
  }
  function Project(p:{project:State["projects"][number]; index:number}) {
    const path=p.project.path;
    const active=computed(()=>path===state().project);
    const open=computed(()=>p.project.available && expanded().has(path));
    const items=computed(()=>active()?filtered():p.project.sessions?.filter(s=>!s.archived && !s.pinned));
    const over=signal(false), focus=signal(false);
    return <View>
      <View class="flex-row items-center pr-1" onMouseEnter={()=>over.set(true)} onMouseLeave={()=>over.set(false)}
        onFocusIn={()=>focus.set(!over())} onFocusOut={()=>focus.set(false)}>
        <Btn id={"project-"+p.index} label={p.project.name} expanded={open()} left
          tip={path} icon={open()?"open":"folder"} size={16}
          text={"text-[13px] "+(active()?"font-semibold "+ink:muted)} extra="flex-1 h-[34px] pl-[10px] gap-[8px]"
          disabled={!p.project.available} run={()=>toggleProject(path)}/>
        <View class="w-7 h-7">{(over() || focus()) && <Btn id={"project-new-"+p.index} label={"在 "+p.project.name+" 新建会话"} icon="add" compact size={15}
          extra="w-7 h-7" disabled={!canNew() || !p.project.available} run={()=>void startChat(path)}/>}</View>
      </View>
      {open() && (!items() && p.project.sessionCount ?
        <Text class={"ml-5 px-[10px] py-1 text-xs "+hint}>{p.project.sessionCount+" 个会话 · 需更新后端"}</Text>:
        <Threads id={"threads-"+p.index} path={path} items={items()??[]}/>)}
    </View>;
  }

  function managePermissions() {
    leaveSettings();
    switchTrace(false);
    permissions.set(true);
  }
  function General() {
    const control="h-[34px] border px-3 "+edge;
    return <View>
      <View class={"border-t gap-2 "+line+(short()?" py-2":" py-4")}>
        <View class="flex-row items-center gap-3">
          <Text class={"text-sm font-medium "+ink}>运行后端</Text>
          <Text class={"text-[13px] "+muted}>各后端独立管理模型和会话。</Text>
        </View>
        <View class={"flex-row p-[3px] rounded-[10px] "+soft}>
          {backends.map(b=>
            <Button testID={"choose-"+b} accessibilityLabel={b} accessibilityState={{selected:view().active===b}}
              disabled={fixed() && !view().failed}
              class={"flex-1 h-[31px] rounded-[8px] flex-row items-center justify-center gap-[5px] disabled:opacity-50 focus-visible:ring-2 "+
                (view().active===b?"shadow-sm "+surface:hover)}
              onPress={()=>{if(view().active!==b){leaveSettings();choose(b)}}}>
              {view().active===b && width()>560 && <Icon name="check" tone="ink" size={14}/>}
              <Text class={"text-[13px] "+(view().active===b?"font-medium "+ink:muted)}>{b}</Text>
            </Button>)}
        </View>
      </View>
      {!!busyReason() && view().active && <View class={"flex-row rounded-lg items-center px-3 py-1 mb-3 "+soft}>
        <Text class={"flex-1 text-xs "+warning}>{busyReason()}</Text>
        {(state().busy || !!pending().length) && <Btn label="返回任务" icon="back" run={()=>{leaveSettings();task()}}/>}
      </View>}
      <SettingRow compact={short()} title="当前模型" detail={state().model.name || "尚未配置模型"}>
        <Btn label="管理模型" endIcon="next" size={14} extra={control} disabled={fixed()} run={openSettings}/>
      </SettingRow>
      <SettingRow compact={short()} title="工作目录" detail={state().project || "尚未选择项目"}>
        <Btn label="选择项目" icon="folder" size={16} extra={control} disabled={fixed()} run={()=>{leaveSettings();pickProject()}}/>
      </SettingRow>
      {state().yolo!=null && <SettingRow compact={short()} title="执行权限" detail={fixed()?"任务结束后可修改":"在对话中调整，下一次发送时生效。"}>
        <Btn label={mode()} icon="shield" size={16} extra={control} disabled={fixed()} run={managePermissions}/>
      </SettingRow>}
      <PreferenceRows page="通用" prefs={prefs()} update={updatePrefs} compact={short()}/>
    </View>;
  }

  function TypePreview() {
    return <View class={"mt-3 px-4 py-3 border rounded-xl "+line}>
      <Text class={"text-xs "+hint}>对话预览</Text>
      <View class="self-center gap-2" style={{width:prefs().wide?"100%":"76%"}}>
        <View class={"self-end px-3 py-1 rounded-[14px] "+soft}>
          <Text class={ink} style={{fontFamily:font,fontSize:prefs().size,lineHeight:prefs().size*1.58}}>先看哪段代码？</Text>
        </View>
        <Text testID="type-preview" class={ink} style={{fontFamily:font,fontSize:prefs().size,lineHeight:prefs().size*1.75}}>从入口函数开始，跟着一次请求读到返回结果。</Text>
      </View>
    </View>;
  }

  function Appearance() {
    return <View>
      <View class="flex-row items-center gap-3 pb-4">
        {([["light","浅色"],["dark","深色"],["system","跟随系统"]] as const).map(([scheme,label])=>
          <Button testID={"theme-"+scheme} accessibilityLabel={label} accessibilityState={{selected:prefs().theme===scheme}}
            class="flex-1 min-w-0 gap-2 rounded-xl focus-visible:ring-2 hover:opacity-80" onPress={()=>updatePrefs({theme:scheme})}>
            <View class={"rounded-xl border-2 p-[2px] "+(prefs().theme===scheme?"border-zinc-800 dark:border-white":"border-transparent")}>
              <ThemePreview scheme={scheme}/>
            </View>
            <View class="flex-row items-center justify-center gap-[5px]">
              {prefs().theme===scheme && <Icon name="check" size={14} tone="ink"/>}
              <Text class={"text-[13px] "+(prefs().theme===scheme?"font-medium "+ink:muted)}>{label}</Text>
            </View>
          </Button>)}
      </View>
      <PreferenceRows page="外观" prefs={prefs()} update={updatePrefs}/>
      <TypePreview/>
      <View class="flex-row items-center justify-between pt-2">
        <Text class={"text-xs "+hint}>仅重置外观，不影响模型和会话。</Text>
        <Btn label="恢复默认" icon="redo" size={15} run={()=>updatePrefs(appearance)}/>
      </View>
    </View>;
  }

  function ModelSettings() {
    const caption="text-[13px] font-medium "+ink;
    return <View class="gap-[9px]">
      {!!state().profiles.length && <View class="gap-1">
        {state().profiles.map(profile=>
          <Btn label={profile.name+" · "+profile.model} left active={state().profile===profile.id} icon={state().profile===profile.id?"check":"box"}
            disabled={fixed() || !profile.hasApiKey || profile.id===state().profile}
            run={async()=>{ if (await act({kind:"profile",id:profile.id})) leaveSettings(); }}/>)}
      </View>}
      <Text class={caption}>服务端点</Text>
      <Input testID="endpoint" accessibilityLabel="服务端点" class={field} value={endpoint()} placeholder="https://…/v1" onChange={e=>endpoint.set(e.value)}/>
      <View class="flex-row gap-3">
        <View class="flex-1 min-w-0 gap-2">
          <Text class={caption}>模型名称</Text>
          <Input testID="model" accessibilityLabel="模型名称" class={field} value={model()} onChange={e=>model.set(e.value)}/>
        </View>
        <View class="w-[136px] gap-2">
          <Text class={caption}>上下文上限</Text>
          <Input testID="limit" accessibilityLabel="上下文上限" class={field} value={limit()} onChange={e=>limit.set(e.value)}/>
        </View>
      </View>
      <View class="flex-row items-center py-1 gap-1">
        <Text class={"flex-1 "+caption}>协议</Text>
        {["auto","openai","anthropic"].map(v=>
          <Btn label={v==="auto"?"自动识别":v} active={protocol()===v} run={()=>protocol.set(v)}/>)}
      </View>
      <Text class={caption}>密钥 · 更换端点须重新填写</Text>
      <Input testID="key" accessibilityLabel="API Key" masked autoComplete="off" class={field} value={key()} onChange={e=>key.set(e.value)}
        placeholder={state().hasKey?"已保存，留空沿用":"输入 API Key"}/>
      <Text class={"text-xs "+warning}>{pipeBackend()?view().active+" 密钥仅保留在当前进程，切换后端或退出后需重新填写。":os==="windows"?"Windows 默认使用当前用户的 DPAPI 保护新密钥。旧配置或显式关闭保护时仍可能保留明文。":"密钥由当前后端保存。请勿共享数据目录或将配置提交到仓库。"}</Text>
      <View class="flex-row gap-2 justify-end pt-3">
        <Btn label="取消" extra="px-4" run={leaveSettings}/>
        <Btn label="保存配置" extra="px-4" primary disabled={fixed()} run={()=>void save()}/>
      </View>
    </View>;
  }

  function Shortcuts() {
    return <View>
      {[["新建会话","mod+n"],["搜索会话","mod+k"],["切换侧栏","mod+b"],["打开设置","mod+,"],["在设置中查找","mod+f"],
        ["发送消息",prefs().ctrlEnter?"mod+enter":"enter"],["输入换行","shift+enter"],["关闭弹窗","escape"]].map(([label,key])=>
        <SettingRow title={label}>
          <View class={"rounded-md px-2 h-6 min-w-6 items-center justify-center border "+line+" "+soft}>
            <Text class={"text-[13px] font-medium "+muted}>{shortcut(key)}</Text>
          </View>
        </SettingRow>)}
    </View>;
  }

  function Preferences() {
    const compact=computed(()=>width()<800);
    const w=computed(()=>Math.min(954,width()-32)), h=computed(()=>Math.min(682,height()-(mac?64:32)));
    const finding=computed(()=>!!prefSearch().trim() || changedOnly());
    const results=computed(()=>findSettings(prefSearch(),prefs(),changedOnly()));
    const nav=computed(()=>compact()?[{title:"",links:groups.map(g=>g[1]).flat()}]:groups.map(([title,links])=>({title,links})));
    let scroll:ScrollRef|undefined, input:InputRef|undefined;
    cleanup(keymap.bind("mod+f",()=>{
      input?.focus();
      input?.setSelection(0,prefSearch().length);
    },{when:"always"}));
    function navigate(name:Page) {
      selectPage(name);
      scroll?.scrollTo({y:0,animated:false});
    }
    function ModifiedFilter() {
      return <Btn id="changed-only" label="已修改" icon={changedOnly()?"check":"diff"} size={15} active={changedOnly()}
        tip="只看偏离默认值的本地偏好" extra={"px-3 border "+line} run={()=>changedOnly.set(!changedOnly())}/>;
    }
    const descriptions:Record<Page,string>={
      "通用":"选择运行环境，设置日常操作方式。","外观":"调整主题、排版和新会话界面。",
      "个性化":"为常用的开发流程准备可复用的提示词。","快捷键":"使用键盘在工作台中快速操作。",
      "模型设置":"管理当前后端的模型连接和凭据。","工具与权限":"查看当前后端提供的工具、命令和审批方式。",
      "用量统计":"查看当前会话的输入与输出分布。","项目管理":"管理侧栏中的项目和会话显示方式。",
      "会话管理":"跨项目查找、固定和恢复会话，不打断当前对话。"
    };
    return <Dialog class="absolute" style={{left:(width()-w())/2,top:Math.max(mac?48:0,(height()-h())/2)}}
      accessibilityLabel="设置" animation="none" autoFocus={false} closeOnBackdropPress={page()!=="模型设置" && page()!=="个性化"}
      backdropStyle={{backgroundColor:dark()?"#00000080":"#10121642"}} backdropTestID="settings-backdrop"
      onOpenChange={e=>{if(!e.open) leaveSettings()}}>
      <View testID="preferences" class={"overflow-hidden rounded-[20px] border "+line+" "+surface+(compact()?"":" flex-row")}
        style={{width:w(),height:h(),boxShadow:"0 18px 64px -12px #10121640, 0 2px 8px #1012160c"}}>
        <View class={(compact()?"px-2 pt-2 pb-1 border-b ":"w-[218px] px-3 pt-6 pb-4 border-r ")+"bg-[#f8f8f9] dark:bg-[#18191b] "+line}>
          {!compact() && <Text class={"font-semibold text-[20px] px-3 mb-4 "+ink}>设置</Text>}
          <View class="flex-row gap-2 items-center px-1">
            <View class="flex-1">
              <Filter id="pref-search" value={prefSearch()} label={"搜索设置  "+shortcut("mod+f")} change={prefSearch.set} input={ref=>{input=ref}}
                submit={()=>{const first=results()[0]; if(first)navigate(first.page)}}/>
            </View>
            {compact() && <ModifiedFilter/>}
            {compact() && <Btn icon="close" compact label="关闭" run={leaveSettings}/>}
          </View>
          <Scroll class={compact()?"max-h-[68px] mt-1":"flex-1 mt-1"}>
            <View class={compact()?"":"pb-3"}>
              {nav().map(group=><View class={compact()?"flex-row flex-wrap w-full":"gap-[2px]"}>
                {!compact() && <Text class={"pl-3 pt-4 pb-[5px] text-xs font-medium "+hint}>{group.title}</Text>}
                {group.links.map(([name,icon])=>
                  <Btn id={"pref-page-"+name} label={name} left={!compact()} icon={compact()?undefined:icon} size={17} tone={!finding() && page()===name?"ink":"dim"}
                    text={(compact()?"text-[13px] ":"text-sm ")+(!finding() && page()===name?"font-medium ":"")+ink} active={!finding() && page()===name}
                    extra={compact()?"w-[20%] h-8":"h-9 px-3 gap-[10px]"} run={()=>navigate(name)}/>)}
              </View>)}
            </View>
          </Scroll>
          {!compact() && <View class={"flex-row gap-[10px] items-center px-3 pt-4 border-t "+line}>
            <Brand/>
            <View class="gap-[2px]">
              <Text class={"text-[13px] font-semibold "+ink}>Tcode</Text>
              <Text class={"text-xs "+hint}>{(view().active?view().active+" · ":"")+status()}</Text>
            </View>
          </View>}
        </View>
        <View class="flex-1 min-w-0 min-h-0">
          {!compact() && <View class="pl-9 pr-5 pt-6 pb-5 flex-row gap-3">
            <View class="flex-1 gap-[6px]">
              <Text class={"text-[22px] font-semibold "+ink}>{finding()?changedOnly()?"已修改的偏好":"搜索结果":page()}</Text>
              <Text class={"text-[13px] "+muted}>{finding()?changedOnly()?"逐项还原，不影响模型、密钥和任务模板。":"直接调整偏好，或打开所属页面。":descriptions[page()!]}</Text>
            </View>
            {<ModifiedFilter/>}
            <Btn icon="close" compact label="关闭" size={19} run={leaveSettings}/>
          </View>}
          {finding() && <Scroll testID="pref-results" class="flex-1">
            <View class={compact()?"px-5 py-2":"px-9 pb-6"}>
              {storageError() && <Text class={"text-xs py-2 "+warning}>无法读取或保存本地偏好</Text>}
              {results().map(({page:name,icon,rows})=><View class="mb-5">
                <View class="flex-row items-center gap-2 mb-1">
                  <Icon name={icon} size={17} tone="ink"/>
                  <Text class={"flex-1 text-sm font-semibold "+ink}>{name}</Text>
                  <Btn id={"open-"+name} label="打开" tip={"打开"+name} endIcon="next" size={14} run={()=>navigate(name)}/>
                </View>
                {rows.length?<PreferenceRows page={name} prefs={prefs()} update={updatePrefs} rows={rows}/>:
                  <Text class={"text-[13px] "+muted}>{descriptions[name]}</Text>}
                {!changedOnly() && rows.some(([,id])=>id==="size" || id==="wide" || id==="theme") && <TypePreview/>}
              </View>)}
              {!results().length && <View class="items-center gap-3 py-12">
                <Icon name={changedOnly()?"check":"search"} size={24}/>
                <Text class={"text-sm "+muted}>{prefSearch().trim()?"没有匹配的设置":"本地偏好均为默认值"}</Text>
                <Btn label="返回设置" icon="back" run={clearFind}/>
              </View>}
            </View>
          </Scroll>}
          {/* 搜索只暂时隐藏编辑器，清空查询时保留未保存的输入。 */}
          <Scroll class={finding()?"hidden":"flex-1"} testID="pref-scroll" ref={el=>{scroll=el}}>
            <View class={compact()?"px-5 pt-2 pb-4":"px-9 pb-6"}>
              {!!view().error && <Text class="text-red-700 dark:text-red-300 py-2">{view().error}</Text>}
              {storageError() && <Text class={"text-xs py-2 "+warning}>无法读取或保存本地偏好</Text>}
              {page()==="通用"?<General/>:page()==="外观"?<Appearance/>:page()==="模型设置"?<ModelSettings/>:
                page()==="个性化"?<Personal prefs={prefs()} update={updatePrefs} disabled={!view().active || trace() || command()}
                  insert={text=>{leaveSettings();insertMessage(text)}}/>:
                page()==="工具与权限"?<Tools prefs={prefs()} update={updatePrefs} state={state()} mode={mode()} disabled={fixed()} manage={managePermissions}/>:
                page()==="用量统计"?<Usage state={state()} backend={view().active||"未连接"}/>:
                page()==="项目管理"?<Projects prefs={prefs()} update={updatePrefs} state={state()} disabled={fixed()}
                  pick={()=>{leaveSettings();pickProject()}}
                  open={async path=>{if(!fixed() && await act({kind:"project",path}))leaveSettings()}}/>:
                page()==="会话管理"?<Sessions state={state()} disabled={!canEdit()} pin={pin} archive={archive}/>:<Shortcuts/>}
            </View>
          </Scroll>
        </View>
      </View>
    </Dialog>;
  }

  return <Window id="main" title="Tcode" defaultSize={{width:1100,height:780}} minSize={{width:560,height:500}}
    titleBar={mac?{style:"hidden",height:54,controls:"system"}:undefined}
    closeOnPress={false} onClosePress={requestClose}>
    <View class={"flex-1 flex-row "+surface} onLayout={e=>{
      width.set(e.bounds.size.width);
      height.set(e.bounds.size.height);
      short.set(height()<=650);
      const small=width()<=840;
      if (small!==narrow()) { closeSearch(); narrow.set(small); drawer.set(false); }
    }}>
      {sidebar() && <View testID="sidebar" style={narrow()?{width:rail(),position:"absolute",top:0,left:0,bottom:0,zIndex:10}:{width:rail()}}
        class={"bg-[#fafafa] dark:bg-[#17181a] px-2 border-r "+line}>
        <View class="flex-row items-center gap-2 pr-1 h-[54px]" desktop={{windowDrag:mac}} style={{paddingLeft:mac?controls():10}}>
          {!mac && <Brand small/>}
          <Text class={"font-semibold flex-1 text-base "+ink} style={{fontFamily:font}}>Tcode</Text>
          <Btn id="collapse" icon="panel" size={18} compact label="收起侧栏" tip={"收起侧栏  "+shortcut("mod+b")} run={()=>showSidebar(false)}/>
        </View>
        <View class="gap-[2px]">
          <Btn label="新建会话" icon="plus" size={18} tone="ink" left text={"text-sm font-medium "+ink} hint={shortcut("mod+n")}
            extra={sideBtn+" bg-white dark:bg-[#303135] shadow-sm hover:bg-[#f5f5f6] dark:hover:bg-[#393a40]"} run={newChat} disabled={!canNew()}/>
          {searching()?<View class={"flex-row h-[34px] pl-[10px] rounded-lg items-center focus-within:ring-2 "+surface}>
            <Icon name="search" size={18}/>
            <Input testID="search" ref={node=>{searchField=node}} accessibilityLabel="搜索会话" placeholder="搜索当前项目"
              class={"flex-1 px-2 h-8 text-sm "+ink} value={query()} onChange={e=>query.set(e.value)} onSubmit={()=>{if(filtered().length)resume(filtered()[0].id)}}/>
            <Btn label="关闭搜索" compact icon="close" run={dismissSearch}/>
          </View>:<Btn label="搜索会话" icon="search" size={18} tone="ink" left text={"text-sm "+ink} extra={sideBtn} hint={shortcut("mod+k")} run={searchSessions}/>}
          <Btn label="项目文件" icon="file" size={18} tone="ink" left text={"text-sm "+ink} extra={sideBtn} run={openFiles} disabled={unavailable()}/>
        </View>
        <Scroll class="flex-1 mt-4">
          <View class="pb-3">
            {!searching() && <View class="mb-3">
              <Btn id="pinned-toggle" label="已固定" expanded={pinsOpen()} left text={groupTitle}
                run={()=>pinExpanded.set(!pinsOpen())}/>
              {pinsOpen() && <View testID="pinned-threads" class="gap-px">
                {pinned().map((s,i)=><Thread path={s.path} project={s.project} item={s} index={i}
                  active={s.path===state().project && s.id===state().session}/>)}
                {!pinned().length && <Text class={"px-2 py-1 text-xs "+hint}>在会话菜单中选择「固定」</Text>}
              </View>}
            </View>}
            {!searching() && <View class="mb-3">
              <View class="flex-row items-center pr-1">
                <Btn id="projects-toggle" label="项目" expanded={!projectsFolded()} left extra="flex-1" text={groupTitle}
                  run={()=>projectsFolded.set(!projectsFolded())}/>
                <Btn icon="plus" label="选择项目目录" compact extra="w-7 h-7" run={pickProject} disabled={fixed()}/>
              </View>
              {!projectsFolded() && projects().map((project,index)=>(!prefs().hideOffline || project.available || project.path===state().project) && <Project project={project} index={index}/>)}
            </View>}
            <View class="flex-row items-center pr-1">
              {searching()?<Text class={"flex-1 h-8 px-2 py-2 "+groupTitle}>搜索结果</Text>:
                <Btn id="sessions-toggle" label="最近对话" expanded={!sessionsFolded()} left extra="flex-1" text={groupTitle}
                  run={()=>sessionsFolded.set(!sessionsFolded())}/>}
              <Btn id="sessions-new" icon="plus" compact label="在当前项目新建会话" extra="w-7 h-7" run={newChat} disabled={!canNew()}/>
            </View>
            {(searching() || !sessionsFolded()) && <Threads path={state().project} items={filtered()}/>}
            {!searching() && archived().length>0 && <View class="mt-3">
              <Btn id="archives-toggle" label="已归档" left expanded={archivesOpen()} text={groupTitle}
                run={()=>archivesOpen.set(!archivesOpen())}/>
              {archivesOpen() && archived().map((s,i)=><View class="flex-row items-center h-11 pl-[10px] pr-1 gap-2">
                <View class="flex-1 min-w-0">
                  <Text class={"text-[13px] "+ink} style={{numberOfLines:1}}>{s.title}</Text>
                  <Text class={"text-[11px] "+hint} style={{numberOfLines:1}}>{s.project}</Text>
                </View>
                <Btn id={"restore-"+i} label="恢复" tip={"恢复到 "+s.path} text={"text-xs "+ink}
                  disabled={!canEdit()} run={()=>archive(s.path,s.id,false)}/>
              </View>)}
            </View>}
            {searching() && !filtered().length && <Text class={"px-2 py-1 text-xs "+muted}>当前项目无匹配会话</Text>}
          </View>
        </Scroll>
        <View class="py-2">
          <Btn id="open-settings" label="设置" extra={sideBtn} icon="settings" size={18} left hint={shortcut("mod+,")} run={showOptions}/>
        </View>
      </View>}
      {narrow() && drawer() && <Button accessibilityLabel="关闭侧栏" onPress={()=>showSidebar(false)}
        class="absolute inset-0 bg-black/20" style={{zIndex:5}}/>}
      <View class="flex-1 min-w-0">
        <View testID="header" desktop={{windowDrag:mac}} class={"flex-row items-center h-[54px] "+(tight()?"gap-1 pr-2":"gap-[6px] pr-4")}
          style={{paddingLeft:mac && (narrow() || !sidebar())?controls()+8:tight()?9:16}}>
          {!sidebar() && <View class="flex-row items-center">
            <Btn id="expand" icon="panel" compact label="展开侧栏" tip={"展开侧栏  "+shortcut("mod+b")} run={()=>showSidebar(true)}/>
            <Btn id="quick-search" icon="search" compact label="搜索会话" tip={"搜索会话  "+shortcut("mod+k")} run={searchSessions}/>
            <Btn id="quick-new" icon="add" compact label="新建会话" tip={"新建会话  "+shortcut("mod+n")} run={newChat} disabled={!canNew()}/>
          </View>}
          <View class="flex-1 min-w-0 flex-row items-center gap-[5px]">
            {breadcrumb() && <View style={{maxWidth:"45%"}}><ProjectPicker/></View>}
            {breadcrumb() && <Text class="text-[#dcdcde] dark:text-[#414249] mx-[3px]">/</Text>}
            {rename()?<View class="flex-1 flex-row gap-1">
              <Input testID="title" autoFocus class={"flex-1 "+field} value={title()} onChange={e=>title.set(e.value)} onSubmit={changeTitle}/>
              <Btn label="保存标题" disabled={!title().trim() || fixed()} icon="check" compact run={changeTitle}/>
            </View>:<View class="shrink min-w-0">
              <Btn id="rename" label={state().title||"新会话"} tip={(state().title||"新会话")+" · 重命名"} endIcon={fresh()?undefined:"edit"} size={14} text={"text-sm font-semibold "+ink}
                disabled={!canEdit()} extra="px-[5px] disabled:opacity-100" run={changeTitle}/>
            </View>}
          </View>
          {!fresh() && <View class={"flex-row gap-px rounded-[10px] p-[3px] mr-1 "+soft}>
            {["对话","轨迹"].map((label,i)=><Btn label={label} active={trace()===!!i}
              extra={(tight()?"w-11 ":"w-[50px] ")+"h-7 "+(trace()===!!i?"bg-white dark:bg-[#3d3f45] shadow-sm":"")} run={()=>switchTrace(!!i)}/>)}
          </View>}
          <View class="flex-row items-center gap-[3px]">
            {!sidebar() && <Btn id="open-settings" label="设置" icon="settings" size={18} compact run={showOptions}/>}
            {(narrow() || collapsed()) && <Btn label="查看项目文件" icon="folder" size={18} compact run={openFiles} disabled={unavailable()}/>}
            <Btn label="切换明暗主题" id="theme" icon={dark()?"sun":"moon"} size={18} compact run={toggleTheme}/>
          </View>
        </View>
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
        {storageError() && !page() && <Text class={"px-6 py-2 "+warning}>无法读取或保存本地偏好</Text>}
        {!!state().warning && <Text class={"px-6 py-2 "+warning}>{state().warning}</Text>}
        {!!view().failed && <Btn label="重试启动" run={()=>choose(view().failed!)}/>}
        {view().active && !state().online && <Text class={"px-6 py-2 "+warning}>正在重连。恢复后请先核对会话和队列，避免重复提交。</Text>}

        {sessions().some(s=>s.id===state().session && s.archived) && <View class={"flex-row items-center px-5 gap-2 "+soft}>
          <Icon name="archive" size={15}/>
          <Text class={"flex-1 text-[13px] "+muted}>此会话已归档</Text>
          <Btn id="restore-current" label="恢复会话" disabled={!canEdit()} run={()=>archive(state().project,state().session,false)}/>
        </View>}
        {!!notice() && <View class={"flex-row items-center px-5 "+soft}>
          <Text class={"flex-1 text-[13px] "+ink}>{notice()}</Text>
          <Btn compact icon="close" label="关闭提示" run={()=>notice.set("")}/>
        </View>}
        <View class={"flex-1 self-center w-full "+(tight()?"px-4 ":"px-8 ")} style={{maxWidth:chatWidth()}}>
          {fresh() && <View style={{flexGrow:.86,flexBasis:20}}/>}
          {fresh() && <View class="items-center gap-1 mb-5">
            <Text testID="greeting" class={"text-center font-medium "+ink} style={{fontFamily:font,
              fontSize:short()?22:26,lineHeight:short()?32:38}}>今天想写点什么？</Text>
            <ProjectPicker/>
          </View>}
          {!fresh() && <View class="flex-1">
            <List testID="history" ref={node=>{list=node}} each={entries()} class="flex-1" initialScrollAtEnd
              style={{visibility:trace()?"hidden":"visible"}} contentClass="pt-6 pb-3"
              scrollbar={{mode:"scrolling",vertical:{class:"w-1",thumbClass:"rounded-full bg-zinc-400/60"}}}
              keyExtractor={(_,i)=>String(i)} estimatedItemSize={70}
              maintainVisibleContentPosition={{autoscrollToBottomThreshold:40}}
              onScroll={e=>away.set(e.contentSize.height-e.size.height-e.offset.y>40)}>
              {(item,index)=><Message row={item()} size={prefs().size} plan={!!state().plan}
                toolOpen={prefs().expandTools!==toolOverrides().has(item().source!)} toggleTool={toggleTool}
                files={openFiles} insert={insertMessage} streaming={state().busy && index()===entries().length-1}
                answer={answer} disabled={unavailable()} trace={()=>switchTrace(true)}/>}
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
              style={{boxShadow:dark()?"0 9px 30px -8px #00000044, 0 2px 6px #00000022":"0 4px 16px -4px #1c202c14, 0 1px 3px #1c202c09"}}>
              <Input testID="draft" ref={node=>{draftField=node}} disabled={!view().active}
                onFocus={()=>draftFocused.set(true)} onBlur={()=>draftFocused.set(false)}
                accessibilityLabel="输入消息" class={"px-[6px] pb-2 "+ink}
                style={{fontSize:prefs().size,lineHeight:prefs().size*1.65,fontFamily:font,placeholderColor:dark()?"#9b9ca5":"#787a82",
                  height:Math.max(short()?38:fresh()?59:42,Math.min(short()?76:152,inputHeight()))}}
                placeholder={state().busy?(state().canQueue?"输入下一条任务，可排队一条":"当前任务运行中，可先写下草稿"):fresh()?"描述任务，@ 引用文件，/ 查看命令":"继续提问，@ 引用文件，/ 查看命令"}
                value={draft()} multiline submitBehavior={prefs().ctrlEnter?"newline":"submit"}
                onContentSizeChange={e=>inputHeight.set(Math.ceil(e.size.height))}
                onCompositionChange={e=>{
                  composing=e.composing;
                  if (!composing) compositionEnd=Date.now();
                }}
                onChange={e=>draft.set(e.value)}
                onSubmit={()=>{if (Date.now()-compositionEnd>40) void submit()}}/>
              <View class="flex-row h-[34px] gap-[3px] items-center">
                <Btn icon="plus" size={21} label="引用项目文件" compact run={openFiles} disabled={unavailable()}/>
                {state().yolo!=null && <Btn icon={state().plan?"book":"shield"} size={16} label={mode()} arrow
                  disabled={fixed()} run={()=>permissions.set(!permissions())}/>}
                <View class="flex-1 min-w-0 items-end">
                  <Btn label={state().model.name || "设置模型"} tip="模型设置" disabled={fixed()} arrow run={openSettings}/>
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
            {prefs().quick && <View class="flex-row gap-2 justify-center mt-3 flex-wrap">
              {quick.map(([icon,label,q],i)=><Btn label={prefs().templates[i]?.name??label} icon={icon} size={15}
                tip={prefs().templates[i]?.body??q} run={()=>preset(prefs().templates[i]?.body??q,prefs().draftOnly || !!prefs().templates[i])}/>)}
            </View>}
            {prefs().recent && !!recent() && <View class={short()?"mt-2":"mt-5"}>
              <Button testID="continue" accessibilityLabel={"继续上次任务 "+recent()!.title} disabled={fixed()}
                tooltip={<Tooltip class="bg-zinc-800 rounded-lg px-3 py-1 max-w-96"><Text class="text-xs text-white">{recent()!.title}</Text></Tooltip>}
                class={"h-[34px] px-[10px] flex-row items-center gap-[10px] rounded-lg disabled:opacity-50 "+hover}
                onPress={()=>resume(recent()!.id)}>
                <Icon name="history" size={15}/>
                <Text class={"text-[12.5px] "+hint}>继续上次任务</Text>
                <Text style={{fontFamily:font,numberOfLines:1}} class="shrink text-[13px] text-[#424348] dark:text-[#dcdce0]">{recent()!.title}</Text>
                {!!recent()!.mtime && <Text class={"text-[11.5px] "+hint}>{sessionDate(recent()!.mtime!)}</Text>}
                <Icon name="next" size={14}/>
              </Button>
            </View>}
          </View>}
          {fresh() && <View style={{flexGrow:1.14,flexBasis:20}}/>}
        </View>
        <View testID="footer" class={"flex-row items-center justify-between self-center w-full "+(fresh()?"px-[23px] ":tight()?"px-4 ":"px-8 ")+(short()?"h-[30px]":"h-[38px]")} style={{maxWidth:fresh()?undefined:chatWidth()}}>
          <View class="shrink min-w-0">
            {!fresh() && <Btn icon="folder" size={14} label={activeProject() || "打开项目"} tip={state().project || "选择项目目录"}
              text={"text-xs "+hint} disabled={fixed()} run={()=>state().project?openFiles():pickProject()}/>}
          </View>
          <View testID={"backend-"+view().active} class="flex-row items-center">
            <View class={"w-[6px] h-[6px] rounded-full "+(!state().online?"bg-zinc-400":state().busy||!state().ready?"bg-[#e28a39]":"bg-[#25a575]")}/>
            {view().active && !tight() && <Text class={"ml-[6px] text-xs "+hint}>{view().active}</Text>}
            <Btn id="info" label={status()} tip="连接状态与诊断" text={"text-xs "+(state().busy || !state().ready?warning:hint)}
              run={()=>!state().project && !fixed()?pickProject():!state().ready && !fixed()?openSettings():diagnostics.set(!diagnostics())}/>
          </View>
        </View>
      </View>
      {!!page() && <Preferences/>}
      {(folder()!==null || editing() || files()) && <View class="absolute inset-0 items-center justify-center" style={{zIndex:15,backgroundColor:dark()?"#00000077":"#10121640",backdropFilter:dark()?undefined:"blur(3px)"}}>
        <View class={"rounded-[19px] border px-[22px] pt-[19px] pb-[21px] w-full "+line+" "+surface}
          style={{maxWidth:files()?Math.min(width()-40,620):460,maxHeight:height()*.86,boxShadow:"0 14px 48px -9px #0e152126, 0 2px 10px #0e15210c"}}>
          <View class="flex-row items-center mb-[14px]">
            <Text class={"flex-1 font-semibold text-[17px] "+ink}>{folder()!==null?"打开 "+view().active+" 项目":editing()?"重命名会话":"项目文件"}</Text>
            <Btn icon="close" compact label="关闭" run={escape}/>
          </View>
          {!!view().error && <Text class="text-red-700 dark:text-red-300 py-2">{view().error}</Text>}
          {folder()!==null?<View class="gap-4">
            <Input testID="python-folder" accessibilityLabel="项目绝对路径" placeholder="输入项目目录的绝对路径" autoFocus selectTextOnFocus
              class={field} value={folder()??""} onChange={e=>folder.set(e.value)} onSubmit={()=>void openFolder()}/>
            <View class="flex-row gap-2 justify-end">
              <Btn label="取消" extra="px-4" run={escape}/>
              <Btn label="打开项目" primary extra="px-4" disabled={!folder()?.trim() || fixed()} run={()=>void openFolder()}/>
            </View>
          </View>:editing()?<View class="gap-4">
            <Input testID="thread-title" accessibilityLabel="会话标题" autoFocus selectTextOnFocus maxLength={100}
              class={field} value={title()} onChange={e=>title.set(e.value)} onSubmit={()=>void saveTitle()}/>
            <View class="flex-row gap-2 justify-end">
              <Btn label="取消" extra="px-4" run={escape}/>
              <Btn label="保存" primary extra="px-4" disabled={!title().trim() || !canEdit()} run={()=>void saveTitle()}/>
            </View>
          </View>:<Scroll class="shrink">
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
          </Scroll>}
        </View>
      </View>}
    </View>
  </Window>;
}
