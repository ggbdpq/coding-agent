import { initial, type Action, type Backend, type Launcher, type RuntimeClient, type State } from "./runtime.ts";

export type Desktop = {
  state:State; active?:Backend; target?:Backend; failed?:Backend; error:string;
  writing:boolean; preparing:boolean;
};
export const empty = ():Desktop=>({state:initial(),error:"",writing:false,preparing:false});

export function controller(start:Launcher, render:(view:Desktop)=>void, remember:(b:Backend)=>void, timeout=15000) {
  let view = empty(), generation = 0, closed = false, cancelled = false;
  let client:RuntimeClient | undefined, timer:ReturnType<typeof setTimeout> | undefined;
  function update(patch:Partial<Desktop>) {
    view = {...view,...patch};
    render(view);
  }
  function stop() {
    generation++;
    clearTimeout(timer);
    client?.close();
    client = undefined;
  }
  function launch(target:Backend, fallback?:Backend, warning="") {
    stop();
    const current = generation;
    update({...empty(),active:undefined,failed:undefined,target,error:warning});
    function fail(message:string) {
      if (current !== generation) return;
      const error = [warning,target+" · "+message].filter(Boolean).join("。");
      if (!view.active && fallback) return launch(fallback,undefined,error);
      stop();
      update({...empty(),active:undefined,target:undefined,failed:target,error,state:{...initial(),status:"连接失败"}});
    }
    timer = setTimeout(()=>fail("启动或握手超时"),timeout);
    const next = start(target,state=>{
      if (current !== generation) return;
      if (!view.active) {
        if (!state.online) return;
        clearTimeout(timer);
        update({state,active:target,target:undefined});
        remember(target);
      } else {
        update({state});
        void prepare();
      }
    },fail);
    if (current === generation) client = next;
    else next.close();
  }
  function idle() {
    const s = view.state;
    return s.online && !s.busy && !s.pending.length && !s.queued && !view.writing;
  }
  async function prepare() {
    const {target,active} = view;
    if (!target || !active || !client || view.error || view.preparing || !idle()) return;
    const current = generation;
    cancelled = false;
    update({preparing:true});
    let error = "";
    try {
      await client.reserve("prepare");
      if (current !== generation) return;
      if (!cancelled && idle()) return launch(target,active);
      if (!cancelled) error = "状态已变化，暂未切换";
    } catch (e) {
      if (current !== generation) return;
      if (e === 409) {
        update({target:undefined,preparing:false,error:"仍有请求或自动化在运行，请稍后再试"});
        return;
      }
      error = "无法确认空闲，暂未切换";
    }
    await release(error);
  }
  async function release(error:string) {
    const current = generation;
    try {
      await client!.reserve("cancel");
      if (current === generation) update({target:undefined,preparing:false,error});
    } catch {
      if (current === generation) update({preparing:false,error:"撤销状态未知，请重新取消切换"});
    }
  }
  function cancel() {
    if (!view.active || !view.target) return;
    if (view.preparing) cancelled = true;
    else if (view.error) {
      update({preparing:true});
      void release("");
    } else update({target:undefined});
  }
  function choose(target:Backend) {
    if (closed || view.target || view.writing || view.active === target) return;
    if (!view.active) return launch(target);
    update({target,error:""});
    void prepare();
  }
  async function act(action:Action) {
    if (!client || view.writing || view.preparing || !view.active || !view.state.online ||
        (view.target && (view.error || !["stop","answer","cancel"].includes(action.kind)))) return false;
    const current = generation;
    update({writing:true,error:""});
    try {
      await client.act(action);
      return current === generation;
    } catch (e) {
      if (current === generation) update({error:(e as Error).message,target:undefined});
      return false;
    } finally {
      if (current === generation) {
        update({writing:false});
        void prepare();
      }
    }
  }
  return {choose,cancel,act,close(){closed=true;stop()}};
}
