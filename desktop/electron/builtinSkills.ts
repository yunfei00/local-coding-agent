import {mkdtemp,writeFile,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import path from "node:path";
import {SkillLibrary} from "./skillLibrary";
const skills:Record<string,string>={
 "presentation-design":`制作或修订可编辑的 PowerPoint 演示文稿。
1. 先核实受众、汇报目的、页数、数据口径和交付路径。读取获准的资料，按“结论、依据、行动”组织逐页大纲。每页只讲一个核心判断，数字可追溯，不编造案例或来源。
2. 有模板时先检查页面比例、母版、占位符、主题字体和配色，在副本上制作。无模板时采用 16:9，统一边距和标题基线。中文标题建议 30–36 pt，正文 18–24 pt。长段落拆页，不靠缩小字号挤内容。
3. 先检查本机可用工具。优先使用已有的 PptxGenJS、python-pptx 或 Windows PowerPoint。保留可编辑的文本、表格和图表。趋势用折线，比较用条形，流程用对齐的形状。避免整页栅格截图和拉伸图片。
4. 只写入用户指定位置或工作区，保留原始文件。禁止执行模板宏、自动刷新外部链接、擅自上传资料或结束用户的 PowerPoint 进程。
5. 生成后独立打开输出副本，核对页数、标题、图表数据和未填占位符。检查元素是否越界、文字是否溢出、图片是否缺失。可用时用本机 PowerPoint 导出逐页 PNG，检查实际排版，修复问题页并重新渲染。发送预览给模型前须获得图片授权。
6. 最终列出文件路径、页数、已做检查和未验证项。没有实际渲染时明确说明，文件存在或 ZIP 结构通过不能证明排版合格。`,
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
 const description=name==="presentation-design"?"制作、修改和检查 PPT、PPTX、PowerPoint 幻灯片或汇报演示文稿。":"Built-in "+name+" guidance";
 try{await writeFile(path.join(folder,"SKILL.md"),"---\nname: "+name+"\ndescription: "+description+"\n---\n"+skills[name]+"\n");await lib.install(name,folder);}
 finally{await rm(folder,{recursive:true,force:true});}
}
