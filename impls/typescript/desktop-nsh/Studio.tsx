import { Canvas, colorScheme, keymap, platform, Path2D, Text, View } from "nsh";
import { Button, Tooltip } from "nsh/base";

export const ink="text-[#242427] dark:text-[#f3f3f4]";
export const muted="text-[#66676f] dark:text-[#b3b4bc]";
export const hint="text-[#787a82] dark:text-[#9b9ca5]";
export const surface="bg-white dark:bg-[#1d1e20]";
export const soft="bg-[#f5f5f6] dark:bg-[#27282c]";
export const selected="bg-[#eaeaec] dark:bg-[#35363b]";
export const line="border-[#e8e8eb] dark:border-[#313237]";
export const edge="border-[#dcdcde] dark:border-[#414249]";
export const hover="hover:bg-[#efeff0] dark:hover:bg-[#2d2e32] focus-visible:ring-2 focus-visible:ring-blue-500";
export const os=platform.os;
export const mac=os==="macos";
// Mac 和 Linux 交给系统按语言回退，避免把 Windows 字体带入其他宿主。
export const font=os==="windows"?"Segoe UI, Microsoft YaHei UI, Microsoft YaHei":undefined;
export const mono=mac?"Menlo":os==="linux"?"monospace":"Cascadia Code, Consolas, monospace";
export const shortcut=(key:string)=>keymap.label(key);
export const dark=()=>colorScheme()==="dark";
const colors={
  dim:["#66676f","#b3b4bc"], ink:["#242427","#f3f3f4"], inverse:["#ffffff","#1a1b1d"],
  orange:["#c45021","#ff9d69"],
};
type Tone=keyof typeof colors;
const color=(tone:Tone)=>colors[tone][dark()?1:0];

