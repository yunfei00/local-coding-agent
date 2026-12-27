import {describe,it,expect,vi} from "vitest";
import {OpenCodeSupervisor} from "./openCodeSupervisor";
describe("diagnostic transport gate",()=>{
  it("rejects mutation, prompt and traversal before network access",async()=>{
    const supervisor=new OpenCodeSupervisor();
    const fetchSpy=vi.spyOn(globalThis,"fetch");
    try{
      for(const [route,method] of [["/api/session/s/prompt","POST"],["/api/session/s","PATCH"],["/api/session/s","DELETE"],["/api/session/..","GET"],["/api/session/%2e%2e","GET"],["/api/info","POST"]]){
        await expect(supervisor.request(route,method)).rejects.toThrow("Route not allowed");
      }
      await expect(supervisor.request("/api/session","POST",{title:"unsafe",permissions:[]})).rejects.toThrow("deny-all");
      await expect(supervisor.request("/api/session/s/interrupt","POST",{resume:true})).rejects.toThrow("Unexpected request body");
      expect(fetchSpy).not.toHaveBeenCalled();
    }finally{fetchSpy.mockRestore();}
  });
  it("allows active-session reconciliation only as a read operation",async()=>{
    const supervisor=new OpenCodeSupervisor();
    const fetchSpy=vi.spyOn(globalThis,"fetch");
    try{
      // A stopped supervisor must reject on availability, not on the route whitelist.
      await expect(supervisor.request("/api/session/active")).rejects.toThrow("Sidecar unavailable");
      await expect(supervisor.request("/api/session/active","POST")).rejects.toThrow("Route not allowed");
      expect(fetchSpy).not.toHaveBeenCalled();
    }finally{fetchSpy.mockRestore();}
  });
});

describe("managed runtime transport gate",()=>{
  it("rejects unmanaged MCP locations and native process routes before network access",async()=>{
    const supervisor = new OpenCodeSupervisor();
    const cwd = process.cwd();
    (supervisor as unknown as {options: {allowPrompt: boolean; cwd: string}}).options = {allowPrompt: true, cwd};
    const query = "?" + new URLSearchParams({"location[directory]": cwd});
    const mcp = "/api/experimental/mcp/fixture";
    const fetchSpy = vi.spyOn(globalThis,"fetch");
    try {
      for (const route of ["/api/shell", "/api/session/s/shell", "/api/pty", mcp + query + "&unexpected=1", mcp + "?location%5Bdirectory%5D=other"]) {
        await expect(supervisor.request(route,"POST")).rejects.toThrow("Route not allowed");
      }
      await expect(supervisor.request(mcp + query,"DELETE")).rejects.toThrow("Sidecar unavailable");
      await expect(supervisor.request(mcp + "/disconnect" + query,"POST")).rejects.toThrow("Sidecar unavailable");
      expect(fetchSpy).not.toHaveBeenCalled();
    } finally {
      fetchSpy.mockRestore();
    }
  });
});

describe("owned native host cleanup",()=>{
  it("retains a stopped host identity until a matching empty Job receipt exists",async()=>{
    const {mkdtemp,writeFile,rm}=await import("node:fs/promises");
    const {tmpdir}=await import("node:os");
    const path=await import("node:path");
    const folder=await mkdtemp(path.join(tmpdir(),"lca-owner-test-"));
    try{
      const supervisor=new OpenCodeSupervisor();
      const fake={pid:process.pid+1,exitCode:0,signalCode:null};
      const state=supervisor as unknown as {child?:typeof fake;hostProof?:{file:string;token:string};hostClosed:boolean};
      const receipt=path.join(folder,"receipt.json");
      state.child=fake;state.hostProof={file:receipt,token:"fixture"};state.hostClosed=true;
      for(const proof of [undefined,{token:"fixture",host_pid:1234,state:"unknown",confirmed_exit:false},
        {token:"wrong",host_pid:1234,state:"clean",confirmed_exit:true,active_processes:0}]){
        if(proof)await writeFile(receipt,JSON.stringify(proof));
        await expect(supervisor.stop()).rejects.toThrow("OpenCode Job receipt");
        expect(state.child).toBe(fake);
      }
      await writeFile(receipt,JSON.stringify({token:"fixture",owner_pid:process.pid,launcher_pid:fake.pid,host_pid:fake.pid+1,
        identity_chain:[{pid:process.pid,creation_time:"100"},{pid:fake.pid,creation_time:"200"},{pid:fake.pid+1,creation_time:"300"}],
        identity_verified:true,child_pid:fake.pid+2,child_creation_time:"400",job_state:"empty",
        job_cleanup:{confirmed_exit:true,active_processes:0},state:"clean",confirmed_exit:true,active_processes:0}));
      await expect(Promise.all([supervisor.stop(),supervisor.stop()])).resolves.toEqual([undefined,undefined]);
      expect(state.child).toBeUndefined();
      await expect(supervisor.stop()).resolves.toBeUndefined();
    }finally{await rm(folder,{recursive:true,force:true});}
  });
});
