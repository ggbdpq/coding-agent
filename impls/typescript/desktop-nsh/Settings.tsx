import { computed, signal, Text, View, type InputRef } from "nsh";
import { Input, Select, Switch } from "nsh/base";
import type { State } from "./runtime";
import { Btn, Icon, edge, hint, hover, ink, line, muted, shortcut, soft, surface } from "./Studio";

export const groups=[
  ["偏好设置",[
    ["通用","settings","运行后端 TypeScript Go Python Rust C# CSharp 工作目录 执行权限 发送快捷键 启动 侧栏"],
    ["外观","sun","主题 深色 浅色 系统 对话字号 宽度 会话时间 快捷任务 上次任务"],
    ["个性化","edit","自定义 快捷任务 提示词 模板 草稿"],
    ["快捷键","keyboard","键盘 搜索会话 换行 发送"]
  ]],
  ["智能体",[
    ["模型设置","box","API Key 服务端点 协议 上下文上限 密钥 模型配置"],
    ["工具与权限","shield","工具结果 展开 规划 审批 命令"],
    ["用量统计","usage","Token 消耗 输入 输出 上下文"]
  ]],
  ["工作区",[
    ["项目管理","folder","目录 侧栏 数量 不可用项目"],
    ["会话管理","history","固定 取消固定 归档 恢复 对话 历史"]
  ]]
] as const;
export type Page=typeof groups[number][1][number][0];
export const quick=[
  ["code","审查代码","审查最近的代码改动，按风险排序，先不要修改文件。"],
  ["bug","排查问题","帮我定位最近一次失败的原因，给出最小修复方案。"],
  ["flask","补充测试","补一条覆盖边界情况的回归测试，先让我确认差异。"],
  ["book","理解项目","梳理项目入口、关键模块和一次请求的执行路径。"],
] as const;
type Template={name:string; body:string};
export const appearance={theme:"system" as "system"|"light"|"dark",size:15,wide:false,dates:true,quick:true,recent:true};
export const defaults={...appearance,ctrlEnter:false,hideOffline:false,expandTools:false,startCollapsed:false,
  draftOnly:false,limit:6,templates:[] as (Template|null)[]};
type Prefs=typeof defaults;
type Options={prefs:Prefs; update:(patch:Partial<Prefs>)=>void};
export function readPreferences(raw:string|null) {
  if (!raw) return defaults;
  try {
    const data=JSON.parse(raw), value={...defaults};
    if (data.theme==="light" || data.theme==="dark") value.theme=data.theme;
    if ([14,15,16,17].includes(data.size)) value.size=data.size;
    if ([3,6,10,20].includes(data.limit)) value.limit=data.limit;
    for (const k of ["ctrlEnter","wide","dates","quick","recent","hideOffline","expandTools","startCollapsed","draftOnly"] as const)
      if (typeof data[k]==="boolean") value[k]=data[k];
    if (Array.isArray(data.templates)) value.templates=data.templates.slice(0,quick.length).map((t:Template|null)=>
      typeof t?.name==="string" && t.name.trim() && t.name.length<=12 && typeof t.body==="string" && t.body.trim() && t.body.length<=2000
        ?{name:t.name,body:t.body}:null);
    return value;
  } catch { return defaults; }
}

export const field="h-10 rounded-lg px-3 focus:ring-2 border "+edge+" "+ink+" "+surface;
export const selectPopup="rounded-lg border p-1 shadow-md "+surface+" "+edge;
export const selectItem="rounded-md py-2 px-3 text-[13px] focus:bg-zinc-100 dark:focus:bg-zinc-700 "+ink;
export function SettingRow(p:{title:string; detail?:string; compact?:boolean; id?:string; reset?:()=>void; children:ReturnType<typeof View>}) {
  return <View class={"flex-row items-center gap-4 border-t "+(p.detail?p.compact?"min-h-[54px] py-[6px] ":"min-h-[85px] py-4 ":"min-h-[54px] py-2 ")+line}>
    <View class="flex-1 min-w-0 gap-1">
      <Text class={"text-sm font-medium "+ink}>{p.title}</Text>
      {p.detail && <Text class={"text-[13px] "+muted} style={{numberOfLines:2}}>{p.detail}</Text>}
    </View>
    {p.children}
    {p.id && <View class="w-8">{p.reset && <Btn id={"reset-"+p.id} icon="redo" label={"还原"+p.title} tip={"还原默认值 · "+p.title} size={16} compact run={p.reset}/>}</View>}
  </View>;
}

