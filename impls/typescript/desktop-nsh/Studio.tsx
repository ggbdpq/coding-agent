import { Canvas, colorScheme, Path2D, pixelRatio, Text, View } from "nsh";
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
export const font="Segoe UI, Microsoft YaHei UI, Microsoft YaHei";
export const mono="Cascadia Code, Consolas, monospace";
export const dark=()=>colorScheme()==="dark";
const colors={
  dim:["#66676f","#b3b4bc"], ink:["#242427","#f3f3f4"], inverse:["#ffffff","#1a1b1d"],
  blue:["#3e69be","#8db1ff"], orange:["#c45021","#ff9d69"], green:["#197554","#73d5a7"], purple:["#8760c2","#b9a0ee"],
};
type Tone=keyof typeof colors;
const color=(tone:Tone)=>colors[tone][dark()?1:0];

// 原型 24 × 24 线性图标，按原始 viewBox 缩放。
const paths={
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
  copy:"M9 9h12v12H9zM15 6V3H3v12h3",
  route:"M9 6H6a2 2 0 0 0-2 2v10a2 2 0 1 0 2-2H4m0-4h13M14 3l3 3-3 3M9 6h8m0 6 3 3-3 3m3-3h-6",
  branch:"M8 5a2.5 2.5 0 1 1-5 0 2.5 2.5 0 1 1 5 0M8 19a2.5 2.5 0 1 1-5 0 2.5 2.5 0 1 1 5 0M21 12a2.5 2.5 0 1 1-5 0 2.5 2.5 0 1 1 5 0M5.5 8v8.5M6 7c1 5 4 5 10 5",
  folder:"M3 7V5a1.5 1.5 0 0 1 1.5-1.5H10l2.5 3H20A1.5 1.5 0 0 1 21.5 8v10.5A1.5 1.5 0 0 1 20 20H4a1.5 1.5 0 0 1-1.5-1.5V7Z",
  open:"M3 18V5a1.5 1.5 0 0 1 1.5-1.5H10l2.5 3H19A1.5 1.5 0 0 1 20.5 8v1.5M3 19l2.5-9h17l-2.8 9a1 1 0 0 1-1 .8H4z",
  bug:"M7 11a5 5 0 0 1 10 0v4a5 5 0 0 1-10 0zM9 7 7 4m8 3 2-3M7 10H4L2 8m5 6H2m5 3-4 3m14-10h3l2-2m-5 6h5m-5 3 4 3M12 13v7M7 10h10",
  code:"m7 7-5 5 5 5m10-10 5 5-5 5m-3-13-4 16",
  flask:"M9 3h6m-5 0v7l-6 9a1.5 1.5 0 0 0 1.4 2h13.2a1.5 1.5 0 0 0 1.4-2l-6-9V3M8 14h8",
  book:"M12 6C9 4 6 4 2 5v14c4-1 7-1 10 1 3-2 6-2 10-1V5c-4-1-7-1-10 1v14",
  settings:"m9.5 3 .7-1h3.6l.7 2 2.1 1.2 2.2-.4 1.9 3.1-1.4 1.8v2.6l1.4 1.8-1.9 3.1-2.2-.4-2.1 1.2-.7 2h-3.6l-.7-2-2.1-1.2-2.2.4-1.9-3.1 1.4-1.8V9.7L3.3 8l1.9-3.2 2.2.4L9.5 4zM15 11a3 3 0 1 1-6 0 3 3 0 1 1 6 0",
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
    if (p.name==="stop") cx.fill(path);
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

// 只用绝对坐标，缩放时按物理像素取整，保留原型的 crispEdges 效果。
const mascot=[
  ["#82726121","M14 77H111V80H103V83H22V80H14z"],
  ["#363745","M57 9H61V20H57z"],
  ["#F46C36","M54 3H64V12H54z"],
  ["#FFB482","M55 4H59V7H55z"],
  ["#D65529","M30 26H35V47H30zM83 26H88V47H83zM36 52H82V64H85V74H76V79H67V67H49V79H38V74H31V62H36z"],
  ["#D65529","M24 29H30V43H24zM88 29H94V43H88z"],
  ["#FF8850","M33 20H38V16H80V20H85V51H80V55H38V51H33z"],
  ["#FFAC6D","M38 16H80V20H38zM33 20H38V29H33zM24 29H30V33H24zM88 29H94V33H88z"],
  ["#F56A32","M80 20H85V51H80V55H38V51H80z"],
  ["#292D3B","M41 25H77V28H80V44H77V47H41V44H38V28H41z"],
  ["#44495B","M41 25H77V28H41zM38 28H41V34H38z"],
  ["#FFF6E4","M47 31H52V40H47zM66 31H71V40H66z"],
  ["#F67548","M43 41H50V43H43zM68 41H75V43H68z"],
  ["#FF8B51","M37 58H78V69H37zM26 57H34V69H26zM26 63H40V70H26zM38 71H47V79H38z"],
  ["#FFB782","M26 58H30V64H26zM38 71H46V74H38z"],
  ["#3D4352","M52 56H101V76H98V79H36V75H52z"],
  ["#656B7E","M55 52H102V74H99V76H55z"],
  ["#929AAD","M55 52H102V55H55zM99 55H102V72H99zM37 74H55V76H37z"],
  ["#FFF","M71 60H74V62H76V64H78V66H76V68H74V70H71V67H73V65H74V64H73V62H71zM79 68H86V70H79z"],
  ["#FF9459","M12 16H15V20H19V23H15V27H12V23H8V20H12zM103 31H106V35H110V38H106V42H103V38H99V35H103z"],
  ["#A89CDF","M99 14H103V18H99zM10 52H14V56H10z"],
];
export function Mascot(p:{small:boolean}) {
  return <Canvas testID="mascot" style={{width:p.small?80:112,height:p.small?57:79.5}} draw={cx=>{
    const ratio=pixelRatio();
    const scale=(p.small?80:112)*ratio/124;
    for (const [fill,d] of mascot) {
      cx.fillStyle=fill;
      cx.fill(new Path2D(d.replace(/\d+/g,n=>String(Math.round(Number(n)*scale)/ratio))));
    }
  }}/>;
}

type Props={
  id?:string; label:string; run:()=>void; disabled?:boolean; primary?:boolean; active?:boolean;
  icon?:keyof typeof paths; tone?:Tone; size?:number; compact?:boolean; left?:boolean;
  hint?:string; tip?:string; arrow?:boolean; endIcon?:keyof typeof paths; extra?:string; text?:string;
};
export function Btn(p:Props) {
  return <Button testID={p.id} accessibilityLabel={p.label}
    tooltip={p.compact||p.tip?<Tooltip class="bg-zinc-800 rounded-lg px-3 py-1 max-w-96"><Text class="text-xs text-white">{p.tip||p.label}</Text></Tooltip>:undefined}
    accessibilityState={{selected:p.active}} disabled={p.disabled} onPress={()=>p.run()}
    class={"flex-row gap-[7px] items-center rounded-lg disabled:opacity-50 focus-visible:ring-2 "+
      (p.left?"justify-start ":"justify-center ")+(p.compact?"w-8 ":"px-2 max-w-full ")+
      (p.primary?"bg-[#242427] dark:bg-[#f3f3f4] hover:opacity-80":p.active?selected:hover)+
      " "+(p.extra||"")+(p.extra?.match(/(^| )h-/)?"":" h-8")}>
    {p.icon && <Icon name={p.icon} size={p.size} tone={p.primary?"inverse":p.tone}/>}
    {!p.compact && <Text style={{numberOfLines:1,fontFamily:font}} class={"shrink "+
      (p.text||"text-[13px] "+(p.primary?"text-white dark:text-[#1a1b1d] font-semibold":p.active?ink:muted))}>{p.label}</Text>}
    {p.arrow && <Icon name="down" size={13}/>}
    {p.endIcon && <Icon name={p.endIcon} size={p.size}/>}
    {p.hint && <Text class={"ml-auto text-[11px] "+hint}>{p.hint}</Text>}
  </Button>;
}
