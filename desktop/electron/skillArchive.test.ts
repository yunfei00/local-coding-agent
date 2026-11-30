import {it,expect} from "vitest";
import {withSkillZip} from "./skillArchive";
import {readFile} from "node:fs/promises";
import path from "node:path";
import {deflateRawSync} from "node:zlib";
function zip(entries:{name:string;body:string;attrs?:number;length?:number;deflate?:boolean}[]){
 const local:Buffer[]=[],central:Buffer[]=[];let offset=0;
 for(const e of entries){
  const name=Buffer.from(e.name),raw=Buffer.from(e.body),data=e.deflate?deflateRawSync(raw):raw;
  const h=Buffer.alloc(30);h.writeUInt32LE(0x04034b50);h.writeUInt16LE(e.deflate?8:0,8);h.writeUInt32LE(data.length,18);h.writeUInt32LE(e.length??raw.length,22);h.writeUInt16LE(name.length,26);
  const c=Buffer.alloc(46);c.writeUInt32LE(0x02014b50);c.writeUInt16LE(e.deflate?8:0,10);c.writeUInt32LE(data.length,20);c.writeUInt32LE(e.length??raw.length,24);c.writeUInt16LE(name.length,28);c.writeUInt32LE(e.attrs??0,38);c.writeUInt32LE(offset,42);
  local.push(h,name,data);central.push(c,name);offset+=h.length+name.length+data.length;
 }
 const directory=Buffer.concat(central),end=Buffer.alloc(22);end.writeUInt32LE(0x06054b50);end.writeUInt16LE(entries.length,8);end.writeUInt16LE(entries.length,10);end.writeUInt32LE(directory.length,12);end.writeUInt32LE(offset,16);
 return Buffer.concat([...local,directory,end]);
}
it("extracts a single wrapped skill with deflated content",async()=>{
 const result=await withSkillZip(zip([{name:"repo/SKILL.md",body:"sample",deflate:true}]),folder=>readFile(path.join(folder,"SKILL.md"),"utf8"));
 expect(result).toBe("sample");
});
it("rejects traversal, absolute paths, links, duplicates, oversized entries and multiple manifests",async()=>{
 const valid={name:"SKILL.md",body:"sample"};
 for(const entries of [
  [valid,{name:"../escape",body:"bad"}],
  [valid,{name:"/escape",body:"bad"}],
  [valid,{name:"C:/escape",body:"bad"}],
  [valid,{name:"link",body:"target",attrs:0xa0000000}],
  [valid,{name:"skill.md",body:"duplicate"}],
  [valid,{name:"huge",body:"x",length:17*1024*1024}],
  [valid,{name:"nested/SKILL.md",body:"other"}],
 ]){
  let called=false;
  await expect(withSkillZip(zip(entries),async()=>{called=true;})).rejects.toThrow();
  expect(called).toBe(false);
 }
});