function SettingSelect(p:{label:string; values:string[]; value:string; width:number; choose:(value:string)=>void}) {
  return <Select accessibilityLabel={p.label} items={p.values.map(value=>({value,title:value}))} value={p.value}
    popupClass={selectPopup}
    itemClass={selectItem}
    trigger={<View class={"h-8 pl-[10px] pr-1 border rounded-lg flex-row items-center "+edge+" "+hover} style={{width:p.width}}>
      <Text class={"flex-1 text-[13px] "+ink}>{p.value}</Text>
      <Icon name="down" size={15}/>
    </View>}
    onChange={e=>{if(e.value) p.choose(e.value)}}/>;
}

// 搜索和原页面共用控件；只索引偏好名称与固定别名，不检索提示词、密钥或会话正文。
const enter=shortcut("enter"), sendChord=shortcut("mod+enter").replace("+"," + ");
const fields=[
  ["通用","ctrlEnter","发送快捷键","发送 换行 Enter "+sendChord,"使用 "+shortcut("shift+enter")+" 换行。"],
  ["通用","startCollapsed","启动时收起侧栏","启动 折叠 侧边栏","下次启动生效，也可按 "+shortcut("mod+b")+" 随时切换。"],
  ["外观","theme","主题","浅色 深色 暗色 跟随系统 theme dark"],
  ["外观","size","对话字号","字体 文字大小 font size"],
  ["外观","wide","对话宽度","加宽 标准 布局"],
  ["外观","dates","在侧栏显示会话时间","日期 侧边栏"],
  ["外观","quick","在新会话显示快捷任务","首页 快捷任务"],
  ["外观","recent","在新会话显示上次任务","首页 继续 最近"],
  ["个性化","draftOnly","内置任务也先填入草稿","快捷任务 自动发送","自定义任务始终需要手动发送，已有草稿只会追加。"],
  ["工具与权限","expandTools","默认展开工具结果","工具输出 详情","在对话中显示工具输出，仍可逐条收起。"],
  ["项目管理","limit","每个项目显示的会话数","侧栏 数量 显示更多","超出后可点「显示更多」，当前会话始终可见。"],
  ["项目管理","hideOffline","侧栏隐藏不可用项目","离线 侧边栏"]
] as const;
type Field=typeof fields[number];
export function findSettings(query:string, prefs:Prefs, changed:boolean) {
  const terms=query.trim().toLowerCase().split(/\s+/);
  const hit=(text:string)=>terms.every(term=>text.toLowerCase().includes(term));
  return groups.flatMap(([group,pages])=>pages.flatMap(([page,icon,aliases])=>{
    const rows=fields.filter(([name,key,title,words])=>name===page && (!changed || prefs[key]!==defaults[key]) &&
      hit([group,page,title,words].join(" ")));
    return rows.length || !changed && hit([group,page,aliases].join(" "))?[{page,icon,rows}]:[];
  }));
}

export function PreferenceRows(p:Options & {page:Page; rows?:readonly Field[]; compact?:boolean}) {
  return <View>
    {(p.rows??fields.filter(([page,key])=>page===p.page && key!=="theme")).map(([,key,title,,detail])=>
      <SettingRow title={title} detail={detail} compact={!!p.rows || p.page!=="通用" || p.compact}
        reset={p.rows && p.prefs[key]!==defaults[key]?()=>p.update({[key]:defaults[key]}):undefined} id={p.rows?key:undefined}>
        {key==="theme"?<SettingSelect label={title} values={["跟随系统","浅色","深色"]} width={118}
          value={p.prefs.theme==="system"?"跟随系统":p.prefs.theme==="dark"?"深色":"浅色"}
          choose={v=>p.update({theme:v==="跟随系统"?"system":v==="深色"?"dark":"light"})}/>:
        key==="size"?<SettingSelect label={title} values={["14 px","15 px","16 px","17 px"]} value={p.prefs.size+" px"} width={94}
          choose={v=>p.update({size:parseInt(v,10)})}/>:
        key==="wide"?<SettingSelect label={title} values={["标准","加宽"]} value={p.prefs.wide?"加宽":"标准"} width={94}
          choose={v=>p.update({wide:v==="加宽"})}/>:
        key==="ctrlEnter"?<SettingSelect label={title} values={[enter,sendChord]} value={p.prefs.ctrlEnter?sendChord:enter} width={132}
          choose={v=>p.update({ctrlEnter:v===sendChord})}/>:
        key==="limit"?<SettingSelect label={title} values={["3","6","10","20"]} value={String(p.prefs.limit)} width={78}
          choose={v=>p.update({limit:Number(v)})}/>:
        <Switch testID={"pref-"+key} accessibilityLabel={title} checked={p.prefs[key]} hitSlop={5}
          trackClass="w-9 h-5 p-[2px] rounded-full bg-zinc-300 dark:bg-zinc-600 checked:bg-[#242427] dark:checked:bg-[#f3f3f4]"
          thumbClass="w-4 h-4 rounded-full bg-white dark:checked:bg-[#1d1e20] checked:translate-x-4"
          onChange={e=>p.update({[key]:e.checked})}/>}
      </SettingRow>)}
  </View>;
}

