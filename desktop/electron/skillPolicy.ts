type SkillEntry={name:string;enabled:boolean};
export function managedSkillIds(global:readonly SkillEntry[],local:readonly SkillEntry[]){
 const ids=new Set(global.filter(s=>s.enabled).map(s=>s.name));
 for(const s of local){
  if(!s.enabled)continue;
  if(ids.has(s.name))throw new Error("全局与工程技能重名，请先禁用其中一份："+s.name);
  ids.add(s.name);
 }
 return ids;
}
export function allowsSkillRequest(ids:ReadonlySet<string>,resources:readonly string[],sensitive:boolean){
 return !sensitive&&resources.length>0&&resources.every(id=>ids.has(id));
}
