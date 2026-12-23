// OpenCode needs an explicit output reservation. Use one policy for every local entry point.
export function resolveLocalModelLimits(contextWindow?:number|null,outputLimit?:number|null){
 const context=contextWindow??32768;
 const maxOutput=outputLimit??Math.min(8192,Math.floor(context/4));
 return {context,maxOutput};
}
export type SharedLocalProfile={id:string;label:string;model:string;port:number;baseUrl:string;context:number;maxOutput:number};
export function sharedLocalProfiles(value:unknown):SharedLocalProfile[]{
 const catalog=value as {connections?:unknown;profiles?:unknown};
 if(!Array.isArray(catalog?.connections)||!Array.isArray(catalog?.profiles))return [];
 const connections=catalog.connections;
 const result:SharedLocalProfile[]=[];
 for(const p of catalog.profiles){
  if(!p||typeof p.model_profile_id!=="string"||typeof p.model_id!=="string"||!/^[a-zA-Z0-9][a-zA-Z0-9_.:/-]{0,127}$/.test(p.model_id))continue;
  const c=connections.find(c=>c?.connection_id===p.connection_id);
  if(!c||c.enabled!==true||c.provider_type!=="ollama"||typeof c.base_url!=="string")continue;
  let url:URL;try{url=new URL(c.base_url);}catch{continue;}
  if(url.protocol!=="http:"||!(/^(localhost|127\.\d+\.\d+\.\d+|10\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+|172\.(1[6-9]|2\d|3[01])\.\d+\.\d+)$/.test(url.hostname))||url.username||url.password||url.search||url.hash||url.pathname!=="/")continue;
  const {context,maxOutput}=resolveLocalModelLimits(p.context_window,p.max_output_tokens);
  if(!Number.isSafeInteger(context)||context<1024||context>1048576||!Number.isSafeInteger(maxOutput)||maxOutput<64||maxOutput>131072||maxOutput>=context)continue;
  result.push({id:p.model_profile_id,label:String(p.display_name??p.model_id).slice(0,128),model:p.model_id,port:Number(url.port||80),baseUrl:url.origin,context,maxOutput});
 }
 return result.slice(0,500);
}
