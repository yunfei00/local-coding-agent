import {expect,it} from "vitest";
import {mkdtemp, mkdir, realpath, rm, symlink, writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import path from "node:path";
import {resolveProjectFile} from "./projectFile";

it("confines links to real project files, never launches installers or follows external links",async()=>{
  const temp=await mkdtemp(path.join(tmpdir(),"lca-link-"));
  try{
    const root=path.join(temp,"repo");
    const out=path.join(root,"dist");
    await mkdir(out,{recursive:true});
    const file=path.join(out,"安装包 2.6.exe");
    await writeFile(file,"fixture");
    await writeFile(path.join(out,"报告.pdf"),"fixture");
    await writeFile(path.join(root,".env"),"fixture");
    await writeFile(path.join(temp,"external.txt"),"fixture");
    await symlink(temp,path.join(root,"alias"),process.platform==="win32"?"junction":"dir");
    expect(await resolveProjectFile(root,file)).toEqual({file:await realpath(file),canOpen:false});
    expect((await resolveProjectFile(root,"dist/报告.pdf")).canOpen).toBe(true);
    for(const invalid of [".env","dist","missing.exe","../external.txt","alias/external.txt",
                          "//server/share/file.txt","https://example.com/file.txt","dist/file:stream","git:run"]){
      await expect(resolveProjectFile(root,invalid)).rejects.toThrow();
    }
  }finally{await rm(temp,{recursive:true,force:true});}
});