// 原型 24 × 24 线性图标，按原始 viewBox 缩放。
const paths={
  usage:"M4 3v17h17M9 15V9m5 6V5m5 10v-4",
  keyboard:"M4 5h16a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2M6 9h.2M10 9h.2M14 9h.2M18 9h.2M6 12h.2m3.8 0h.2m3.8 0h.2m3.8 0h.2M8 15h8",
  panel:"M4 4h16a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1M9 4v16",
  plus:"M5 12h14M12 5v14",
  down:"m6 9 6 6 6-6",
  next:"m9 6 6 6-6 6",
  back:"m15 6-6 6 6 6",
  arrow:"M4 12h16m-7-7 7 7-7 7",
  close:"M6 6l12 12M18 6 6 18",
  check:"M5 12l4.5 4.5L20 6",
  moon:"M21 13A9 9 0 1 1 11 3 7.5 7.5 0 0 0 21 13Z",
  sun:"M17 12a5 5 0 1 1-10 0 5 5 0 1 1 10 0M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19M5 19l1.5-1.5m11-11L19 5",
  search:"M17.5 10.5a7 7 0 1 1-14 0 7 7 0 1 1 14 0m-2 5 5.5 5.5",
  add:"M12 4H5a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2h13a2 2 0 0 0 2-2v-7M17 3l4 4-10 10-5 1 1-5z",
  clock:"M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M12 7v5l3 2",
  ok:"M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M8 12l3 3 5-6",
  info:"M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M12 11v5m0-9v.5",
  box:"m12 2 9 5v10l-9 5-9-5V7zM3 7l9 5 9-5m-9 5v10M7 5l9 5",
  file:"M5 2h9l5 5v15H5zM14 2v6h5M9 13h6M9 17h4",
  terminal:"M4 4h16a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1M7 9l3 3-3 3m6 0h4",
  play:"M7 4v16l13-8z",
  stop:"M6 6h12v12H6z",
  shield:"M12 2l8 3v6q0 7-8 11-8-4-8-11V5zM8.5 12l2.5 2.5 5-5",
  history:"M3 4v6h6M3 10a9 9 0 1 1 1 7M12 7v5l3 2",
  redo:"M3 4v6h6M3 10a9 9 0 1 1 1 7",
  select:"M3 8V5a2 2 0 0 1 2-2h3m8 0h3a2 2 0 0 1 2 2v3m0 8v3a2 2 0 0 1-2 2h-3m-8 0H5a2 2 0 0 1-2-2v-3M8 9h8M12 9v7m-2 0h4",
  quote:"M5 7h6v6c0 3-2 5-5 6l-1-2c2-1 3-2 3-4H5zM15 7h6v6c0 3-2 5-5 6l-1-2c2-1 3-2 3-4h-3z",
  route:"M9 6H6a2 2 0 0 0-2 2v10a2 2 0 1 0 2-2H4m0-4h13M14 3l3 3-3 3M9 6h8m0 6 3 3-3 3m3-3h-6",
  branch:"M8 5a2.5 2.5 0 1 1-5 0 2.5 2.5 0 1 1 5 0M8 19a2.5 2.5 0 1 1-5 0 2.5 2.5 0 1 1 5 0M21 12a2.5 2.5 0 1 1-5 0 2.5 2.5 0 1 1 5 0M5.5 8v8.5M6 7c1 5 4 5 10 5",
  folder:"M3 7V5a1.5 1.5 0 0 1 1.5-1.5H10l2.5 3H20A1.5 1.5 0 0 1 21.5 8v10.5A1.5 1.5 0 0 1 20 20H4a1.5 1.5 0 0 1-1.5-1.5V7Z",
  open:"M3 18V5a1.5 1.5 0 0 1 1.5-1.5H10l2.5 3H19A1.5 1.5 0 0 1 20.5 8v1.5M3 19l2.5-9h17l-2.8 9a1 1 0 0 1-1 .8H4z",
  bug:"M7 11a5 5 0 0 1 10 0v4a5 5 0 0 1-10 0zM9 7 7 4m8 3 2-3M7 10H4L2 8m5 6H2m5 3-4 3m14-10h3l2-2m-5 6h5m-5 3 4 3M12 13v7M7 10h10",
  code:"m7 7-5 5 5 5m10-10 5 5-5 5m-3-13-4 16",
  flask:"M9 3h6m-5 0v7l-6 9a1.5 1.5 0 0 0 1.4 2h13.2a1.5 1.5 0 0 0 1.4-2l-6-9V3M8 14h8",
  book:"M12 6C9 4 6 4 2 5v14c4-1 7-1 10 1 3-2 6-2 10-1V5c-4-1-7-1-10 1v14",
  settings:"m9.5 3 .7-1h3.6l.7 2 2.1 1.2 2.2-.4 1.9 3.1-1.4 1.8v2.6l1.4 1.8-1.9 3.1-2.2-.4-2.1 1.2-.7 2h-3.6l-.7-2-2.1-1.2-2.2.4-1.9-3.1 1.4-1.8V9.7L3.3 8l1.9-3.2 2.2.4L9.5 4zM15 11a3 3 0 1 1-6 0 3 3 0 1 1 6 0",
  more:"M6.5 12a1.5 1.5 0 1 1-3 0 1.5 1.5 0 1 1 3 0M13.5 12a1.5 1.5 0 1 1-3 0 1.5 1.5 0 1 1 3 0M20.5 12a1.5 1.5 0 1 1-3 0 1.5 1.5 0 1 1 3 0",
  pin:"m14 3 7 7-2 1-3 3v4l-1 1L5 9l1-1h4l3-3zM10 14l-7 7",
  unpin:"M3 3l18 18M12 6l2-3 7 7-3 2M7 8H6L5 9l10 10 1-1v-2M10 14l-7 7",
  archive:"M3 4h18v5H3zM5 9v10a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V9M10 13h4",
  edit:"M3 21h6L21 9l-6-6L3 15zM12 6l6 6",
  diff:"M12 3v18M3 9h6M6 6v6m9 3h6",
  send:"M12 19V5M6 11l6-6 6 6",
};
export function Icon(p:{name:keyof typeof paths; size?:number; tone?:Tone}) {
  return <Canvas class="shrink-0" style={{width:p.size??17,height:p.size??17}} draw={cx=>{
    const scale=(p.size??17)/24;
    cx.scale(scale,scale);
    cx.strokeStyle=cx.fillStyle=color(p.tone??"dim");
    cx.lineWidth=1.7;
    cx.lineCap=cx.lineJoin="round";
    const path=new Path2D(paths[p.name]);
    if (p.name==="stop" || p.name==="more") cx.fill(path);
    else cx.stroke(path);
  }}/>;
}

