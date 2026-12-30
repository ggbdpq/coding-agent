import { mount } from "nsh";
import { Workbench } from "../Workbench";
import { initial, type Publish, type State, type RuntimeClient } from "../runtime";

function fake(publish:Publish):RuntimeClient {
  const projectA=[{id:"one",title:"任务清单"},{id:"two",title:"单元测试"}];
  const projectB=[{id:"one",title:"整理组件",mtime:Date.now()}];
  const state = {...initial(), session:"one",ready:true,online:true,project:"项目 A",
    projects:[{name:"项目 A",path:"项目 A",available:true,sessions:projectA},
      {name:"项目 B",path:"项目 B",available:true,sessions:projectB},
      {name:"空项目",path:"空项目",available:true,sessions:[]},{name:"离线",path:"离线",available:false}],
    sessions:projectA,
    plan:false,commands:[{name:"plan",description:"规划"}],tools:["read","bash"],yolo:false,profiles:[{id:"dev",name:"本地配置",model:"loopback",hasApiKey:true}],
    title:"任务清单",
    rows:Array.from({length:1000},(_,i)=>({role:"你" as const,text:"历史 "+i}))};
  let current:State=state;
  function show(next:State) { current=next; publish(next); }
  show(state);
  let tick:ReturnType<typeof setInterval>;
  return {
    async reserve(){},
    async act(a) {
      if (a.kind==="command" && a.line==="/plan") publish({...state,plan:true});
      if (a.kind==="changes") publish({...state,changes:{files:[{path:"demo.ts",deleted:false,revertable:true}]}});
      if (a.kind==="project" || a.kind==="select") {
        const project=a.kind==="project"?a.path:a.workspace||current.project;
        if (project==="项目 A") return show(state);
        const empty=project==="空项目";
        show({...state,project,session:"one",title:empty?"新会话":"整理组件",
          sessions:empty?[]:projectB,
          rows:empty?[]:[{role:"你",text:"整理按钮"},
            {role:"工具",text:"read",detail:"Button.tsx",output:"按钮样式"},
            {role:"助手",text:"已整理\n保留焦点"}]});
      }
      if (a.kind==="rename" || a.kind==="archive" || a.kind==="pin") {
        const path=a.workspace??current.project;
        const update=(items:State["sessions"])=>items.map(s=>s.id!==a.id?s:
          a.kind==="rename"?{...s,title:a.title}:a.kind==="pin"?{...s,pinned:a.pinned}:{...s,archived:a.archived});
        show({...current,title:a.kind==="rename" && path===current.project && a.id===current.session?a.title:current.title,
          sessions:path===current.project?update(current.sessions):current.sessions,
          projects:current.projects.map(p=>p.path===path && p.sessions?{...p,sessions:update(p.sessions)}:p),
          rows:[...current.rows]});
      }
      if (a.kind==="new") show({...current,session:"fresh",title:"新会话",rows:[]});
      if (a.kind==="answer") publish({...state,rows:[{role:"记录",text:"决策 "+a.choice}]});
      if (a.kind==="profile" && a.id==="dev") publish({...state,model:{...state.model,name:"loopback"}});
      if (a.kind==="yolo") publish({...state,yolo:a.value});
      if (a.kind==="send" && a.text.startsWith("审批")) {
        const once = a.text.endsWith("一次");
        publish({...state,busy:true,canQueue:true,
          marks:a.text==="审批重复"?[0,1].map(at=>({at,id:"1",tool:"edit",text:"请求审批 · edit",preview:"编辑 demo.ts\n-a\n+b"})):[],
          pending:[{id:"1",tool:"edit",preview:"编辑 demo.ts\n-a\n+b",once,scope:once?undefined:"允许此类编辑"}],
          rows:[{role:"工具",text:"bash",call:"1",output:"已列出文件",detail:"git status",ms:24}]});
        return;
      }
      if(a.kind==="send"){
        let n = 0;
        publish({...state,busy:true,rows:[...state.rows,{role:"助手",text:"首段😀"}]});
        tick=setInterval(()=>{
          n++;
          if(n===50) clearInterval(tick);
          publish({...state,busy:n<50,rows:[...state.rows,{role:"助手",text:n===50?"首段😀完成":n<9?"首段😀":"片段 "+n}]});
        },90);
      }
    },
    close(){clearInterval(tick);}
  };
}
mount(()=><Workbench start={(_,publish)=>fake(publish)}/>);
