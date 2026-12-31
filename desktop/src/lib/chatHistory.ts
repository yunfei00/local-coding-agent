export type Line={id:string;role:"user"|"agent";text:string;error?:string};
export type Chat={id:string;draft:string;model:string;lines:Line[];title:string};

// Keep unsent drafts (including finance/space previews) out of persistent history.
// A checkpoint taken before generation must never look like a completed answer.
export function serializeChats(chats:Chat[]) {
  return JSON.stringify(chats.filter(chat=>chat.lines.length).map(({id,model,title,lines})=>({
    id,model,title,lines:lines.map(({id,role,text,error})=>({
      id,role,text,...(role==="agent"&&(error||!text.trim())?
        {error:error==="已停止生成"?error:"上次回复未完成"}:{})
    }))
  })));
}

export function restoreChats(content:string):Chat[] {
  if(!content)return [];
  const rows=JSON.parse(content);
  const ids=new Set<string>();
  if(!Array.isArray(rows))throw new Error("聊天记录格式无效");
  return rows.map(chat=>{
    if(!chat||typeof chat.id!=="string"||!/^[-a-f0-9]{36}$/.test(chat.id)||ids.has(chat.id)
      ||typeof chat.title!=="string"||typeof chat.model!=="string"
      ||!Array.isArray(chat.lines)||!chat.lines.length||chat.lines.length%2||
      chat.lines.some((line:Line,i:number)=>!line||line.role!==(i%2?"agent":"user")||
        typeof line.id!=="string"||typeof line.text!=="string"||
        (line.error!==undefined&&typeof line.error!=="string")))throw new Error("聊天记录损坏，原文件已保留");
    ids.add(chat.id);
    return {...chat,draft:""};
  });
}

export function projectMessages(chat:Chat) {
  return chat.lines.map(line=>({
    role:line.role==="agent"?"assistant" as const:"user" as const,
    content:line.error?[line.text,line.error==="已停止生成"?"[已停止生成]":"[回复未完成]"].filter(Boolean).join("\n"):line.text
  }));
}
