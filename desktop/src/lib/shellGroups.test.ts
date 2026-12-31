import {expect,it} from "vitest";
import {groupShells,shellSummary} from "./shellGroups";
import type {ToolView} from "../components/ToolCard";

function call(id:string,name="shell",turnId="one",status:ToolView["status"]="completed"){
  const tool:ToolView={id,name,status,arguments:{command:"echo "+id},chunks:[]};
  return {role:"tool",tool,turnId,text:""};
}

it("groups five consecutive commands in order without changing their events",()=>{
  const items=[call("1"),call("2","bash"),call("3"),call("4","run_command"),call("5")];
  const rows=groupShells(items);
  expect(rows).toHaveLength(1);
  expect(rows[0].shells).toEqual(items.map(x=>x.tool));
  expect(shellSummary(rows[0].shells!).label).toBe("5 条命令 · 已完成");
  expect(items[0]).not.toHaveProperty("shells");
});

it("keeps text, other tools, and turn boundaries in place while ignoring empty deltas",()=>{
  const rows=groupShells([call("1"),{role:"agent",text:"\n"},call("2"),{role:"agent",text:"下一步"},
    call("3"),call("4","read"),call("5"),call("6","shell","two")]);
  expect(rows.map(x=>x.shells?.map(s=>s.id)??x.text)).toEqual([["1","2"],"下一步",["3"],"",["5"],["6"]]);
});

it("keeps active, nonzero, failed, timed-out and cancelled calls visible in the summary",()=>{
  const tools=["completed","failed","timed_out","cancelled","running"].map((status,i)=>
    call(String(i),"shell","one",status as ToolView["status"]).tool);
  tools[0].exitCode=2;
  expect(shellSummary(tools).label).toBe("5 条命令 · 1 条运行中 · 3 条失败 · 1 条已停止");
});
