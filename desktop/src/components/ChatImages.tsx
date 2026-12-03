import {useEffect,useState} from "react";
import {Modal} from "./Modal";

export type DraftImage = {
  name:string;bytes:Uint8Array;mime:"image/png"|"image/jpeg";proof:string;
  width:number;height:number;source:{width:number;height:number;size:number};
};
export type HistoryImage = {id:string;name:string;size:number};
export type VisionStatus = "supported"|"unsupported"|"unknown";
export const IMAGE_PROMPT = "请识别这条消息所附图片中的内容，并说明可见细节。";

export function ChatImageTile({image,thread,onRemove}:{image:DraftImage|HistoryImage;thread?:string;onRemove?:()=>void}){
  const [source,setSource]=useState("");
  const [failed,setFailed]=useState(false);
  const [preview,setPreview]=useState(false);
  useEffect(()=>{
    setFailed(false);
    setSource("");
    if("bytes" in image){
      const copy=new Uint8Array(image.bytes);
      const url=URL.createObjectURL(new Blob([copy],{type:image.mime}));
      setSource(url);
      return ()=>URL.revokeObjectURL(url);
    }
    if(!thread)return;
    let current=true;
    void window.localAgent.chatHistoryImage(thread,image.id).then(url=>{if(current)setSource(url);},
      ()=>{if(current)setFailed(true);});
    return ()=>{current=false;};
  },[image,thread]);
  return <div className="chat-image-tile">
    {source?<button className="chat-image-preview" type="button" aria-label={`放大 ${image.name}`} onClick={()=>setPreview(true)}>
      <img src={source} alt={image.name}/>
    </button>:<span>{failed?"历史图片不可用":"正在加载图片…"}</span>}
    <span title={image.name}>{image.name}</span>
    {onRemove&&<button type="button" aria-label={`移除 ${image.name}`} onClick={onRemove}>×</button>}
    {preview&&source&&<Modal title={image.name} onClose={()=>setPreview(false)} className="chat-image-modal">
      <img src={source} alt={image.name}/>
      {"bytes" in image&&<p>原始 {image.source.width} × {image.source.height} · {(image.source.size/1024).toFixed(0)} KiB
        {" → "}发送 {image.width} × {image.height} · {(image.bytes.length/1024).toFixed(0)} KiB</p>}
    </Modal>}
  </div>;
}
