import {createContext, useContext, useState} from "react";
import type {Element, Root, RootContent} from "hast";

export type FileScope = {projectId:string; threadId:string; taskId?:string};
export const FileScopeContext=createContext<FileScope|undefined>(undefined);

export function ProjectFileLink({path, children}:{path:string; children?:React.ReactNode}) {
  const scope=useContext(FileScopeContext);
  const [error,setError]=useState<string>();
  if(!scope)return <span>{children??path}</span>;
  const invoke=async(action:"open"|"menu")=>{
    setError(undefined);
    try{setError(await window.localAgent.projectFile(scope,path,action));}
    catch{setError("无法打开文件，请检查工作区是否可用。");}
  };
  return <>
    <button type="button" role="link" className="project-file-link" title={path+" · 右键查看更多操作"}
      onClick={()=>void invoke("open")}
      onContextMenu={e=>{e.preventDefault();void invoke("menu");}}>
      <svg width="13" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round" aria-hidden="true">
        <path d="M3 1.5h6L13 5.5v9H3zM9 1.5v4h4M5.5 8.5h5M5.5 11h4"/>
      </svg>{children??path.split(/[\\/]/).pop()}
    </button>
    {error&&<span role="status" className="file-link-error">{error}</span>}
  </>;
}

const ext = "(?:exe|msi|msix|appx|dmg|apk|zip|7z|rar|tar|gz|whl|jar|pdf|pptx?|docx?|xlsx?|csv|tsv|txt|md|log|png|jpg|jpeg|webp|gif|svg|mp4|mp3|wav|html?|css|scss|jsx?|tsx?|mjs|cjs|json|xml|ya?ml|toml|py|ps1|bat|cmd|sh|java|go|rs|sql|cpp|cs|c|h)";
const suffix = new RegExp("\\."+ext+"$","i");
const paths = new RegExp(
  String.raw`(?<![\w\p{L}./\\@:-])(?:(?:[a-z]:[\\/]|\.?[\\/]|[\w\p{L}.-]+[\\/])[^<>|?"*，。；：、！\r\n\t]{1,700}?|[\w\p{L}.-]+)\.`
    +ext+String.raw`(?![\w/\\-])`,"giu");

function localPath(raw:string):string|undefined {
  let value=raw.trim();
  if(/^file:\/\/\//i.test(value))value=value.slice(7);
  if(/^\/[a-z]:[\\/]/i.test(value))value=value.slice(1);
  if(/^(?:[\\/]{2}|[a-z][a-z0-9+.-]+:)/i.test(value)||/[\r\n<>|?*"，。；]/.test(value))return;
  if(/^(?:git|npm|npx|pnpm|yarn|python\d*|node|uv|cat|type|start|open|powershell|pwsh|cd|ls|dir|copy|cp|rm|del|Get-Content)\s/i.test(value))return;
  if(value.split(/[\\/]/).includes("..") || /[=:]/.test(value.replace(/^[a-z]:[\\/]/i,"")))return;
  return suffix.test(value)?value:undefined;
}

function fileNode(file:string,label?:Element["children"]):Element {
  return {type:"element",tagName:"a",properties:{dataProjectFile:file},
    children:label??[{type:"text",value:file.split(/[\\/]/).pop()!}]};
}

// Work on Markdown nodes so code blocks, math, remote URLs and copied text remain intact.
export function linkProjectFiles() {
  function visit(parent:Root|Element) {
    const nodes:RootContent[]=[];
    for(const node of parent.children){
      if(node.type==="text"){
        let cursor=0;
        for(const match of node.value.matchAll(paths)){
          const file=localPath(match[0]);
          if(!file)continue;
          if(match.index>cursor)nodes.push({type:"text",value:node.value.slice(cursor,match.index)});
          nodes.push(fileNode(file));
          cursor=match.index+match[0].length;
        }
        if(cursor) {
          if(cursor<node.value.length)nodes.push({type:"text",value:node.value.slice(cursor)});
          continue;
        }
      }else if(node.type==="element"){
        if(node.tagName==="a"){
          try{
            const file=localPath(decodeURIComponent(String(node.properties.href??"")));
            if(file){nodes.push(fileNode(file,node.children));continue;}
          }catch{/* Keep malformed URLs subject to the default Markdown URL filter. */}
        }else if(node.tagName==="code" && node.children.length===1 && node.children[0].type==="text"){
          const file=localPath(node.children[0].value);
          if(file){nodes.push(fileNode(file));continue;}
        }else if(!["pre","code","math","script","style"].includes(node.tagName)){
          visit(node);
        }
      }
      nodes.push(node);
    }
    parent.children=nodes as typeof parent.children;
  }
  return (tree:Root)=>visit(tree);
}
