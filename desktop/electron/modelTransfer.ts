import {createCipheriv,createDecipheriv,randomBytes,randomUUID,scrypt} from "node:crypto";
import type {ModelCatalog} from "./openCodeConfig";

export const MAX_MODEL_PACKAGE_BYTES=2*1024*1024;
const format="local-coding-agent.models";
type Header={format:typeof format;schema_version:1;catalog:ModelCatalog;chat_default:string;chat_vision:string};
type Envelope={salt:string;nonce:string;tag:string;data:string};
export type ModelPackage=Header&{credentials?:Envelope};
type Secrets=Record<string,string>;

function passwordKey(password:unknown,salt:Buffer){
  if(typeof password!=="string"||password.length<12||password.length>256)
    throw new Error("请输入 12～256 个字符的独立迁移密码");
  return new Promise<Buffer>((resolve,reject)=>{
    scrypt(password,salt,32,{N:32768,r:8,p:1,maxmem:64*1024*1024},(error,key)=>error?reject(error):resolve(key));
  });
}

export function selectTransferModels(catalog:ModelCatalog,selection:unknown,chatDefault:string,chatVision:string) {
  const choice=selection as {kind?:unknown;id?:unknown};
  if(!choice || !["all","connection","profile"].includes(String(choice.kind)))
    throw new Error("请选择导出范围");
  const profiles=catalog.profiles.filter(profile=>choice.kind==="all" ||
    (choice.kind==="profile"?profile.model_profile_id:profile.connection_id)===choice.id);
  const connections=catalog.connections.filter(connection=>choice.kind==="all" ||
    choice.kind==="connection"&&connection.connection_id===choice.id ||
    profiles.some(profile=>profile.connection_id===connection.connection_id));
  if(!connections.length||choice.kind==="profile"&&!profiles.length)throw new Error("请选择已保存的模型或连接");
  const contains=(id:string)=>profiles.some(profile=>profile.model_profile_id===id);
  const header:Header={format,schema_version:1,
    catalog:{connections:connections.map(item=>({...item,credential_reference:null})),profiles},
    chat_default:contains(chatDefault)?chatDefault:"",chat_vision:contains(chatVision)?chatVision:"",
  };
  return {header,connections};
}

export async function encryptTransfer(header:Header,secrets:Secrets,password:unknown):Promise<ModelPackage>{
  const salt=randomBytes(16),nonce=randomBytes(12),key=await passwordKey(password,salt);
  const clear=Buffer.from(JSON.stringify(secrets),"utf8");
  try{
    const cipher=createCipheriv("aes-256-gcm",key,nonce);
    cipher.setAAD(Buffer.from(JSON.stringify(header),"utf8"));
    const data=Buffer.concat([cipher.update(clear),cipher.final()]);
    return {...header,credentials:{salt:salt.toString("hex"),nonce:nonce.toString("hex"),
      tag:cipher.getAuthTag().toString("hex"),data:data.toString("base64")}};
  }finally{clear.fill(0);key.fill(0);}
}

export function readModelPackage(text:string):ModelPackage{
  let parsed:ModelPackage;
  try {parsed=JSON.parse(text);} catch {throw new Error("模型配置包 JSON 无效");}
  if(parsed?.format!==format||parsed.schema_version!==1||
     Object.keys(parsed).some(name=>!["format","schema_version","catalog","chat_default","chat_vision","credentials"].includes(name))||
     !Array.isArray(parsed.catalog?.connections)||!Array.isArray(parsed.catalog?.profiles)||
     parsed.catalog.connections.some(item=>item?.credential_reference!==null)||
     typeof parsed.chat_default!=="string"||typeof parsed.chat_vision!=="string")
    throw new Error("模型配置包版本或字段无效");
  const value=parsed.credentials;
  if(value!==undefined&&(!value||Object.keys(value).length!==4||
      typeof value.salt!=="string"||!/^[a-f0-9]{32}$/.test(value.salt)||
      typeof value.nonce!=="string"||!/^[a-f0-9]{24}$/.test(value.nonce)||
      typeof value.tag!=="string"||!/^[a-f0-9]{32}$/.test(value.tag)||
      typeof value.data!=="string"||value.data.length>750000||!value.data||!/^[A-Za-z0-9+/]+={0,2}$/.test(value.data)))
    throw new Error("模型配置包凭据格式无效");
  return parsed;
}

