import {useState} from "react";
import Markdown from "react-markdown";
import {parameterTypes,type SkillParameter,type SkillParameterSchema} from "../../electron/skillParameters";
import {ManagementDialog} from "./Management";

type WorkflowForm={schema_version:1;origin:string;login:{page:string;username:string;password:string;submit:string;success:string;
  pageSeconds?:number;confirmationSeconds?:number;authOrigin?:string;redirectOrigins?:string[]};
  version:string;checksum:string;download:string;parameters?:SkillParameterSchema};
export type Editor={name:string;manifest:string;edit:boolean;workflow?:WorkflowForm;parameters?:SkillParameterSchema};
const emptyWebsite=():WorkflowForm=>({schema_version:1,origin:"",login:{page:"/login",username:"",password:"",submit:"",success:""},
  version:"",checksum:"",download:""});

function ParameterEditor({schema,onChange,website=false}:{schema?:SkillParameterSchema;onChange:(value:SkillParameterSchema)=>void;website?:boolean}){
  const fields=schema?.fields??[];
  const edit=(index:number,patch:Partial<SkillParameter>)=>onChange({schema_version:1,fields:fields.map((field,i)=>i===index?{...field,...patch}:field)});
  return <section className="mg-parameters"><h3>运行参数</h3>
    {website?<p>网页查询和下载定位可通过双花括号引用参数，例如 <code>{"#release-{{channel}}"}</code>。</p>:
      <p>任务运行时向本地模型提供填写的参数，凭据引用由应用保留。</p>}
    {fields.map((field,index)=><div className="mg-fields mg-param" key={index}>
      <label>参数标识<input value={field.id} onChange={event=>edit(index,{id:event.target.value})}/></label>
      <label>显示名称<input value={field.label} onChange={event=>edit(index,{label:event.target.value})}/></label>
      <label>参数类型<select value={field.type} onChange={event=>edit(index,{type:event.target.value as SkillParameter["type"],default:undefined,choices:undefined})}>
        {parameterTypes.map(item=><option key={item} value={item}>{item}</option>)}
      </select></label>
      <label className="mg-check"><input type="checkbox" checked={field.required} onChange={event=>edit(index,{required:event.target.checked})}/>必填</label>
      {field.type==="enum"&&<label>枚举（逗号分隔）<input value={field.choices?.join(",")??""}
        onChange={event=>edit(index,{choices:event.target.value.split(",")})}/></label>}
      {field.type!=="credential"&&(field.type==="boolean"?<label>默认值<select value={field.default===undefined?"":String(field.default)}
        onChange={event=>edit(index,{default:event.target.value===""?undefined:event.target.value==="true"})}>
        <option value="">无</option><option value="true">是</option><option value="false">否</option>
      </select></label>:<label>默认值<input type={field.type==="number"?"number":field.type==="date"?"date":field.type==="time"?"time":"text"}
        value={typeof field.default==="boolean"?"":field.default??""} onChange={event=>edit(index,{default:event.target.value===""?undefined:
          field.type==="number"?event.target.valueAsNumber:event.target.value})}/></label>)}
      <button type="button" onClick={()=>onChange({schema_version:1,fields:fields.filter((_field,i)=>i!==index)})}>删除参数</button>
    </div>)}
    <button type="button" disabled={fields.length>=32} onClick={()=>onChange({schema_version:1,fields:[...fields,{id:"",label:"",type:"string",required:true}]})}>添加参数定义</button>
  </section>;
}

