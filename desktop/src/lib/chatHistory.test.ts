import {expect,it} from "vitest";
import {type Chat,serializeChats,restoreChats,projectMessages} from "./chatHistory";

const chat:Chat={
  id:"f245e85a-c86a-497f-a15c-d890bbb97f10",title:"提问",draft:"未发送的资料",model:"profile:fixture",
  lines:[{id:"q",role:"user",text:"提问"},{id:"a",role:"agent",text:"**第一步：**确认"}],
};

it("preserves original Markdown and model but keeps drafts out of history and transfers",()=>{
  const saved=serializeChats([chat,{...chat,id:"blank",lines:[]}]);
  expect(saved).not.toContain(chat.draft);
  expect(restoreChats(saved)).toEqual([{...chat,draft:""}]);
  expect(projectMessages(chat)).toEqual([{role:"user",content:"提问"},{role:"assistant",content:"**第一步：**确认"}]);
});

it("restores interrupted and cancelled turns as incomplete without persisting diagnostic details",()=>{
  for(const error of [undefined,"已停止生成","错误详情"]){
    const partial={...chat,lines:[chat.lines[0],{...chat.lines[1],text:error?"一部分":"",error}]};
    const saved=serializeChats([partial]);
    expect(saved).not.toContain("错误详情");
    const [restored]=restoreChats(saved);
    expect(restored.lines[1].error).toBeTruthy();
    expect(projectMessages(restored)[1].content).toContain(error==="已停止生成"?"[已停止生成]":"[回复未完成]");
  }
});

it("rejects duplicate ids and malformed histories before writing over local storage",()=>{
  for(const rows of [[chat,chat],[{...chat,lines:[chat.lines[0]]}],[{...chat,lines:chat.lines.slice().reverse()}]]){
    expect(()=>restoreChats(JSON.stringify(rows))).toThrow();
  }
});
