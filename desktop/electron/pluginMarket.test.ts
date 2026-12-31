import {createHash} from "node:crypto";
import {mkdtemp,rm,readFile} from "node:fs/promises";
import path from "node:path";
import {tmpdir} from "node:os";
import {expect,it} from "vitest";
import {PluginLibrary} from "./pluginLibrary";
import {PluginMarket} from "./pluginMarket";
const revision="a".repeat(40),repo="sample/public";
const text="---\nname: example\ndescription: Test plugin\n---\nContent";
const base="plugins/notes/";
const skill=base+"skills/example/SKILL.md";
const choice={name:"notes",skills:["example"],repo,revision};
function fixture(overrides:{badContent?:boolean;link?:boolean;badName?:boolean;unsafe?:boolean;bulk?:boolean}={}){
  const resources:Record<string,string>={
    ".agents/plugins/marketplace.json":JSON.stringify({plugins:[
      {name:"notes",source:{source:"local",path:"./plugins/notes"}},
      {name:"external",source:{source:"url",url:"https://example.org"}},
      {name:"blocked",policy:{installation:"NOT_AVAILABLE"},source:"./plugins/notes"},
      {name:"cloud",policy:{authentication:"ON_INSTALL"},source:"./plugins/notes"}
    ]}),
    [base+".codex-plugin/plugin.json"]:JSON.stringify({name:overrides.badName?"wrong":"notes",skills:"./skills/",version:"1.2.0"}),
    [base+"hooks/index.js"]:"ignored",
    [skill]:text,
    [base+"skills/other/SKILL.md"]:text.replace("example","other"),
    ...(overrides.unsafe?{[base+"skills/example/../../outside"]:"no"}:{})
  };
  if(overrides.bulk)for(let n=0;n<9;n++)resources[base+"skills/example/reference"+n+".md"]="guide "+n;
  const tree=Object.entries(resources).map(([path,value])=>({path,type:"blob",mode:overrides.link&&path===skill?"120000":"100644",
    size:value.length,sha:createHash("sha1").update("blob "+value.length+"\0"+value).digest("hex")}));
  const fetched:string[]=[];
  const api={metadata:async(_repo:string,sha?:string)=>sha?Buffer.from(JSON.stringify({truncated:false,tree})):Buffer.from(revision),
    publicBlob:async(_repo:string,sha:string)=>{
      const file=tree.find(row=>row.sha===sha)!.path;
      fetched.push(file);
      return Buffer.from(overrides.badContent&&file===skill?text.replace("Content","Changed"):resources[file]);
    }};
  const market=new PluginMarket(api,async(input,init)=>{
    const url=new URL(String(input));
    expect(url.origin).toBe("https://raw.githubusercontent.com");
    expect(init?.redirect).toBe("error");
    expect(new Headers(init?.headers).has("Authorization")).toBe(false);
    const prefix="/"+repo+"/"+revision+"/";
    expect(url.pathname.startsWith(prefix)).toBe(true);
    const file=url.pathname.slice(prefix.length);
    if(file.endsWith("reference3.md"))throw new Error("Timeout");
    fetched.push(file);
    return new Response(overrides.badContent&&file===skill?text.replace("Content","Changed"):resources[file]);
  });
  return {market,fetched};
}
async function isolated(fn:(lib:PluginLibrary)=>Promise<void>){
  const root=await mkdtemp(path.join(tmpdir(),"market-test-"));
  try{await fn(new PluginLibrary(root));}finally{await rm(root,{recursive:true,force:true});}
}
const mutate=<T>(fn:()=>Promise<T>)=>fn();
it("uses anonymous CDN reads for bulk downloads and verifies the API fallback for an interrupted file",()=>isolated(async lib=>{
  const {market,fetched}=fixture({bulk:true});
  await market.browse(repo);
  await market.install(choice,lib,mutate);
  expect(fetched).toHaveLength(12);
  expect(fetched).toContain(base+"skills/example/reference3.md");
}));
it("installs only chosen skills at the displayed commit with opt-in activation",()=>isolated(async lib=>{
  const {market,fetched}=fixture();
  const result=await market.browse(repo);
  expect(result.entries.filter(item=>!item.reason).map(c=>c.name)).toEqual(["notes"]);
  expect(result.entries.some(item=>item.name==="blocked")).toBe(false);
  const items=await market.install(choice,lib,mutate);
  expect(fetched).toEqual([".agents/plugins/marketplace.json",base+".codex-plugin/plugin.json",skill]);
  expect(items.find(item=>item.name==="notes")).toMatchObject({origin:repo+"@"+revision,enabled:false,skills:["example"]});
  expect((await lib.native(new Set())).directories).toHaveLength(0);
  await lib.activate("notes",true,async summary=>summary.includes(revision));
  const [enabled]=(await lib.native(new Set())).directories;
  expect(await readFile(path.join(enabled,"example","SKILL.md"),"utf8")).toBe(text);
}));
it("rejects unsupported sources, stale selection, external URLs, unsafe paths and mutated files",()=>isolated(async lib=>{
  const {market}=fixture();
  for(const invalid of ["https://github.com/sample/public","../outside","x/..","x/y?token=abc"]){
    await expect(market.browse(invalid)).rejects.toThrow();
  }
  await market.browse(repo);
  for(const invalid of [{name:"cloud"},{name:"external"},{repo:"changed/sample"},{revision:"b".repeat(40)},{skills:["../outside"]}]){
    await expect(market.install({...choice,...invalid},lib,mutate)).rejects.toThrow();
  }
  for(const invalid of [{link:true},{badContent:true},{unsafe:true},{badName:true}]){
    const bad=fixture(invalid);
    await bad.market.browse(repo);
    await expect(bad.market.install(choice,lib,mutate)).rejects.toThrow();
  }
  expect((await lib.list()).every(item=>!item.installed)).toBe(true);
}));
