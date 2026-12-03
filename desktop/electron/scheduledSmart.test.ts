import {mkdir,mkdtemp,readFile,rm,writeFile} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {expect,test} from "vitest";
import {saveScheduledReport,scheduledFiles} from "./scheduledSmart";

test("scoped background reads only include safe files and report writes stay inside the grant",async()=>{
  const fixture=await mkdtemp(path.join(os.tmpdir(),"lca-scheduled-scope-"));
  const workspace=path.join(fixture,"workspace");
  const output=path.join(workspace,"reports");
  const id="b".repeat(32);
  try {
    await mkdir(output,{recursive:true});
    await writeFile(path.join(workspace,"log.txt"),"fixture log");
    await writeFile(path.join(workspace,".env.local"),"test input");
    await writeFile(path.join(fixture,"outside.txt"),"outside fixture");
    expect(await scheduledFiles(workspace,[".","../outside.txt",".env.local"])).toEqual(["log.txt"]);
    const signal=new AbortController().signal;
    await expect(saveScheduledReport(workspace,"..",id,"attempt",signal)).rejects.toThrow(/目录/);
    const receipt=await saveScheduledReport(workspace,"reports",id,"verified report",signal);
    expect(await readFile(path.join(workspace,receipt),"utf8")).toBe("verified report\n");
    await expect(saveScheduledReport(workspace,"reports",id,"overwrite",signal)).rejects.toThrow();
    expect(await readFile(path.join(fixture,"outside.txt"),"utf8")).toBe("outside fixture");
  } finally {await rm(fixture,{recursive:true,force:true});}
});