export function Filter(p:{id:string; label:string; value:string; change:(v:string)=>void; submit?:()=>void; input?:(node:InputRef|undefined)=>void}) {
  return <View class={"flex-row items-center gap-2 h-9 pl-[10px] pr-1 rounded-[9px] border focus-within:border-zinc-400 "+edge+" "+surface}>
    <Icon name="search" size={16}/>
    <Input ref={el=>p.input?.(el)} testID={p.id} class={"flex-1 text-[13px] h-8 "+ink} accessibilityLabel={p.label} placeholder={p.label}
      value={p.value} onChange={e=>p.change(e.value)} onSubmit={()=>p.submit?.()}/>
    {!!p.value && <Btn label="清空搜索" icon="close" size={14} compact extra="w-6 h-6" run={()=>p.change("")}/>}
  </View>;
}

const label="text-[13px] font-medium "+ink;
const note="text-[13px] "+muted;
const outline="px-3 border "+edge;
function Empty(p:{text:string}) {
  return <Text class={"text-center py-8 "+note}>{p.text}</Text>;
}

export function Personal(p:Options & {insert:(text:string)=>void; disabled:boolean}) {
  const slot=signal(0);
  const template=(i:number)=>p.prefs.templates[i]??{name:quick[i][1],body:quick[i][2]};
  const name=signal(template(0).name), body=signal(template(0).body);
  const dirty=computed(()=>name()!==template(slot()).name || body()!==template(slot()).body);
  const edits=new Map<number,Template>();
  function edit(i:number) {
    if (slot()===i) return;
    edits.set(slot(),{name:name(),body:body()});
    slot.set(i);
    const t=edits.get(i)??template(i);
    name.set(t.name);
    body.set(t.body);
  }
  function save(reset:boolean) {
    const templates=p.prefs.templates.slice();
    templates[slot()]=reset?null:{name:name().trim(),body:body().trim()};
    p.update({templates});
    const saved=templates[slot()];
    name.set(saved?.name??quick[slot()][1]);
    body.set(saved?.body??quick[slot()][2]);
  }
  return <View>
    <Text class={"text-base font-semibold "+ink}>快捷任务</Text>
    <Text class={"mt-1 mb-4 "+note}>选择新会话下方的一个任务，修改名称和提示词。仅保存在本机，请勿填写密钥。</Text>
    <View class={"flex-row rounded-xl p-1 gap-1 mb-5 "+soft}>
      {quick.map(([icon],i)=><Btn id={"template-"+i} icon={icon} label={template(i).name} size={16}
        active={slot()===i} extra={"flex-1 h-9 "+(slot()===i?"shadow-sm "+surface:"")} run={()=>edit(i)}/>)}
    </View>
    <View class="gap-2">
      <Text class={label}>任务名称</Text>
      <Input testID="template-name" accessibilityLabel="任务名称" maxLength={12} class={field}
        value={name()} onChange={e=>name.set(e.value)}/>
      <View class="flex-row items-center justify-between mt-2">
        <Text class={label}>提示词</Text>
        <Text class={"text-xs "+hint}>{body().length+" / 2000"}</Text>
      </View>
      <Input testID="template-body" accessibilityLabel="提示词" multiline maxLength={2000} submitBehavior="newline"
        class={"h-[116px] rounded-lg px-3 py-3 border text-sm "+edge+" "+ink+" "+surface} value={body()} onChange={e=>body.set(e.value)}/>
      <View class="flex-row items-center gap-2 mt-1 mb-4">
        <Btn icon="redo" size={15} label="恢复原任务" disabled={!p.prefs.templates[slot()] && !dirty()} run={()=>save(true)}/>
        <View class="flex-1"/>
        <Btn label="插入当前草稿" extra={outline} disabled={p.disabled || !body().trim()} run={()=>p.insert(body().trim())}/>
        <Btn id="template-save" label="保存任务" primary extra="px-3" disabled={!dirty() || !name().trim() || !body().trim()} run={()=>save(false)}/>
      </View>
    </View>
    {dirty() && <Text class={"text-xs mb-3 "+muted}>当前任务有未保存的修改，离开个性化页面前请先保存。</Text>}
    <PreferenceRows page="个性化" prefs={p.prefs} update={p.update}/>
    {!p.prefs.quick && <Text class={note}>快捷任务已隐藏，可在「外观」中开启。</Text>}
  </View>;
}

