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
    const receipt={token:"abc",host_pid:123,state:"clean",confirmed_exit:true,active_processes:0};
    expect(confirmedHostExit(receipt,"abc",123)).toBe(true);
    for(const value of [null,{}, {...receipt,token:"old"},{...receipt,host_pid:456},{...receipt,state:"unknown"},
      {...receipt,confirmed_exit:false},{...receipt,active_processes:1}])expect(confirmedHostExit(value,"abc",123)).toBe(false);
  });
  it("does not hide multiple failures",async()=>{
    await expect(cleanupOwnedResources([["gateway",async()=>{throw Error()}],["native",async()=>{throw Error()}]])).rejects.toMatchObject({resources:["gateway","native"]});
  });
});
