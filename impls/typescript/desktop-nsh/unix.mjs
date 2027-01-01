// macOS 与 Linux 共用一套暂存和授权逻辑。所有命令用参数数组，路径允许空格和中文。
import { execFileSync } from "node:child_process";
import { copyFileSync, cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { basename, delimiter, dirname, join } from "node:path";

const ui=import.meta.dirname;
const target={darwin:"macos",linux:"linux"}[process.platform];
const mode=process.argv[2];
if (!target || !["run","test","package"].includes(mode)) throw Error("在 macOS 或 Linux 使用 node unix.mjs run|test|package");
const [major,minor]=process.versions.node.split(".").map(Number);
if (major!==24 || minor<21 || process.version.includes("-")) throw Error("需要 Node >=24.21.0 且 <25");

const cache=join(ui,".nsh");
mkdirSync(cache,{recursive:true});
const stage=mkdtempSync(join(cache,"unix-"));
const out=join(cache,target);
const packaged=mode==="package";
const dialogue=mode==="test" && process.argv[3]==="--dialogue";
const backend=packaged?join(stage,"backend"):stage;
const go=join(backend,"gcode");
const env={...process.env};
try {
  mkdirSync(backend,{recursive:true});
  execFileSync("go",["build","-C",join(ui,"../../go"),"-trimpath","-o",go,"./cmd/gcode"],{
    stdio:"inherit",env:{...env,GOOS:process.platform,GOARCH:process.arch==="x64"?"amd64":process.arch}
  });
  const manifest=JSON.parse(readFileSync(join(ui,"nsh.json"),"utf8"));
  for (const file of readdirSync(ui)) {
    if (/\.tsx?$/.test(file) && file!==(packaged?"Dev.tsx":"App.tsx")) copyFileSync(join(ui,file),join(stage,file));
  }
  const args=["--target",target];
  const python=execFileSync("python3.13",["-I","-B","-S","-c",
    "import sys,os; assert sys.version_info[:2]==(3,13); print(os.path.realpath(sys.executable))"],{encoding:"utf8"}).trim();
  execFileSync(python,["-I","-B","-S",join(ui,"build_native.py"),backend],{stdio:"inherit"});
  if (packaged) {
    execFileSync(python,["-I","-B","-S",join(ui,"bundle_python.py"),backend],{stdio:"inherit"});
    // Finder 启动不依赖 shell 的 PATH，包内程序走 NSH 自带的 asset 授权。
    const license=join(dirname(process.execPath),"../LICENSE");
    if (!existsSync(license)) throw Error("请使用带 LICENSE 的官方 Node 24 二进制发行包打包");
    copyFileSync(license,join(backend,"NODE-LICENSE"));
    copyFileSync(process.execPath,join(backend,"node"));
    copyFileSync(join(ui,"../package.json"),join(backend,"package.json"));
    mkdirSync(join(backend,"bin"));
    copyFileSync(join(ui,"../bin/tcode.js"),join(backend,"bin/tcode.js"));
    cpSync(join(ui,"../src"),join(backend,"src"),{recursive:true,filter(path){
      if (basename(path).startsWith(".") || basename(path)==="node_modules") return false;
      const file=lstatSync(path);
      return file.isDirectory() || (file.isFile() && (path.endsWith(".ts") || path.endsWith("/shell/web.html")));
    }});
    // 仅打包子进程使用预构建运行时，避免在临时目录重编 Rust。
    const dirs=env.PATH.split(delimiter);
    env.PATH=dirs.filter(dir=>!existsSync(join(dir,"cargo")) || existsSync(join(dir,"nsh"))).join(delimiter);
    // Debian 会把 cargo 与 tar 放在同一目录。不恢复整个 PATH，只补打包工具。
    if (target==="linux") {
      const tools=join(stage,".tools");
      mkdirSync(tools);
      for (const name of ["tar","gzip"]) {
        const dir=dirs.find(d=>existsSync(join(d,name)));
        if (!dir) throw Error("Linux 打包需要 "+name);
        symlinkSync(join(dir,name),join(tools,name));
      }
      env.PATH+=delimiter+tools;
    }
    manifest.assets=["backend"];
    manifest.capabilities.process={execute:[],env:["TCODE_DATA_DIR","TCODE_KEYSTORE","GCODE_DATA_DIR","GCODE_KEYSTORE","PCODE_DATA_DIR","RCODE_DATA_DIR","CCODE_DATA_DIR"]};
    args.push("--out",out);
    if (target==="macos") args.push("--sign","-");
  } else {
    manifest.entry="Dev.tsx";
    env.TCODE_NSH_NODE=process.execPath;
    env.TCODE_NSH_CLI=join(ui,"../bin/tcode.js");
    env.GCODE_NSH_CLI=go;
    env.PCODE_NSH_PYTHON=python;
    env.PCODE_NSH_CLI=join(backend,"pcode_nsh.py");
    manifest.capabilities.process.env.push("PCODE_NSH_PYTHON","PCODE_NSH_CLI","PCODE_DATA_DIR","RCODE_DATA_DIR","CCODE_DATA_DIR");
    manifest.capabilities.process.execute=[process.execPath,go,python,join(backend,"rcode"),join(backend,"ccode/ccode")];
    if (mode==="test") {
      manifest.id+=".test";
      env.TCODE_DATA_DIR=join(stage,"ts-data");
      env.GCODE_DATA_DIR=join(stage,"go-data");
      env.PCODE_DATA_DIR=join(stage,"py-data");
      env.RCODE_DATA_DIR=join(stage,"rs-data");
      env.CCODE_DATA_DIR=join(stage,"cs-data");
      for (const data of [env.TCODE_DATA_DIR,env.GCODE_DATA_DIR,env.PCODE_DATA_DIR,env.RCODE_DATA_DIR,env.CCODE_DATA_DIR]) {
        mkdirSync(data);
        writeFileSync(join(data,"config.json"),JSON.stringify({workspace:data===env.PCODE_DATA_DIR?join(ui,"../../python"):dirname(ui)}));
      }
      copyFileSync(join(ui,"test/unix.template"),join(stage,"Live.test.tsx"));
      args.push("--verbose");
    } else args.push("--release");
  }
  writeFileSync(join(stage,"nsh.json"),JSON.stringify(manifest));
  const entry={package:".",run:"Dev.tsx",test:"Live.test.tsx"}[mode];
  if (dialogue) {
    execFileSync(process.execPath,[join(ui,"test/dialogue.mjs"),target,...process.argv.slice(4,6),out],
      {cwd:stage,env,stdio:"inherit"});
  } else execFileSync("nsh",[mode,entry,...args],{cwd:stage,env,stdio:"inherit"});
  if (mode==="test" && !dialogue) {
    mkdirSync(out,{recursive:true});
    for (const png of ["typescript.png","go.png","python.png","rust.png","csharp.png","return.png","tools.png","rust-tools.png","csharp-tools.png"]) copyFileSync(join(stage,png),join(out,png));
  }
} finally {
  rmSync(stage,{recursive:true,force:true});
}