export function SkillEditor({initial,scope,locked,busy,error,close,save}:{
  initial:Editor;scope:string;locked:boolean;busy:boolean;error:string;close:()=>void;save:(editor:Editor,destination:string)=>void;
}){
  const [editor,setEditor]=useState(initial);
  const [destination,setDestination]=useState(scope);
  const [preview,setPreview]=useState(false);
  return <ManagementDialog wide title={editor.edit?"编辑技能":"创建技能"} error={error} busy={busy} onClose={close}
    footer={<>
      <span className="mg-left">保存后默认禁用</span>
      <button disabled={busy} onClick={close}>取消编辑</button>
      <button className="mg-primary" disabled={locked||!editor.name.trim()} onClick={()=>save(editor,destination)}>保存技能</button>
    </>}>
    <section aria-label="技能编辑器">
      <fieldset className="mg-stack" disabled={locked}>
      <div className="mg-fields">
      <label>技能标识<input disabled={locked||editor.edit} placeholder="example-skill" value={editor.name}
        onChange={event=>{
          const name=event.target.value;
          setEditor({...editor,name,manifest:editor.manifest.replace(/^name:.*$/m,"name: "+name)});
        }}/></label>
      <label>生效范围<select value={destination} disabled={editor.edit} onChange={e=>setDestination(e.target.value)}>
        <option value="global">全局</option><option value="project">当前工程</option>
      </select></label>
      </div>
      <div className="mg-between"><strong>SKILL.md</strong>
        <button type="button" onClick={()=>setPreview(!preview)}>{preview?"返回编辑":"预览 Markdown"}</button>
      </div>
      {preview?<div className="message-content mg-preview"><Markdown skipHtml components={{img:()=>null,a:({children})=><span>{children}</span>}}>
        {editor.manifest.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/,"")}
      </Markdown></div>:<textarea aria-label="SKILL.md" spellCheck={false} className="mg-manifest" rows={12} disabled={locked} value={editor.manifest}
        onChange={event=>setEditor({...editor,manifest:event.target.value})}/>}
      <p>文件头的 name 需匹配技能标识，description 用于说明适用场景。请勿写入密码或令牌。</p>
      {!editor.workflow&&<ParameterEditor schema={editor.parameters} onChange={parameters=>setEditor({...editor,parameters})}/>}
      <details open={Boolean(editor.workflow)}><summary>网站工作流</summary>
        {!editor.workflow?<button onClick={()=>setEditor({...editor,workflow:{...emptyWebsite(),parameters:editor.parameters},parameters:undefined})}>配置网站工作流</button>:<>
          <div className="mg-fields">
            {Object.entries({origin:"站点 Origin",version:"版本元素",checksum:"SHA256 元素",download:"下载链接元素"}).map(([key,label])=>
              <label key={key}>{label}<input value={editor.workflow?.[key as "origin"|"version"|"checksum"|"download"]}
                onChange={event=>setEditor({...editor,workflow:{...editor.workflow!,[key]:event.target.value}})}/></label>)}
            {Object.entries({page:"登录路径",username:"用户名元素",password:"密码元素",submit:"登录按钮",success:"成功标记"}).map(([key,label])=>
              <label key={key}>{label}<input value={editor.workflow?.login[key as "page"|"username"|"password"|"submit"|"success"]}
                onChange={event=>setEditor({...editor,workflow:{...editor.workflow!,login:{...editor.workflow!.login,[key]:event.target.value}}})}/></label>)}
            <label>授权认证站点 Origin（可选）<input value={editor.workflow.login.authOrigin??""}
              onChange={event=>setEditor({...editor,workflow:{...editor.workflow!,login:{...editor.workflow!.login,
                authOrigin:event.target.value||undefined}}})}/></label>
            <label>允许的登录跳转 Origin（每行一个）<textarea
              defaultValue={editor.workflow.login.redirectOrigins?.join("\n")??""}
              onChange={event=>setEditor({...editor,workflow:{...editor.workflow!,login:{...editor.workflow!.login,
                redirectOrigins:event.target.value.split(/\r?\n/).map(item=>item.trim()).filter(Boolean)}}})}/></label>
            {(["pageSeconds","confirmationSeconds"] as const).map((key,index)=><label key={key}>
              {index===0?"页面加载等待（秒）":"登录确认等待（秒）"}
              <input type="number" min={1} max={300} placeholder="60" value={editor.workflow?.login[key]??""}
                onChange={event=>setEditor({...editor,workflow:{...editor.workflow!,login:{...editor.workflow!.login,
                  [key]:event.target.value!==""?event.target.valueAsNumber:undefined}}})}/>
            </label>)}
          </div>
          <ParameterEditor website schema={editor.workflow.parameters} onChange={parameters=>setEditor({...editor,workflow:{...editor.workflow!,parameters}})}/>
        </>}
      </details>
      </fieldset>
    </section>
  </ManagementDialog>;
}
