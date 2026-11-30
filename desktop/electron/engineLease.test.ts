import {describe,it,expect} from "vitest";
import {mkdtemp,rm,mkdir,readFile,writeFile,stat} from "node:fs/promises";
import {tmpdir} from "node:os";
import path from "node:path";
import {acquireEngineLease} from "./engineLease";

describe("shared engine lease",()=>{
  it("excludes competing owners and permits acquisition after release",async()=>{
    const root=await mkdtemp(path.join(tmpdir(),"lca-lease-"));
    try{
      const release=await acquireEngineLease(root);
      try{await expect(acquireEngineLease(root)).rejects.toThrow(/所属进程仍存在/);}
      finally{await release();}
      await release();
      const next=await acquireEngineLease(root);
      await next();
    }finally{await rm(root,{recursive:true,force:true});}
  });
  it("does not reclaim an incomplete or orphaned lock",async()=>{
    const root=await mkdtemp(path.join(tmpdir(),"lca-lease-"));
    try{
      await mkdir(path.join(root,"engine-execution.lock"));
      await expect(acquireEngineLease(root)).rejects.toThrow(/锁归属未知/);
      expect((await stat(path.join(root,"engine-execution.lock"))).isDirectory()).toBe(true);
    }finally{await rm(root,{recursive:true,force:true});}
  });
  it("preserves malformed owner evidence",async()=>{
    const root=await mkdtemp(path.join(tmpdir(),"lca-lease-"));
    try{
      const lock=path.join(root,"engine-execution.lock");
      await mkdir(lock);
      const owner=path.join(lock,"owner");
      await writeFile(owner,"invalid owner");
      await expect(acquireEngineLease(root)).rejects.toThrow(/锁归属未知/);
      expect(await readFile(owner,"ascii")).toBe("invalid owner");
    }finally{await rm(root,{recursive:true,force:true});}
  });
  it("permits only one simultaneous acquisition",async()=>{
    const root=await mkdtemp(path.join(tmpdir(),"lca-lease-"));
    try{
      const results=await Promise.allSettled(Array.from({length:8},()=>acquireEngineLease(root)));
      const winners=results.filter((r):r is PromiseFulfilledResult<()=>Promise<void>>=>r.status==="fulfilled");
      try{expect(winners).toHaveLength(1);}
      finally{for(const winner of winners)await winner.value();}
      const release=await acquireEngineLease(root);
      await release();
    }finally{await rm(root,{recursive:true,force:true});}
  });
});
