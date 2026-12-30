import type {ComponentProps, ReactNode} from "react";
import {Icon} from "./Icon";
import {Modal} from "./Modal";

type SymbolName = ComponentProps<typeof Icon>["name"];

export function Mark({icon, tone="blue"}:{icon:SymbolName; tone?:string}) {
  return <span className={"mg-mark mg-"+tone}><Icon name={icon}/></span>;
}

export function Search({label, value, change}:{label:string; value:string; change:(value:string)=>void}) {
  return <label className="mg-search">
    <Icon name="search"/>
    <input type="search" aria-label={label} placeholder={label} value={value} onChange={e=>change(e.target.value)}/>
  </label>;
}

export function Feedback({error, message}:{error:string; message?:string}) {
  if(error) return <div className="mg-feedback" role="alert">{error}</div>;
  return message ? <div className="mg-feedback" role="status">{message}</div> : null;
}

export function ManagementDialog({title, children, footer, error, busy, onClose, wide=false}:{
  title:string; children:ReactNode; footer?:ReactNode; error:string; busy:boolean; onClose:()=>void; wide?:boolean;
}) {
  return <Modal title={title} busy={busy} onClose={onClose} className={"management mg-dialog"+(wide?" mg-wide":"")}>
    <div className="mg-dialog-body">{children}</div>
    <Feedback error={error}/>
    {footer && <footer className="mg-footer">{footer}</footer>}
  </Modal>;
}
