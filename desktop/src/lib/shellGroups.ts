import type {ToolView} from "../components/ToolCard";

type Row={role:string;text:string;turnId?:string;tool?:ToolView};
export const isShell=(name:string)=>["shell","bash","run_command"].includes(name);

// Only combine adjacent calls in the same turn. Never move a command past
// visible text, another tool or a follow-up. Preserve the first key while streaming.
export function groupShells<T extends Row>(items:T[]) {
  const rows:(T & {shells?:ToolView[]})[]=[];
  for(const item of items){
    if(item.role==="agent"&&!item.text.trim())continue;
    if(item.role!=="tool"||!item.tool||!isShell(item.tool.name)){
      rows.push(item);
      continue;
    }
    const previous=rows.at(-1);
    if(previous?.shells && previous.turnId===item.turnId)previous.shells.push(item.tool);
    else rows.push({...item,shells:[item.tool]});
  }
  return rows;
}

export function shellSummary(tools:ToolView[]){
  let failed=0,stopped=0,running=0;
  for(const tool of tools){
    if(tool.status==="cancelled")stopped++;
    else if(tool.status==="failed"||tool.status==="timed_out"||(tool.status==="completed"&&!!tool.exitCode))failed++;
    else if(tool.status!=="completed")running++;
  }
  const parts=[tools.length+" 条命令"];
  if(running)parts.push(running+" 条运行中");
  if(failed)parts.push(failed+" 条失败");
  if(stopped)parts.push(stopped+" 条已停止");
  if(!running&&!failed&&!stopped)parts.push("已完成");
  return {label:parts.join(" · "),failed};
}
