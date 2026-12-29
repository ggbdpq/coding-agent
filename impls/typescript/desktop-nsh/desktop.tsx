import { mount } from "nsh";
import { start } from "./host";
import { Workbench } from "./Workbench";

export function desktop(script:string,go:string) {
  mount(() => <Workbench start={(backend,publish,fail) => start(script,go,backend,publish,fail)} />);
}
