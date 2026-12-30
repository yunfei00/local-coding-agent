import {useEffect,useRef,useState,type RefObject} from "react";

export function ConversationRail({scroll,questions}:{scroll:RefObject<HTMLElement|null>;questions:{id:string;text:string}[]}){
  const [current,setCurrent]=useState(0);
  const rail=useRef<HTMLElement>(null);
  const [preview,setPreview]=useState<{top:number;left:number;text:string}>();
  useEffect(()=>{
    const host=scroll.current;
    if(!host)return;
    let frame=0;
    const update=()=>{
      cancelAnimationFrame(frame);
      frame=requestAnimationFrame(()=>{
        const rows=host.querySelectorAll<HTMLElement>("[data-question]");
        const edge=host.getBoundingClientRect().top+65;
        let index=0;
        if(host.scrollHeight-host.clientHeight-host.scrollTop<3)index=Math.max(0,rows.length-1);
        else for(let i=0;i<rows.length&&rows[i].getBoundingClientRect().top<=edge;i++)index=i;
        setCurrent(index);
      });
    };
    update();
    host.addEventListener("scroll",update);
    const resize=new ResizeObserver(update);
    if(host.firstElementChild)resize.observe(host.firstElementChild);
    return ()=>{host.removeEventListener("scroll",update);resize.disconnect();cancelAnimationFrame(frame);};
  },[scroll,questions.length]);
  useEffect(()=>{
    const list=rail.current;
    const active=list?.querySelector("button[aria-current=true]");
    if(active&&list&&!list.matches(":hover"))active.scrollIntoView({block:"nearest"});
  },[current]);
  return <>
    <nav ref={rail} className="question-rail" aria-label="跳转到提问" onScroll={()=>setPreview(undefined)}>
      {questions.map(({id,text},i)=>{
        const label=text.trim().replace(/\s+/g," ").slice(0,100)||"图片提问";
        const show=(target:HTMLButtonElement)=>{
          const rect=target.getBoundingClientRect();
          setPreview({top:rect.top,left:rect.right+8,text:label});
        };
        return <button key={id} aria-label={"第 "+(i+1)+" 问 · "+label} aria-current={current===i}
          onFocus={e=>show(e.currentTarget)} onBlur={()=>setPreview(undefined)}
          onMouseEnter={e=>show(e.currentTarget)} onMouseLeave={()=>setPreview(undefined)}
          onClick={()=>{
            setPreview(undefined);
            const host=scroll.current;
            const row=host?.querySelectorAll<HTMLElement>("[data-question]")[i];
            if(host&&row)host.scrollTo({top:host.scrollTop+row.getBoundingClientRect().top-host.getBoundingClientRect().top-18,
              behavior:matchMedia("(prefers-reduced-motion: reduce)").matches?"instant":"smooth"});
          }}><span/></button>;
      })}
    </nav>
    {preview&&<div className="question-preview" style={{top:preview.top,left:preview.left}}>{preview.text}</div>}
  </>;
}