type Workspace={state:State; disabled:boolean};
export function Projects(p:Options & Workspace & {open:(path:string)=>void; pick:()=>void}) {
  const query=signal("");
  const visible=computed(()=>p.state.projects.filter(item=>matches(query(),item.name,item.path)));
  return <View>
    <PreferenceRows page="项目管理" prefs={p.prefs} update={p.update}/>
    <View class="flex-row gap-3 items-center mt-5 mb-3">
      <View class="flex-1"><Filter id="project-filter" label="搜索项目或路径" value={query()} change={query.set}/></View>
      <Btn label="打开目录" icon="plus" extra="px-3 h-9" primary disabled={p.disabled} run={p.pick}/>
    </View>
    {visible().map((item,i)=>{
      const current=item.path===p.state.project;
      const count=current?p.state.sessions.length:item.sessions?.length??item.sessionCount;
      return <View class={"flex-row items-center gap-3 border-t py-4 "+line}>
        <Icon name="folder" size={19}/>
        <View class="flex-1 min-w-0 gap-1">
          <View class="flex-row gap-2 items-center">
            <Text class={"shrink text-sm font-medium "+ink} style={{numberOfLines:1}}>{item.name}</Text>
            {count!=null && <Text class={"text-xs "+hint}>{count+" 个会话"}</Text>}
          </View>
          <Text class={note} style={{numberOfLines:2}}>{item.path}</Text>
        </View>
        {!item.available || current?<Text class={note}>{current?"当前项目":"不可用"}</Text>:
          <Btn id={"manage-project-"+i} label="切换" extra={outline} disabled={p.disabled} run={()=>p.open(item.path)}/>}
      </View>;
    })}
    {!visible().length && <Empty text={query()?"没有匹配的项目":"打开目录后，项目会显示在这里"}/>}
  </View>;
}

function matches(query:string,...parts:string[]) {
  return parts.join(" ").toLowerCase().includes(query.trim().toLowerCase());
}
export function Sessions(p:Workspace & {pin:(path:string,id:string,on:boolean)=>void; archive:(path:string,id:string,on:boolean)=>void}) {
  const query=signal(""), filter=signal("active"), limit=signal(24);
  const all=computed(()=>p.state.projects.flatMap(project=>
    (project.path===p.state.project?p.state.sessions:project.sessions??[]).map(s=>({...s,project})))
    .sort((a,b)=>(b.mtime??0)-(a.mtime??0)));
  const items=computed(()=>all().filter(s=>(filter()==="archived"?s.archived:!s.archived && (filter()==="active" || s.pinned)) &&
    matches(query(),s.title||"新会话",s.project.name,s.project.path)));
  return <View>
    <Filter id="session-filter" label="搜索会话标题、项目或路径" value={query()} change={v=>{query.set(v);limit.set(24)}}/>
    <View class="flex-row items-center gap-1 py-3">
      {[["active","未归档"],["pinned","已固定"],["archived","已归档"]].map(([key,title])=>
        <Btn id={"filter-"+key} label={title} active={filter()===key} extra="px-3" run={()=>{filter.set(key);limit.set(24)}}/>)}
      <Text class={"ml-auto text-xs "+muted}>{items().length+" 个会话"}</Text>
    </View>
    {items().slice(0,limit()).map((s,i)=>{
      const disabled=p.disabled || !s.project.available;
      return <View class={"flex-row items-center gap-2 py-[14px] border-t "+line}>
        <Icon name={s.archived?"archive":s.pinned?"pin":"history"} size={17}/>
        <View class="flex-1 min-w-0 gap-1">
          <Text class={"text-sm font-medium "+ink} style={{numberOfLines:1}}>{s.title||"新会话"}</Text>
          <Text class={"text-xs "+muted} style={{numberOfLines:1}}>{s.project.name+(s.project.available?"":" · 不可用")+
            (s.project.path===p.state.project && s.id===p.state.session?" · 当前会话":"")}</Text>
        </View>
        {!s.archived && <Btn id={"manage-pin-"+i} label={s.pinned?"取消固定":"固定"} icon={s.pinned?"unpin":"pin"} size={15}
          disabled={disabled} run={()=>p.pin(s.project.path,s.id,!s.pinned)}/>}
        <Btn id={(s.archived?"manage-restore-":"manage-archive-")+i} label={s.archived?"恢复":"归档"} icon={s.archived?"redo":"archive"}
          size={15} disabled={disabled} run={()=>p.archive(s.project.path,s.id,!s.archived)}/>
      </View>;
    })}
    {!items().length && <Empty text={query()?"没有匹配的会话":"此分组暂无会话"}/>}
    {items().length>limit() && <Btn label="显示更多" run={()=>limit.set(limit()+24)}/>}
    <Text class={"text-xs pt-3 border-t "+line+" "+muted}>仅管理当前后端的会话。归档不会删除消息，可在「已归档」中恢复。</Text>
  </View>;
}

