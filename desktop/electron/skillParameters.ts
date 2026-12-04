export const parameterTypes=["string","number","boolean","date","time","enum","file","directory","url","credential"] as const;
export type ParameterValue=string|number|boolean;
export type SkillParameter={id:string;label:string;type:typeof parameterTypes[number];required:boolean;
  default?:ParameterValue;choices?:string[]};
export type SkillParameterSchema={schema_version:1;fields:SkillParameter[]};

function record(input:unknown):input is Record<string,unknown>{
  return !!input&&typeof input==="object"&&!Array.isArray(input);
}

function cleanText(value:unknown,limit=1024):value is string{
  return typeof value==="string"&&value.length<=limit&&value.trim().length>0&&!/[\u0000-\u001f\u007f]/.test(value);
}

function checkedValue(field:SkillParameter,input:unknown):ParameterValue{
  if(field.type==="boolean"&&typeof input==="boolean")return input;
  if(field.type==="number"&&typeof input==="number"&&Number.isFinite(input))return input;
  if(cleanText(input)){
    if(field.type==="string")return input;
    if(field.type==="enum"&&field.choices?.includes(input))return input;
    if(field.type==="date"&&/^\d{4}-\d{2}-\d{2}$/.test(input)){
      const instant=new Date(input+"T00:00:00Z");
      if(Number.isFinite(instant.getTime())&&instant.toISOString().slice(0,10)===input)return input;
    }
    if(field.type==="time"&&/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(input))return input;
    if((field.type==="file"||field.type==="directory")&&!/^(?:[\\/]|[A-Za-z]:)/.test(input)&&
      !input.split(/[\\/]/).includes(".."))return input;
    if(field.type==="credential"&&/^[a-f0-9-]{36}$/.test(input))return input;
    if(field.type==="url"){
      try{const url=new URL(input);if(url.protocol==="https:"&&!url.username&&!url.password&&!url.hash)return url.href;}
      catch{/* Report the invalid parameter below. */}
    }
  }
  throw new Error(`技能参数 ${field.id} 的值无效`);
}

export function parseSkillParameterSchema(input:unknown):SkillParameterSchema{
  if(!record(input)||input.schema_version!==1||!Array.isArray(input.fields)||input.fields.length>32)
    throw new Error("技能参数定义无效");
  const seen=new Set<string>();
  const fields=input.fields.map((value):SkillParameter=>{
    if(!record(value)||typeof value.id!=="string"||!/^[a-z][a-z0-9_]{0,39}$/.test(value.id)||seen.has(value.id)||
      !cleanText(value.label,100)||!parameterTypes.includes(value.type as SkillParameter["type"])||typeof value.required!=="boolean"||
      /password|secret|token|cookie|api_key/i.test(value.id)&&value.type!=="credential")throw new Error("技能参数名称、类型或必填设置无效");
    seen.add(value.id);
    const field:SkillParameter={id:value.id,label:value.label,type:value.type as SkillParameter["type"],required:value.required};
    if(field.type==="enum"){
      if(!Array.isArray(value.choices)||!value.choices.length||value.choices.length>64||
         value.choices.some(choice=>!cleanText(choice,128))||new Set(value.choices).size!==value.choices.length)throw new Error("枚举选项无效");
      field.choices=[...value.choices];
    }
    if(value.default!==undefined){
      if(field.type==="credential")throw new Error("技能文件不能预设凭据 ID");
      field.default=checkedValue(field,value.default);
    }
    return field;
  });
  return {schema_version:1,fields};
}

export function bindSkillValues(schema:SkillParameterSchema|undefined,input:unknown){
  const provided=input??{};
  if(!record(provided))throw new Error("技能参数值无效");
  const fields=schema?.fields??[];
  const values:Record<string,ParameterValue>=Object.create(null);
  for(const field of fields){
    const value=Object.hasOwn(provided,field.id)?provided[field.id]:field.default;
    if(value===undefined||value===""){
      if(field.required)throw new Error(`请填写技能参数 ${field.label}`);
    }else values[field.id]=checkedValue(field,value);
  }
  if(Object.keys(provided).some(key=>!fields.some(field=>field.id===key)))throw new Error("技能参数定义已变更，请重新配置");
  return values;
}
