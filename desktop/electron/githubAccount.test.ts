import {randomUUID} from "node:crypto";
import {expect,it} from "vitest";
import {GitHubAccount,type GitHubSecret} from "./githubAccount";

const client="b".repeat(20);
const device={verification_uri:"https://github.com/login/device",device_code:randomUUID(),user_code:"ABCD-EFGH",expires_in:900,interval:5};
const access=randomUUID();
const grant={token_type:"bearer",access_token:access,scope:""};
function setup(data:unknown[],cli?:()=>Promise<unknown>){
  let now=1000,stored:GitHubSecret|undefined;
  const calls:{url:string;auth:string|null;form:URLSearchParams}[]=[];
  const account=new GitHubAccount(async(input,init)=>{
    calls.push({url:String(input),auth:new Headers(init?.headers).get("Authorization"),form:new URLSearchParams(String(init?.body||""))});
    const next=await data.shift();
    return next instanceof Response?next:Response.json(next);
  },{read:()=>stored,save:value=>{stored=value;}},cli,()=>now);
  return {account,calls,read:()=>stored,tick:(n:number)=>{now+=n*1000;}};
}
it("polls only when permitted and never exposes the grant in the account result",async()=>{
  const {account,calls,read,tick}=setup([device,{error:"authorization_pending"},{error:"slow_down"},grant,
    {login:"sample"},[{full_name:"sample/private",private:true},{full_name:"sample/market",private:false}]]);
  const result=await account.begin(client);
  expect(JSON.stringify(result)).not.toContain(device.device_code);
  expect(calls[0].form.toString()).toBe("client_id="+client);
  expect(await account.poll(result.key)).toBeNull();
  expect(calls).toHaveLength(1);
  for(const n of [5,5,9]){tick(n);expect(await account.poll(result.key)).toBeNull();}
  expect(calls).toHaveLength(3);
  expect(calls[1].form.get("device_code")).toBe(device.device_code);
  tick(1);
  expect(await account.poll(result.key)).toEqual({mode:"oauth",login:"sample"});
  expect(read()?.token).toBe(access);
  expect(await account.repositories()).toEqual(["sample/market"]);
  expect(calls.filter(c=>c.auth).every(c=>new URL(c.url).hostname==="api.github.com")).toBe(true);
  expect(calls[4].auth).toBe("Bearer "+access);
  account.disconnect();
  expect(read()).toBeUndefined();
});
it("addresses API files by validated Git object IDs and never follows arbitrary URLs",async()=>{
  const {account,calls}=setup([new Response("public")]);
  const sha="a".repeat(40);
  await expect(account.publicBlob("sample/public","../bad",256)).rejects.toThrow();
  const data=await account.publicBlob("sample/public",sha,256);
  expect(data.toString()).toBe("public");
  expect(calls).toHaveLength(1);
  expect(calls[0].url).toBe("https://api.github.com/repos/sample/public/git/blobs/"+sha);
});
it("rejects unexpected verification hosts, elevated scopes, expired codes and denials",async()=>{
  await expect(setup([{...device,verification_uri:"https://example.org/login"}]).account.begin(client)).rejects.toThrow(/设备码/);
  for(const result of [{...grant,scope:"repo"},{error:"access_denied"},{error:"expired_token"}]){
    const {account,read,tick}=setup([device,result]);
    const {key}=await account.begin(client);
    tick(5);
    await expect(account.poll(key)).rejects.toThrow();
    expect(read()).toBeUndefined();
  }
  const {account,tick,calls}=setup([device]);
  const {key}=await account.begin(client);tick(901);
  await expect(account.poll(key)).rejects.toThrow(/过期/);
  expect(calls).toHaveLength(1);
});
it("cancels a pending exchange without persisting late credentials",async()=>{
  let resolve!:(x:typeof grant)=>void;
  const {account,tick,read}=setup([device,new Promise(res=>{resolve=res;})]);
  const {key}=await account.begin(client);tick(6);
  const task=account.poll(key);account.cancel(key);resolve(grant);
  await expect(task).rejects.toThrow(/取消/);
  expect(read()).toBeUndefined();
});
it("binds CLI to its selected login and never reads a token",async()=>{
  let login="first";
  const {account,calls,read}=setup([],async()=>({login}));
  await account.connectCli();expect(read()?.token).toBe("");
  login="second";
  await expect(account.repositories()).rejects.toThrow(/变更/);
  expect(calls).toHaveLength(0);
});
it("does not echo request secrets or upstream errors",async()=>{
  const {account}=setup([new Response(access,{status:403})]);
  await expect(account.begin(client)).rejects.toThrow(/403/);
  const {account:other}=setup([new Response(access,{status:401})]);
  await expect(other.begin(client)).rejects.not.toThrow(access);
});
it("retries only anonymous reads on transient transport errors",async()=>{
  let attempts=0;
  const account=new GitHubAccount(async()=>{
    attempts++;
    if(attempts!==2)throw new Error("Timeout "+access);
    return new Response("verified");
  },{read:()=>undefined,save:()=>{}});
  expect((await account.metadata("owner/name")).toString()).toBe("verified");
  await expect(account.begin(client)).rejects.toThrow(/^github.com 连接超时，/);
  expect(attempts).toBe(3);
});
