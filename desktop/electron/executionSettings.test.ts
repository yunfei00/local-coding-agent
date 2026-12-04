import {mkdtemp,readFile,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import path from "node:path";
import {expect,it} from "vitest";
import {readExecutionSettings,writeExecutionSettings} from "./executionSettings";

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