export function Tools(p:Options & Workspace & {mode:string; manage:()=>void}) {
  const query=signal("");
  const tools=computed(()=>p.state.tools.filter(t=>matches(query(),t)));
  const commands=computed(()=>p.state.commands.filter(c=>matches(query(),"/"+c.name,c.description)));
  return <View>
    {p.state.yolo!=null && <SettingRow title="执行权限" detail={p.mode} compact>
      <Btn label="在对话中调整" endIcon="next" size={14} extra={outline} disabled={p.disabled} run={p.manage}/>
    </SettingRow>}
    <PreferenceRows page="工具与权限" prefs={p.prefs} update={p.update}/>
    <View class="mt-5 gap-3">
      <Filter id="tool-filter" label="搜索当前后端的工具或命令" value={query()} change={query.set}/>
      <Text class={label}>可用工具</Text>
      <View class="flex-row flex-wrap gap-2">
        {tools().map(name=><Text class={"text-[13px] rounded-md px-3 py-2 "+soft+" "+ink}>{name}</Text>)}
        {!tools().length && <Text class={note}>{query()?"没有匹配的工具":"后端未提供工具列表"}</Text>}
      </View>
      <Text class={"mt-3 "+label}>斜杠命令</Text>
      {commands().map(c=><View class={"flex-row gap-4 pt-3 border-t "+line}>
        <Text class={"text-sm w-[138px] "+ink}>{"/"+c.name}</Text><Text class={"flex-1 "+note}>{c.description}</Text>
      </View>)}
      {!commands().length && <Text class={note}>{query()?"没有匹配的命令":"后端未提供命令列表"}</Text>}
    </View>
  </View>;
}

export function Usage(p:{state:State; backend:string}) {
  const total=computed(()=>p.state.input+p.state.output);
  const number=(n:number)=>String(n).replace(/\B(?=(\d{3})+(?!\d))/g,",");
  return <View>
    <Text class={"text-base font-semibold "+ink}>当前会话</Text>
    <Text class={"mt-1 mb-5 "+note} style={{numberOfLines:1}}>{p.state.title||"新会话"}</Text>
    <View class={"rounded-2xl p-5 mb-5 "+soft}>
      <Text class={note}>累计 Token</Text>
      <Text class={"text-[32px] font-semibold mt-1 "+ink}>{number(total())}</Text>
      <View class={"flex-row h-2 rounded-full overflow-hidden my-4 "+(total()?"bg-[#ce8357]":"bg-zinc-300")}>
        <View class="bg-[#4c8b78]" style={{width:`${total()?p.state.input/total()*100:0}%`}}/>
      </View>
      <View class="flex-row gap-5">
        {[["输入 Token",p.state.input],["输出 Token",p.state.output]].map(([title,n],i)=>
          <View class="flex-1 flex-row gap-2 items-center">
            <View class={"w-2 h-2 rounded-full "+(i?"bg-[#ce8357]":"bg-[#4c8b78]")}/>
            <Text class={note}>{title}</Text><Text class={label}>{number(Number(n))}</Text>
          </View>)}
      </View>
    </View>
    <SettingRow title="运行后端"><Text class={note}>{p.backend}</Text></SettingRow>
    <SettingRow title="当前模型"><Text class={note}>{p.state.model.name||"未配置"}</Text></SettingRow>
    <SettingRow title="上下文上限"><Text class={note}>{p.state.ready?number(p.state.model.limit)+" Token":"未配置"}</Text></SettingRow>
    <Text class={"text-xs mt-4 "+muted}>按后端返回的会话用量统计，不代表上下文剩余量或账户额度。</Text>
  </View>;
}
