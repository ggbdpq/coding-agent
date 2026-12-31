import { computed, signal, Scroll, Text, View, type ViewRef } from "nsh";
import { Button, Tooltip, TextView } from "nsh/base";
import { Btn, Icon, edge, font, hint, hover, ink, line, mono, muted, shortcut, soft, surface } from "./Studio";
import type { Prompt, Row, State } from "./runtime";

export type Entry=Row & {preview?:string; request?:Prompt; reads?:Row[]; source?:number; explanation?:string; turn?:number};
export type Decision="allow"|"deny"|"scoped"|"always";

// 历史预览可回看，只有当前快照里的审批对象有操作按钮。
export function conversation(s:State) {
  const entries:Entry[]=[];
  const marks=s.marks.filter(m=>m.preview!=null);
  // TS 的 p1、p2 在重启后会复用，历史中同 ID 的旧预览不能再次获得按钮。
  const current=new Map(s.pending.map(p=>[marks.findLast(m=>m.id===p.id && m.tool===p.tool && m.preview===p.preview),p]));
  let next=0;
  for (let i=0;i<=s.rows.length;i++) {
    while (next<marks.length && marks[next].at===i) {
      const m=marks[next++];
      const last=entries.at(-1);
      const request=current.get(m);
      if (last?.role==="工具" && last.text===m.tool && !last.preview)
        entries[entries.length-1]={...last,preview:m.preview,request};
      else entries.push({role:"记录",text:m.tool!,source:i,preview:m.preview,request});
    }
    const row=s.rows[i];
    if (!row) break;
    if (row.role==="工具" && row.text==="read" && row.output!=null) {
      const last=entries.at(-1);
      if (last?.reads) last.reads.push(row);
      else entries.push({...row,source:i,reads:[row]});
    } else entries.push({...row,source:i});
  }
  for (const p of s.pending) if (!entries.some(e=>e.request===p))
    entries.push({role:"记录",text:p.tool,preview:p.preview,request:p});
  return entries;
}

// 轨迹的下标指向实际对话行，合并同组读取后不能直接使用后端行号。
export function trajectory(entries:Entry[], marks:State["marks"]) {
  const items:{row:Entry; index:number}[]=[];
  let i=0;
  for (const m of marks) {
    if (m.preview!=null || m.text==="开始执行" && entries[i]?.source===m.at && entries[i].role==="你") continue;
    while (i<entries.length && (entries[i].source??Infinity)<m.at) items.push({row:entries[i],index:i++});
    items.push({row:{role:"记录",text:m.text},index:-1});
  }
  while(i<entries.length) {
    const row=entries[i];
    items.push({row,index:i++});
    if(row.request) items.push({row:{role:"记录",text:"等待审批"},index:-1});
  }
  // 与差异相邻的说明保留在同一事件的详情里，定位仍指向原始差异。
  let turn=0;
  const steps:typeof items=[];
  for(const {row,index} of items) {
    const prior=steps.at(-1)?.row;
    if(row.preview!=null && prior?.role==="助手") {
      steps.pop();
      steps.push({row:{...row,explanation:prior.text},index});
    } else steps.push({row:row.role==="你"?{...row,turn:++turn}:row,index});
  }
  return steps;
}

function Details(p:{row:Row}) {
  return <View selectable class={"p-3 rounded-lg gap-2 "+soft}>
    {p.row.detail && <Text class={"text-sm font-mono "+ink}>{p.row.detail}</Text>}
    {p.row.ms!=null && <Text class={"text-xs "+muted}>{p.row.ms+" ms"}</Text>}
    <Text class={"text-sm font-mono "+ink}>{p.row.output??"执行中"}</Text>
  </View>;
}

function Tool(p:{row:Entry; open:boolean; toggle:()=>void}) {
  return <View class="mb-[10px] gap-1">
    <View class="items-start">
      <Btn label={p.row.reads?"已查看 "+p.row.reads.length+" 个文件":p.row.text+(p.row.output==null?" · 执行中":p.open?" · 收起":" · 查看结果")}
        extra="h-7 px-[5px] gap-[6px]" icon={p.row.reads?"file":"terminal"} size={15}
        expanded={p.open} run={p.toggle}/>
    </View>
    {p.open && <Scroll class="max-h-[240px]"><View class="gap-1">{(p.row.reads??[p.row]).map(row=><Details row={row}/>)}</View></Scroll>}
  </View>;
}

