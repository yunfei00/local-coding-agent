import type {Root,RootContent} from "mdast";
import type {Processor} from "unified";
import type {VFile} from "vfile";

// Only repair model prose. In particular, do not run replacements over source
// code, URLs or TeX equations, or change the original text saved/copied by chat.
function prose(text:string) {
  return text
    .replace(/^([ ]{0,3})([-+*•●]|\d{1,3}[.)])[ \t]*\r?\n(?:[ \t]*\r?\n)?[ ]{0,3}(?=[^\s#>~`*+-]|\*\*\S)/gm,
      (_,indent,marker)=>indent+marker+" ")
    .replace(/^( {0,3})[•●][ \t]+(?=\S)/gm,"$1- ")
    .replace(/\\{1,2}\$\s*\\{1,2}rightarrow\s*\\{1,2}\$|\\{1,2}\(\s*\\{1,2}rightarrow\s*\\{1,2}\)/g,"→")
    .replace(/(?<![\\*])\*\*([^*\r\n]{1,240})\*\*(?!\*)/gu,(raw,inner:string,at:number,line:string)=>{
      // CommonMark can't close **第一步：** before a Chinese letter. Give
      // punctuation a boundary before parsing, including adjacent bold labels.
      const label=inner.trim();
      const before=line[at-1]??"", after=line[at+raw.length]??"";
      if(!label || !/[\p{Script=Han}：]/u.test(before+label+after))return raw;
      const left=/^\p{P}/u.test(label)&&/[\p{L}\d]/u.test(before)?" ":"";
      const right=/\p{P}$/u.test(label)&&/[\p{L}\d]/u.test(after)?" ":"";
      return left+"**"+label+"**"+right;
    });
}

export function remarkChatMarkdown(this:Processor) {
  return (tree:Root,file:VFile)=>{
    const source=String(file);
    if(!/(?:\*\*|\\rightarrow|^[ ]{0,3}(?:[•●]|(?:[-+*]|\d{1,3}[.)])[ \t]*\r?$))/m.test(source))return;
    let cursor=0,display="";
    function visit(node:RootContent) {
      if("children" in node && node.type!=="link" && node.type!=="linkReference"){
        node.children.forEach(visit);
        return;
      }
      if(node.type==="text" || !node.position)return;
      const start=node.position.start.offset,end=node.position.end.offset;
      if(start===undefined||end===undefined)return;
      const raw=source.slice(start,end);
      display+=prose(source.slice(cursor,start));
      if(node.type==="inlineMath" && /^\\\\rightarrow$/.test(node.value.trim()))display+="$\\rightarrow$";
      else if(node.type==="inlineCode" && /^\$\s*\\{1,2}rightarrow\s*\$$/.test(node.value)
        && /\S[ \t]*$/.test(source.slice(Math.max(0,start-16),start)) && /^[ \t]*\S/.test(source.slice(end,end+16)))display+="→";
      else display+=raw;
      cursor=end;
    }
    tree.children.forEach(visit);
    display+=prose(source.slice(cursor));
    // Reparse only when needed. parse() uses the same GFM/math parser and
    // does not run this transformer again or inject HTML.
    if(display!==source)return this.parse(display) as Root;
  };
}
