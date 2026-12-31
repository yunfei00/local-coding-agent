import path from "node:path";
import {realpath,stat} from "node:fs/promises";
import {isScopedResource} from "./openCodePermissions";

// A model-supplied link must never dispatch a URL, program, shortcut or script.
const documents = new Set([".pdf",".txt",".png",".jpg",".jpeg",".webp",".gif",".bmp",
  ".docx",".xlsx",".pptx",".mp3",".mp4",".wav"]);

export async function resolveProjectFile(root:string, value:unknown) {
  if (!path.isAbsolute(root) || typeof value!=="string" || !value || value.length>2000 ||
      /[\x00-\x1f*?"<>|]|^[\\/]{2}|^[a-z]:(?![\\/])/i.test(value) ||
      value.replace(/^[a-z]:[\\/]/i,"").includes(":") ||
      value.split(/[\\/]/).some(segment=>segment===".." || /^(?:con|nul|aux|prn|com\d|lpt\d)(?:\.|$)/i.test(segment)))
    throw new Error("文件路径无效");
  // Windows short names and junctions can give a registered root two spellings.
  // Check the input in its own spelling, then compare both resolved paths.
  const canonicalRoot=await realpath(root).catch(()=>undefined);
  if(!canonicalRoot) throw new Error("无法确认工作区");
  const candidate=path.resolve(root,value);
  if(!isScopedResource(root,candidate) && !isScopedResource(canonicalRoot,candidate))
    throw new Error("仅支持当前工作区内的非敏感文件");
  const file=await realpath(candidate).catch(()=>undefined);
  if(!file || !isScopedResource(canonicalRoot,file) || !(await stat(file)).isFile())
    throw new Error("文件不存在或已移动");
  return {file,canOpen:documents.has(path.extname(file).toLowerCase())};
}