export function Patch(p:{row:Entry; disabled:boolean; plan:boolean; answer:(r:Prompt,c:Decision)=>void; trace:()=>void; files:()=>void}) {
  const folded=signal<string>(), more=signal<Prompt>(), confirm=signal<Decision>();
  const open=computed(()=>folded()!==p.row.preview);
  const edit=computed(()=>p.row.text==="edit");
  const file=computed(()=>edit() || p.row.text==="write");
  const title=computed(()=>file()?p.row.preview!.split("\n")[0].replace(/^(编辑|写入) /,""):p.row.text);
  const lines=computed(()=>p.row.preview!.split("\n").slice(file()?1:0));
  const active=computed(()=>p.row.request);
  const denied=computed(()=>p.row.output==="（用户已拒绝）");
  const result=signal<string>();
  let code:ViewRef | undefined;
  function decide(choice:Decision) {
    const request=active();
    if (!request || p.disabled) return;
    if (choice==="always" || choice==="scoped") {
      if (confirm()!==choice || more()!==request) { confirm.set(choice); return; }
    }
    p.answer(request,choice);
  }
  return <View class="mt-[13px]">
    <View class={"rounded-[14px] border overflow-hidden "+edge+" "+surface}>
      <Button testID="patch-title" accessibilityLabel={title()} accessibilityState={{expanded:open()}}
        tooltip={<Tooltip class="bg-zinc-800 rounded-lg px-3 py-1 max-w-96"><Text class="text-xs text-white">{p.row.preview!.split("\n")[0]+" · 序号为预览内行号"}</Text></Tooltip>}
        class={"flex-row items-center px-[14px] h-10 gap-[8px] w-full "+soft+" "+hover}
        onPress={()=>folded.set(open()?p.row.preview:undefined)}>
        <Icon name={open()?"down":"next"} size={14}/>
        {file() && <Icon name="file" size={15}/>}
        <Text style={{fontFamily:mono,numberOfLines:1}} class={"flex-1 text-[13px] "+ink}>{title()}</Text>
        {edit() && <View class="flex-row gap-2">
          <Text class="text-xs text-[#197554] dark:text-[#73d5a7]">{"+"+lines().filter(l=>l.startsWith("+")).length}</Text>
          <Text class="text-xs text-[#bf4041] dark:text-[#ff989a]">{"−"+lines().filter(l=>l.startsWith("-")).length}</Text>
        </View>}
      </Button>
      {open() && <Scroll class={"border-t max-h-[228px] "+line}>
        <Scroll horizontal>
          <View ref={node=>{code=node}} selectable class="py-[9px] min-w-full">
            {lines().map((l,i)=>{
              const sign=edit() && /^[+ -]/.test(l)?l[0]:"";
              const color=sign==="+"?"text-[#197554] dark:text-[#73d5a7]":sign==="-"?"text-[#bf4041] dark:text-[#ff989a]":ink;
              return <View class={"flex-row h-6 items-center pr-3 "+(sign==="+"?"bg-[#ebf9f1] dark:bg-[#1c372b]":
                sign==="-"?"bg-[#fff1f1] dark:bg-[#3b2628]":"")}>
                <Text style={{fontFamily:mono}} class={"text-xs text-right w-[42px] pr-3 "+hint}>{String(i+1)}</Text>
                {edit() && <Text testID={"diff-sign-"+i} style={{fontFamily:mono}} class={"text-[13px] w-5 "+color}>{sign}</Text>}
                <Text style={{fontFamily:mono}} class={"text-[13px] "+color}>{l.slice(sign.length)}</Text>
              </View>;
            })}
          </View>
        </Scroll>
      </Scroll>}
      {active() && <View class={"border-t py-[11px] px-[13px] gap-2 "+line}>
        {more()===active() && !active()?.once && <View class="gap-1">
          <Text class="text-xs text-orange-700 dark:text-orange-300">扩大授权后，本会话内不再逐次询问。再次点击确认。</Text>
          <View class="flex-row flex-wrap">
            {!!active()?.scope && <Btn label={(confirm()==="scoped"?"确认 · ":"")+active()!.scope} disabled={p.disabled} run={()=>decide("scoped")}/>}
            <Btn label={confirm()==="always"?"确认 · 本会话全部允许":"本会话全部允许"} disabled={p.disabled} run={()=>decide("always")}/>
          </View>
        </View>}
        <View class="flex-row items-center gap-[7px] flex-wrap">
          <Icon name="shield" tone="orange" size={16}/>
          <Text class={"text-[13px] "+ink}>{p.plan?"只读规划，仅可拒绝":file()?"允许写入这个文件吗？":"允许执行 "+p.row.text+" 吗？"}</Text>
          <View class="flex-1"/>
          {!active()?.once && !p.plan && <Btn label={more()===active()?"收起授权":"更多授权"} disabled={p.disabled}
            run={()=>{confirm.set(undefined);more.set(more()===active()?undefined:active())}}/>}
          <Btn id="deny" label="拒绝" text={"text-[13px] "+ink} extra={"w-[52px] h-[34px] border "+edge} disabled={p.disabled} run={()=>decide("deny")}/>
          <Btn id="allow" label="仅允许一次" primary icon="check" size={15} extra="w-[111px]" disabled={p.disabled || p.plan} run={()=>decide("allow")}/>
        </View>
      </View>}
      {!active() && p.row.output!=null && <View class={"border-t px-[13px] "+line}>
        <View class={"flex-row items-center "+(denied()?"h-[42px]":"h-[54px]")}>
          <View class="flex-1 min-w-0">
            <Btn label={denied()?"已拒绝本次操作":p.row.output || "查看工具回执"} icon="info" size={16} left extra="px-0"
              run={()=>result.set(result()===p.row.output?undefined:p.row.output)}/>
          </View>
          {file() && !denied() && <Btn label="查看变更" icon="redo" size={14} run={p.files}/>}
        </View>
        {result()===p.row.output && <Details row={p.row}/>}
      </View>}
    </View>
    <View class="mt-[9px] flex-row items-center gap-[5px]">
      {open() && <Btn label="选中差异" tip={"选中预览后按 "+shortcut("mod+c")+" 复制"} icon="select" size={15} extra="px-[7px] gap-[5px]" text={"text-xs "+muted} run={()=>code?.selectAll()}/>}
      <View class="flex-1"/>
      <Btn label="查看轨迹" icon="route" size={15} extra="px-[7px] gap-[5px]" text={"text-xs "+muted} run={p.trace}/>
    </View>
  </View>;
}

