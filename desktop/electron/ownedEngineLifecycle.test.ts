import {describe,it,expect,vi} from "vitest";
import {cleanupOwnedResources, finishOwnedExecution, confirmedHostExit, OwnedCleanupError} from "./ownedEngineLifecycle";

describe("owned engine lifecycle",()=>{
  it("attempts all cleanup steps and never verifies or releases after a cleanup failure",async()=>{
    for(const resource of ["gateway","native"]){
      const gateway=vi.fn(async()=>{if(resource==="gateway")throw new Error("fault")});
      const native=vi.fn(async()=>{if(resource==="native")throw new Error("fault")});
      const verify=vi.fn(async()=>{}), release=vi.fn(async()=>{});
      await expect(finishOwnedExecution([["gateway",gateway],["native",native]],verify,release)).rejects.toBeInstanceOf(OwnedCleanupError);
      expect(gateway).toHaveBeenCalledOnce();expect(native).toHaveBeenCalledOnce();
      expect(verify).not.toHaveBeenCalled();expect(release).not.toHaveBeenCalled();
    }
  });
  it("retains ownership when the verification response is unknown",async()=>{
    const release=vi.fn(async()=>{});
    await expect(finishOwnedExecution([["native",async()=>{}]],async()=>{throw new Error("RPC timeout")},release)).rejects.toThrow("RPC timeout");
    expect(release).not.toHaveBeenCalled();
  });
  it("verifies only after cleanup and releases last",async()=>{
    const events:string[]=[];
    await finishOwnedExecution([["gateway",async()=>{events.push("gateway")}],["native",async()=>{events.push("native")}]],
      async()=>{events.push("verify")},async()=>{events.push("release")});
    expect(events).toEqual(["gateway","native","verify","release"]);
  });
  it("requires a receipt from the exact owned host; root exit alone is insufficient",()=>{
    const chain=[{pid:1,creation_time:"100"},{pid:123,creation_time:"200"},{pid:456,creation_time:"300"}];
    const receipt={token:"abc",owner_pid:1,launcher_pid:123,host_pid:456,identity_chain:chain,identity_verified:true,
      child_pid:789,child_creation_time:"400",job_state:"empty",job_cleanup:{confirmed_exit:true,active_processes:0},
      state:"clean",confirmed_exit:true,active_processes:0};
    expect(confirmedHostExit(receipt,"abc",123,1)).toBe(true);
    expect(confirmedHostExit({...receipt,host_pid:123,identity_chain:chain.slice(0,2)},"abc",123,1)).toBe(true);
    for(const value of [null,{}, {...receipt,token:"old"},{...receipt,host_pid:999},{...receipt,launcher_pid:456},
      {...receipt,identity_chain:[chain[0],{...chain[1],creation_time:"500"},chain[2]]},
      {...receipt,identity_verified:false},{...receipt,state:"unknown"},{...receipt,confirmed_exit:false},
      {...receipt,active_processes:1},{...receipt,job_cleanup:{confirmed_exit:true,active_processes:1}}])
      expect(confirmedHostExit(value,"abc",123,1)).toBe(false);
  });
  it("does not hide multiple failures",async()=>{
    await expect(cleanupOwnedResources([["gateway",async()=>{throw Error()}],["native",async()=>{throw Error()}]])).rejects.toMatchObject({resources:["gateway","native"]});
  });
});
