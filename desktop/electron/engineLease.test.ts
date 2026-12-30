import {describe,it,expect,vi} from "vitest";
import fs from "node:fs/promises";
import {mkdtemp,rm,mkdir,readFile,writeFile,stat} from "node:fs/promises";
import {tmpdir} from "node:os";
import path from "node:path";
import {acquireEngineLease} from "./engineLease";

describe("shared engine lease",()=>{
  it("recovers from a busy owner file but stops if the owner changes",async()=>{
    const root=await mkdtemp(path.join(tmpdir(),"lca-lease-"));
    const owner=path.join(root,"engine-execution.lock","owner");
    const busy=Object.assign(new Error("busy"),{code:"EBUSY"});
    const unlink=vi.spyOn(fs,"unlink");
    try{
      const release=await acquireEngineLease(root);
      unlink.mockRejectedValueOnce(busy);
      await release();
      expect(unlink).toHaveBeenCalledTimes(2);
      const next=await acquireEngineLease(root);
      unlink.mockImplementationOnce(async()=>{await writeFile(owner,"replacement");throw busy;});
      await expect(next()).rejects.toThrow(/ownership changed/);
      expect(await readFile(owner,"ascii")).toBe("replacement");
    }finally{unlink.mockRestore();await rm(root,{recursive:true,force:true});}
  });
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
  it("records unknown cleanup and cannot release a retained owner",async()=>{
    const root=await mkdtemp(path.join(tmpdir(),"lca-lease-"));
    try{
      const release=await acquireEngineLease(root);
      await release.retain("OpenCode Job receipt",["receipt-fixture.json"]);
      await expect(release()).rejects.toThrow(/retained/);
      await expect(acquireEngineLease(root)).rejects.toThrow(/引擎执行锁已存在/);
      const info=JSON.parse(await readFile(path.join(root,"engine-execution.lock","diagnostic.json"),"utf8"));
      expect(info).toMatchObject({reason:"OpenCode Job receipt",evidence:["receipt-fixture.json"]});
      expect(await readFile(path.join(root,"engine-execution.lock","owner"),"ascii")).toMatch(/^\d+:/);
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
