import {describe,it,expect} from "vitest";
import {mkdtemp,mkdir,writeFile,rm,readdir} from "node:fs/promises";
import {tmpdir} from "node:os";
import path from "node:path";
import {SkillLibrary,validateSkillName} from "./skillLibrary";

describe("managed native skills",()=>{
  it("installs disabled, enables, disables and removes",async()=>{
    const root=await mkdtemp(path.join(tmpdir(),"lca-skills-"));
    try{
      const source=path.join(root,"source");
      await mkdir(source);
      await writeFile(path.join(source,"SKILL.md"),"---\nname: sample\ndescription: Sample skill\n---\nInstructions");
      const lib=new SkillLibrary(path.join(root,"library"));
      await lib.install("sample",source);
      expect(await lib.list()).toEqual([{name:"sample",enabled:false}]);
      expect(await readdir(await lib.nativeDirectory())).toEqual([]);
      await lib.setEnabled("sample",true);
      expect(await readdir(await lib.nativeDirectory())).toEqual(["sample"]);
      await expect(lib.uninstall("sample")).rejects.toThrow();
      await lib.setEnabled("sample",false);
      await lib.uninstall("sample");
      expect(await lib.list()).toEqual([]);
    }finally{await rm(root,{recursive:true,force:true});}
  });
  it("rejects invalid names and mismatched manifests",async()=>{
    for(const name of ["../escape","a/b","CON","nul","a--b"])expect(()=>validateSkillName(name)).toThrow();
    const root=await mkdtemp(path.join(tmpdir(),"lca-skills-"));
    try{
      const source=path.join(root,"source");await mkdir(source);
      await writeFile(path.join(source,"SKILL.md"),"---\nname: other\ndescription: Other skill\n---\n");
      const lib=new SkillLibrary(path.join(root,"library"));
      await expect(lib.install("sample",source)).rejects.toThrow();
      expect(await lib.list()).toEqual([]);
    }finally{await rm(root,{recursive:true,force:true});}
  });
});