type MessageProps=Parameters<typeof Patch>[0] & {
  size:number; insert:(text:string)=>void; streaming:boolean;
  toolOpen:boolean; toggleTool:(source:number)=>void;
};

function MessageActions(p:{row:Entry; select:()=>void; insert:(text:string)=>void}) {
  const user=computed(()=>p.row.role==="你");
  return <View class="flex-row gap-px items-center">
    <Btn id={user()?"select-message":"select-answer"} label={"选中全文 · "+shortcut("mod+c")+" 复制"}
      icon="select" size={16} compact extra="w-7 h-7" run={p.select}/>
    {user()?<Btn id="reuse-message" label="放回输入框编辑" icon="edit" size={15} compact extra="w-7 h-7"
        run={()=>p.insert(p.row.text)}/>:
      <Btn id="quote-answer" label="引用回复" icon="quote" size={16} compact extra="w-7 h-7"
        run={()=>p.insert(p.row.text.replace(/^/gm,"> ")+"\n")}/>}
  </View>;
}

function Question(p:Pick<MessageProps,"row"|"size"|"insert">) {
  const over=signal(false), focused=signal(false);
  let bubble:ViewRef | undefined;
  return <View class="flex-row items-center justify-end gap-2 pt-1 pb-[18px]"
    onMouseEnter={()=>over.set(true)} onMouseLeave={()=>over.set(false)}
    onFocusIn={()=>focused.set(true)} onFocusOut={()=>focused.set(false)}>
    <View style={{opacity:over()||focused()?1:0}}><MessageActions row={p.row} insert={p.insert} select={()=>bubble?.selectAll()}/></View>
    <View ref={node=>{bubble=node}} selectable class={"shrink rounded-[18px] px-4 py-[10px] "+soft} style={{maxWidth:"81%"}}>
      <Text class={ink} style={{fontFamily:font,fontSize:p.size,lineHeight:p.size*1.58}}>{p.row.text}</Text>
    </View>
  </View>;
}

