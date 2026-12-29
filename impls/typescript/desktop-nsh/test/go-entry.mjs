// 仅供 node --test --import 使用。复用 tcode 的真实 CLI 用例，只替换启动入口和环境变量名。
import childProcess from "node:child_process";
import { syncBuiltinESMExports } from "node:module";
import { resolve, isAbsolute, relative } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
const cli = fileURLToPath(new URL("../../bin/tcode.js",import.meta.url));
const fixture = fileURLToPath(new URL("../../test/web-fixture.mjs",import.meta.url));
const exe = process.env.GCODE_EXE || fileURLToPath(new URL("../.nsh/gcode.exe",import.meta.url));
const original = childProcess.spawn;
childProcess.spawn=function(command,args,options) {
  if(command!==process.execPath || !args?.[0]) return original(command,args,options);
  const file=resolve(options?.cwd || process.cwd(),args[0]);
  if(file!==cli && file!==fixture) return original(command,args,options);
  const env={...options.env};
  const data=env.TCODE_DATA_DIR;
  const local=relative(tmpdir(),data);
  if(!isAbsolute(exe)||!isAbsolute(data)||!local||local.startsWith("..")||isAbsolute(local)) throw Error("契约测试必须在独立临时目录中运行");
  for(const key of Object.keys(env)) if(key.startsWith("GCODE_")) delete env[key];
  for(const [k,v] of Object.entries(env)) if(k.startsWith("TCODE_")) env["GCODE_"+k.slice(6)]=v;
  env.GCODE_KEYSTORE="off";
  env.USERPROFILE=env.HOME=data;
  env.GIT_CEILING_DIRECTORIES=tmpdir();
  if(file===fixture) return original(exe,["web"],{...options,cwd:env.TCODE_TEST_WORKSPACE,env,windowsHide:true});
  return original(exe,args.slice(1),{...options,env,windowsHide:true});
};
syncBuiltinESMExports();
