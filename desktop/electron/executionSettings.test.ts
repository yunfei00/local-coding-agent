import {mkdtemp,readFile,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import path from "node:path";
import {expect,it} from "vitest";
import {onlineApprovalKey,readExecutionSettings,readOnlineApprovals,writeExecutionSettings,writeOnlineApprovals} from "./executionSettings";

it("defaults to unlimited local execution and preserves the last valid policy after rejected input",async()=>{
  const directory=await mkdtemp(path.join(tmpdir(),"lca-policy-"));
  try{
    const file=path.join(directory,"policy.json");
    expect(await readExecutionSettings(file)).toEqual({mode:"unlimited",firstResponseSeconds:600,idleSeconds:300});
    const custom={mode:"custom",firstResponseSeconds:90,idleSeconds:45};
    await writeExecutionSettings(file,custom);
    await expect(writeExecutionSettings(file,{...custom,idleSeconds:Infinity})).rejects.toThrow();
    expect(JSON.parse(await readFile(file,"utf8"))).toEqual(custom);
    expect(await readExecutionSettings(file)).toEqual(custom);
  }finally{await rm(directory,{recursive:true,force:true});}
});

it("persists online approval independently and binds it to project, purpose and connection",async()=>{
  const directory=await mkdtemp(path.join(tmpdir(),"lca-online-approval-"));
  try{
    const file=path.join(directory,"approvals.json");
    const profile={model_profile_id:"profile",model_id:"fixture-model"};
    const connection={base_url:"https://provider.example.invalid/v1",permission:"read_only"};
    const granted=onlineApprovalKey("project","foreground",profile,connection);
    await writeOnlineApprovals(file,[granted]);
    expect(await readOnlineApprovals(file)).toEqual([granted]);
    expect(onlineApprovalKey("other","foreground",profile,connection)).not.toBe(granted);
    expect(onlineApprovalKey("project","draft",profile,connection)).not.toBe(granted);
    expect(onlineApprovalKey("project","foreground",profile,{...connection,permission:"full_access"})).not.toBe(granted);
    await writeOnlineApprovals(file,[]);
    expect(await readOnlineApprovals(file)).toEqual([]);
  }finally{await rm(directory,{recursive:true,force:true});}
});
