import { build } from "vite";
import react from "@vitejs/plugin-react";
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { mkdtempSync, readFileSync, rmSync, mkdirSync, copyFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import os from "node:os";
import sharp from "sharp";

const root = fileURLToPath(new URL("../",import.meta.url));
const fixtures = path.join(root,"tests/fixtures/mygo-ui");
const input = path.resolve(process.env.BINY_MYGO_FIXTURE ?? path.join(fixtures,"chat.json"));
const tmp = mkdtempSync(path.join(os.tmpdir(),"mygo-compare-"));
const baseline = path.join(fixtures,"baseline");
const read = file => JSON.parse(readFileSync(file,"utf8"));
try {
  if (process.argv.includes("--update")) {
    if (process.env.BINY_MYGO_FIXTURE) throw Error("只允许用默认数据更新基线");
    const renderer = path.join(root,"src/desktop/renderer");
    await build({configFile:false,root:renderer,base:"./",logLevel:"error",publicDir:false,
      plugins:[react(),{name:"fixture",transformIndexHtml:{order:"pre",handler: html => html.replace('<script type="module" src="/src/main.tsx">','<script type="module" src="/fixture.js"></script><script type="module" src="/src/main.tsx">')}}],
      resolve:{alias:{"/fixture.js":path.join(fixtures,"setup.js"),"fixture-input":input}},
      build:{outDir:path.join(tmp,"renderer"),minify:false}});
    execFileSync(createRequire(import.meta.url)("electron"),[path.join(fixtures,"electron.cjs"),path.join(tmp,"renderer/index.html"),input,tmp],
      {env:{HOME:tmp,PATH:process.env.PATH,LANG:"zh_CN.UTF-8"},stdio:"inherit",timeout:30000});
    mkdirSync(baseline,{recursive:true});
    for (const file of ["electron.json","electron.png","chat.json"]) copyFileSync(file==="chat.json"?input:path.join(tmp,file),path.join(baseline,file));
  }
  if (JSON.stringify(read(input))!==JSON.stringify(read(path.join(baseline,"chat.json")))) throw Error("快照数据不匹配，不能跨数据比较");
  execFileSync("go",["test","./internal/app","-run","^TestChatFixture$","-count=1"],{cwd:path.join(root,"native/mygo-desktop"),stdio:"inherit",env:{...process.env,BINY_MYGO_FIXTURE:input,BINY_MYGO_SHOTS:tmp}});
  const a=read(path.join(baseline,"electron.json")), b=read(path.join(tmp,"mygo.json"));
  for(const [key,box] of Object.entries(a)){
    const delta = Object.keys(box).map(k=>Math.round((b[key][k]-box[k])*10)/10);
    console.log(key,delta);
    if(delta.some(x=>!Number.isFinite(x)||Math.abs(x)>(key==="user"?12:3))) process.exitCode=1;
  }
  const pixels = async p => sharp(p).removeAlpha().raw().toBuffer({resolveWithObject:true});
  const [old,next] = await Promise.all([pixels(path.join(baseline,"electron.png")),pixels(path.join(tmp,"mygo.png"))]);
  if (old.info.width!==next.info.width || old.info.height!==next.info.height) throw Error("截图尺寸不一致");
  let count=0;
  for(let i=0;i<old.data.length;i+=3) if([0,1,2].some(j=>Math.abs(old.data[i+j]-next.data[i+j])>24)) count++;
  const fraction=count/(old.info.width*old.info.height);
  console.log("pixelDiffFraction",fraction);
  if(fraction>0.05) console.warn("像素差超过 5%，留待人工检查");
} finally {rmSync(tmp,{recursive:true,force:true});}
