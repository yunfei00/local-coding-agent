import {describe,expect,it} from "vitest";
import {mkdtemp,mkdir,readFile,writeFile,rm,symlink} from "node:fs/promises";
import {tmpdir} from "node:os";
import path from "node:path";
import {PluginLibrary} from "./pluginLibrary";

describe("personal plugin library",()=>{
  it("isolates approved skills, revokes them and leaves originals untouched",async()=>{
    const root=await mkdtemp(path.join(tmpdir(),"lca-plugin-"));
    try{
      const lib=new PluginLibrary(path.join(root,"managed"));
      const folder=path.join(root,".codex-plugin");
      await mkdir(folder);
      await writeFile(path.join(folder,"plugin.json"),JSON.stringify({name:"qa",skills:"./skills/",version:"1.0.0"}));
      const source=path.join(root,"skills","qa-helper");
      await mkdir(source,{recursive:true});
      const text="---\nname: qa-helper\ndescription: 复核验收结论\n---\n检查证据";
      await writeFile(path.join(source,"SKILL.md"),text);
      await lib.install({directory:root});
      await lib.activate("qa",true,async()=>false);
      expect((await lib.native(new Set())).directories).toHaveLength(0);
      await lib.activate("qa",true,async summary=>summary.includes("qa-helper"));
      await writeFile(path.join(source,"SKILL.md"),"edited after installation");
      const {directories,ids}=await lib.native(new Set());
      expect(ids.has("qa-helper")).toBe(true);
      expect(await readFile(path.join(directories[0],"qa-helper","SKILL.md"),"utf8")).toBe(text);
      await expect(lib.native(new Set(["qa-helper"]))).rejects.toThrow(/冲突/);
      await expect(lib.remove("qa")).rejects.toThrow(/停用/);
      await lib.activate("qa",false,async()=>false);
      await lib.remove("qa");
      expect((await lib.native(new Set())).ids.size).toBe(0);
      expect(await readFile(path.join(source,"SKILL.md"),"utf8")).toBe("edited after installation");
    }finally{await rm(root,{recursive:true,force:true});}
  });
  it("rejects junctions in both the chosen directory and its ancestors before normalization",async()=>{
    const root=await mkdtemp(path.join(tmpdir(),"lca-plugin-"));
    try{
      const lib=new PluginLibrary(path.join(root,"managed"));
      const source=path.join(root,"original");
      const link=path.join(root,"alias");
      await mkdir(path.join(source,"nested"),{recursive:true});
      await symlink(source,link,process.platform==="win32"?"junction":"dir");
      for(const directory of [link,path.join(link,"nested")]){
        await expect(lib.install({directory})).rejects.toThrow(/链接/);
      }
      expect((await lib.list()).every(item=>!item.installed)).toBe(true);
    }finally{await rm(root,{recursive:true,force:true});}
  });
  it("rejects invalid identities and external skill paths",async()=>{
    const root=await mkdtemp(path.join(tmpdir(),"lca-plugin-"));
    try{
      const lib=new PluginLibrary(path.join(root,"managed"));
      await expect(lib.remove("../other")).rejects.toThrow();
      await writeFile(path.join(root,"plugin.json"),JSON.stringify({name:"sample",skills:"../other"}));
      await expect(lib.install({directory:root})).rejects.toThrow(/skills/);
      expect((await lib.list()).every(item=>!item.installed)).toBe(true);
      await mkdir(path.join(root,"managed","incomplete"));
      expect((await lib.native(new Set())).directories).toEqual([]);
    }finally{await rm(root,{recursive:true,force:true});}
  });
});
