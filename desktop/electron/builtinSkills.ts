import {mkdtemp,writeFile,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import path from "node:path";
import {SkillLibrary} from "./skillLibrary";
const skills:Record<string,string>={
 "python-development":"Inspect existing Python conventions and dependencies. Make minimal changes, add regression tests, run relevant tests if authorized, and report actual results.",
 "git-workflow":"Inspect status and diff first. Preserve unrelated changes. Never force push or discard user changes without explicit authorization. Report commit and test status.",
 "code-review":"Review changed files for correctness, security and regressions. Prioritize concrete findings with file references. Do not modify files unless requested.",
 "project-documentation":"Inspect actual project files before documenting. Explain setup, usage and limitations. Distinguish verified behavior from assumptions.",
 "data-analysis":"Inspect schema, missing values and units. Preserve source data. Use reproducible calculations and report assumptions and limitations.",
 "server-diagnostics":"Start with read-only diagnostics. Redact secrets. Explain evidence and propose changes; obtain authorization before changing services or configuration."
};
export const builtinSkillNames=Object.keys(skills);
export async function installBuiltinSkill(lib:SkillLibrary,name:string){
 if(!Object.hasOwn(skills,name))throw new Error("Unknown built-in skill");
 const folder=await mkdtemp(path.join(tmpdir(),"lca-builtin-"));
 try{await writeFile(path.join(folder,"SKILL.md"),"---\nname: "+name+"\ndescription: Built-in "+name+" guidance\n---\n"+skills[name]+"\n");await lib.install(name,folder);}
 finally{await rm(folder,{recursive:true,force:true});}
}