export function Brand(p:{small?:boolean}) {
  const size=p.small?23:27;
  return <View class="bg-[#242427] dark:bg-[#f3f3f4] rounded-lg" style={{width:size,height:size}}>
    <Canvas class="w-full h-full" draw={cx=>{
      cx.scale(size/28,size/28);
      cx.lineWidth=2.6;
      cx.lineCap=cx.lineJoin="round";
      cx.strokeStyle=color("inverse");
      cx.stroke(new Path2D("m6.7 8.5 5.6 5.4-5.6 5.4"));
      cx.strokeStyle="#fb8450";
      cx.stroke(new Path2D("M15 19.5h6"));
    }}/>
  </View>;
}

type Props={
  id?:string; label:string; run:()=>void; disabled?:boolean; primary?:boolean; active?:boolean; expanded?:boolean;
  icon?:keyof typeof paths; tone?:Tone; size?:number; compact?:boolean; left?:boolean;
  hint?:string; tip?:string; arrow?:boolean; endIcon?:keyof typeof paths; extra?:string; text?:string;
};
export function Btn(p:Props) {
  return <Button testID={p.id} accessibilityLabel={p.label}
    tooltip={p.compact||p.tip?<Tooltip class="bg-zinc-800 rounded-lg px-3 py-1 max-w-96"><Text class="text-xs text-white">{p.tip||p.label}</Text></Tooltip>:undefined}
    accessibilityState={{selected:p.active,expanded:p.expanded}} disabled={p.disabled} onPress={()=>p.run()}
    class={"flex-row gap-[7px] items-center rounded-lg disabled:opacity-50 focus-visible:ring-2 "+
      (p.left?"justify-start ":"justify-center ")+(p.compact?"w-8 ":"px-2 max-w-full ")+
      (p.primary?"bg-[#242427] dark:bg-[#f3f3f4] hover:opacity-80":p.active?selected:hover)+
      " "+(p.extra||"")+(p.extra?.match(/(^| )h-/)?"":" h-8")}>
    {p.icon && <Icon name={p.icon} size={p.size} tone={p.primary?"inverse":p.tone}/>}
    {!p.compact && <Text style={{numberOfLines:1,fontFamily:font}} class={"shrink "+
      (p.text||"text-[13px] "+(p.primary?"text-white dark:text-[#1a1b1d] font-semibold":p.active?ink:muted))}>{p.label}</Text>}
    {p.expanded!=null && <Icon name={p.expanded?"down":"next"} size={13}/>}
    {p.arrow && <Icon name="down" size={13}/>}
    {p.endIcon && <Icon name={p.endIcon} size={p.size}/>}
    {p.hint && <Text class={"ml-auto text-[11px] "+hint}>{p.hint}</Text>}
  </Button>;
}

// 缩略图只使用示意线条，避免把真实会话或模型信息带进预览。
export function ThemePreview(p:{scheme:"light"|"dark"|"system"}) {
  const night=p.scheme==="dark", rail=p.scheme!=="light";
  return <View class={"flex-row h-[82px] rounded-[9px] overflow-hidden border "+edge+(night?" bg-[#222327]":" bg-white")}>
    <View class={"w-[29%] p-[6px] gap-[5px] "+(rail?"bg-[#323339]":"bg-[#f3f3f5]")}>
      <View class={"h-[6px] rounded-sm "+(rail?"bg-[#62636b]":"bg-[#dcdde1]")}/>
      {[1,2,3].map(i=><View class={"h-[3px] rounded-full "+(rail?"bg-[#505158]":"bg-[#dcdde1]")} style={{width:i===2?"65%":"86%"}}/>)}
    </View>
    <View class="flex-1 py-[10px] px-[10px] gap-1">
      <View class={"w-[50%] self-end h-[11px] rounded-md "+(night?"bg-[#48494f]":"bg-[#e9e9ec]")}/>
      <View class={"mt-1 w-[85%] h-[3px] rounded-full "+(night?"bg-[#878890]":"bg-[#babcc3]")}/>
      <View class={"w-[61%] h-[3px] rounded-full "+(night?"bg-[#616269]":"bg-[#d7d8dc]")}/>
      <View class={"mt-auto border rounded-[6px] h-[15px] p-[3px] items-end "+(night?"border-[#56575c]":"border-[#dedfe2]")}>
        <View class={"w-[7px] h-[7px] rounded-full "+(night?"bg-white":"bg-[#28292c]")}/>
      </View>
    </View>
  </View>;
}