export function Message(p:MessageProps) {
  let answer:ViewRef | undefined;
  return <View>
    {p.row.preview!=null ? <Patch {...p}/> :
      p.row.role==="你" ? <Question {...p}/> :
      p.row.role==="工具" ? <Tool row={p.row} open={p.toolOpen} toggle={()=>p.toggleTool(p.row.source!)}/> :
      p.row.role==="记录" ? <View selectable><Text class={"py-1 text-sm "+muted}>{p.row.text}</Text></View> :
      <View class="pb-3">
        <TextView ref={v=>{answer=v.node}} selectable markdown={p.row.text} class={ink}
          styles={{paragraph:{fontSize:p.size,lineHeight:p.size*1.75,fontFamily:font},
            listItemContent:{fontSize:p.size,lineHeight:p.size*1.75,fontFamily:font}}}
          options={{streaming:p.streaming}} links="report"
          renderImage={img=><Text class={muted}>{img.alt || "图片"}</Text>}/>
        {!p.streaming && !!p.row.text && <View class="mt-[6px] -ml-[5px] items-start"><MessageActions row={p.row} insert={p.insert} select={()=>answer?.selectAll()}/></View>}
      </View>}
  </View>;
}

export function Trace(p:{row:Entry; index:number; locate:()=>void}) {
  const open=signal<number>();
  const waiting=computed(()=>p.row.role==="记录" && p.row.text==="等待审批");
  const title=computed(()=>p.row.preview!=null?(p.row.text==="edit"||p.row.text==="write"?"提出写入":"请求审批 · "+p.row.text):
    p.row.reads?"查看项目文件":p.row.role==="工具"?"调用 · "+p.row.text:p.row.role==="你"?"收到第 "+p.row.turn+" 轮任务":
    p.row.role==="助手"?"助手回复":waiting()?"等待审批":"执行记录");
  const detail=computed(()=>waiting()?"等待你决定是否允许本次操作。":p.row.preview?.split("\n")[0].replace(/^编辑 /,"") ||
    p.row.reads?.map(r=>r.detail).filter(Boolean).join(" · ") ||
    (p.row.role==="工具"?p.row.detail || p.row.output || "执行中":p.row.text));
  return <View class={"ml-3 border-l pl-[23px] gap-1 "+(p.row.preview!=null?"pb-[21px] ":"pb-[26px] ")+edge}>
    <View class={"absolute -left-3 w-[23px] h-[23px] items-center justify-center "+surface}>
      <Icon name={p.row.preview!=null?"diff":p.row.role==="你"?"add":p.row.role==="工具"?"file":"clock"} size={16} tone={waiting()?"orange":"dim"}/>
    </View>
    <View class="flex-row items-center gap-2 h-[22px]">
      <Text class={"text-sm font-semibold flex-1 "+ink}>{title()}</Text>
      {p.row.ms!=null && !p.row.reads && <Text class={"text-xs "+muted}>{p.row.ms+" ms"}</Text>}
      <Btn id={"trace-"+p.index} label={open()===p.index?"收起":"详情"} extra="h-[22px] px-1" text={"text-xs "+hint} run={()=>open.set(open()===p.index?undefined:p.index)}/>
      <Text class={"text-xs font-mono "+hint}>{String(p.index+1).padStart(2,"0")}</Text>
    </View>
    {open()===p.index && p.row.explanation && <Text class={ink}>{p.row.explanation}</Text>}
    {open()===p.index && p.row.role==="工具" ? (p.row.reads??[p.row]).map(r=><Details row={r}/>) :
      <View selectable><Text class={"text-[13px] "+muted} style={{lineHeight:21,numberOfLines:open()===p.index?undefined:1}}>
        {detail()}
      </Text></View>}
    {p.row.preview!=null && <View class="items-start pt-[3px]">
      <Btn label="查看差异" extra={"border w-[95px] h-[37px] "+edge} endIcon="arrow" size={14} text={"text-[13px] "+ink} run={p.locate}/>
    </View>}
  </View>;
}