export async function decryptTransfer(input:ModelPackage,password:unknown):Promise<Secrets>{
  const {credentials,...header}=input;
  if(!credentials)return Object.create(null);
  const key=await passwordKey(password,Buffer.from(credentials.salt,"hex"));
  let clear:Buffer|undefined;
  try{
    const decoder=createDecipheriv("aes-256-gcm",key,Buffer.from(credentials.nonce,"hex"));
    decoder.setAAD(Buffer.from(JSON.stringify(header),"utf8"));
    decoder.setAuthTag(Buffer.from(credentials.tag,"hex"));
    clear=Buffer.concat([decoder.update(Buffer.from(credentials.data,"base64")),decoder.final()]);
    const values=JSON.parse(clear.toString("utf8"));
    const allowed=new Set(input.catalog.connections.filter(item=>item.provider_type==="openai_compatible").map(item=>item.connection_id));
    if(!values||typeof values!=="object"||Array.isArray(values)||Object.entries(values).some(([id,value])=>
      !allowed.has(id)||typeof value!=="string"||!value||value.length>16000))throw new Error();
    return Object.assign(Object.create(null),values);
  } catch {throw new Error("迁移密码错误或配置包完整性校验失败");}
  finally{clear?.fill(0);key.fill(0);}
}

export function mergeModelPackage(current:ModelCatalog,input:ModelPackage,secrets:Secrets,mode:unknown,existing:Secrets) {
  if(mode!=="merge"&&mode!=="update"&&mode!=="copy")throw new Error("无效导入策略");
  const result={connections:[...current.connections],profiles:[...current.profiles]};
  const updates:Secrets=Object.create(null);
  const mapping=new Map<string,string>();
  const matches=(source:ModelCatalog["connections"][number],item:ModelCatalog["connections"][number])=>{
    const secret=secrets[source.connection_id];
    return item.provider_type===source.provider_type&&item.base_url===source.base_url&&
      (!secret||secret===existing[item.credential_reference??""]);
  };
  // Reserve exact identities first. Multiple accounts can use the same API URL.
  const originals=new Map<string,ModelCatalog["connections"][number]>();
  const usedConnections=new Set<string>();
  if(mode!=="copy")for(const source of input.catalog.connections){
    const exact=current.connections.find(item=>item.connection_id===source.connection_id&&matches(source,item));
    if(exact){originals.set(source.connection_id,exact);usedConnections.add(exact.connection_id);}
  }
  for(const source of input.catalog.connections){
    const secret=secrets[source.connection_id];
    const original=mode==="copy"?undefined:originals.get(source.connection_id)??current.connections.find(item=>
      !usedConnections.has(item.connection_id)&&item.display_name===source.display_name&&matches(source,item));
    const id=original?.connection_id??randomUUID();
    mapping.set(source.connection_id,id);
    if(original){
      usedConnections.add(original.connection_id);
      if(mode==="update")result.connections[result.connections.indexOf(original)]={...original,display_name:source.display_name};
    }else{
      const credential_reference=secret?"connection-"+id:null;
      result.connections.push({...source,connection_id:id,credential_reference});
      if(credential_reference)updates[credential_reference]=secret;
    }
  }
  const profiles=new Map<string,string>();
  const matched=new Set<string>();
  for(const source of input.catalog.profiles){
    const connectionId=mapping.get(source.connection_id);
    if(!connectionId)throw new Error("模型配置包中缺少关联连接");
    const candidates=mode==="copy"?[]:current.profiles.filter(item=>item.connection_id===connectionId&&item.model_id===source.model_id&&!matched.has(item.model_profile_id));
    const original=candidates.find(item=>item.model_profile_id===source.model_profile_id)??candidates[0];
    const next={...source,connection_id:connectionId,model_profile_id:original?.model_profile_id??randomUUID()};
    profiles.set(source.model_profile_id,next.model_profile_id);
    if(!original)result.profiles.push(next);
    else {
      matched.add(original.model_profile_id);
      if(mode==="update")result.profiles[result.profiles.indexOf(original)]=next;
    }
  }
  const remap=(id:string)=>profiles.get(id)??"";
  return {catalog:result,secrets:updates,chat_default:remap(input.chat_default),chat_vision:remap(input.chat_vision)};
}
