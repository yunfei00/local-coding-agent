/* Actual isolated Chromium, HTTPS policy via exact Origin validation, and local SSO fixtures. */
const assert=require("node:assert/strict");
const fs=require("node:fs/promises");
const path=require("node:path");
const {randomBytes}=require("node:crypto");
const {createServer}=require("node:http");
const {_electron}=require("../../desktop/node_modules/playwright-core");
const {closeOwnedApplication}=require("./live_gui_guard.cjs");

async function main(){
  const reports=path.resolve("validation-reports");
  await fs.mkdir(reports,{recursive:true});
  const folder=await fs.mkdtemp(path.join(reports,"v251-cross-login-"));
  const secret=randomBytes(24).toString("hex");
  const ticket=randomBytes(16).toString("hex");
  const servers=[];
  const listen=async handler=>{
    const server=createServer(handler);
    servers.push(server);
    await new Promise(resolve=>server.listen(0,"127.0.0.1",resolve));
    return "http://127.0.0.1:"+server.address().port;
  };
  const hits={authentication:0,business:0,intermediate:0};
  let browser;
  try{
    const auth=await listen(async(req,res)=>{
      if(req.url!=="/authenticate")return res.writeHead(404).end();
      if(req.method==="GET"){
        res.setHeader("Content-Type","text/html; charset=utf-8");
        return res.end('<form method="post" action="/authenticate"><input id="name" name="name"><input id="password" name="password" type="password"><button id="send">Login</button></form>');
      }
      const chunks=[];
      for await(const chunk of req)chunks.push(chunk);
      const data=new URLSearchParams(Buffer.concat(chunks).toString());
      if(data.get("name")!=="fixture-user"||data.get("password")!==secret)return res.writeHead(401).end();
      hits.authentication++;
      res.writeHead(303,{Location:redirect+"/authorize"}).end();
    });
    const business=await listen((req,res)=>{
      if(req.url==="/login")return res.writeHead(302,{Location:auth+"/authenticate"}).end();
      if(req.url==="/callback?ticket="+ticket){
        hits.business++;
        res.setHeader("Content-Type","text/html; charset=utf-8");
        return res.end('<p id="ready">VERIFIED_BUSINESS</p>');
      }
      res.writeHead(404).end();
    });
    const redirect=await listen((req,res)=>{
      if(req.url!=="/authorize")return res.writeHead(404).end();
      hits.intermediate++;
      res.writeHead(302,{Location:business+"/callback?ticket="+ticket}).end();
    });
    const env=Object.fromEntries(Object.entries(process.env).filter(([key])=>!key.startsWith("LCA_")&&key!=="ELECTRON_RUN_AS_NODE"));
    Object.assign(env,{LCA_DATA_DIR:path.join(folder,"agent"),LCA_DESKTOP_DATA_DIR:path.join(folder,"desktop"),
      LCA_PROVIDER:"ollama",LCA_OLLAMA_URL:"http://127.0.0.1:1"});
    browser=await _electron.launch({executablePath:require("../../desktop/node_modules/electron"),
      args:[path.resolve("desktop"),"--disable-gpu"],env});
    const result=await browser.evaluate(async({app,safeStorage},args)=>{
      const path=process.getBuiltinModule("node:path");
      const load=process.getBuiltinModule("node:module").createRequire(path.join(app.getAppPath(),"package.json"));
      const {WebsiteCredentialVault}=load("./dist-electron/websiteCredentials.js");
      const {ManagedWebsite}=load("./dist-electron/managedWebsite.js");
      const {parseWebsiteWorkflow}=load("./dist-electron/websiteWorkflow.js");
      const vault=new WebsiteCredentialVault(path.join(app.getPath("userData"),"sso-fixture.json"),{
        available:()=>safeStorage.isEncryptionAvailable(),encrypt:text=>safeStorage.encryptString(text),
        decrypt:value=>safeStorage.decryptString(value),
      },true);
      const credential=vault.save({origin:args.auth,name:"Auth fixture",kind:"password",username:"fixture-user",secret:args.secret});
      const base={schema_version:1,origin:args.business,login:{page:"/login",username:"#name",password:"#password",
        submit:"#send",success:"#ready",pageSeconds:3,confirmationSeconds:3},version:"#ready",checksum:"#ready",download:"#ready"};
      const execute=async login=>{
        const approved=parseWebsiteWorkflow({...base,login:{...base.login,...login}},true);
        const chromium=new ManagedWebsite(args.business,false,AbortSignal.timeout(12_000),true);
        try{
          await chromium.login(vault,credential.id,credential.revision,approved.login);
          return await chromium.text("#ready");
        }finally{await chromium.close();}
      };
      let denied=false,redirectDenied=false;
      try{await execute({});}catch{denied=true;}
      try{await execute({authOrigin:args.auth});}catch{redirectDenied=true;}
      const visible=await execute({authOrigin:args.auth,redirectOrigins:[args.redirect]});
      return {denied,redirectDenied,visible};
    },{auth,business,redirect,secret});
    assert.deepEqual(result,{denied:true,redirectDenied:true,visible:"VERIFIED_BUSINESS"});
    assert.deepEqual(hits,{authentication:2,business:1,intermediate:1});
    const report={status:"PASS",hits,checks:["foreign_authority_denied","unlisted_redirect_denied","explicit_auth_and_redirect_allowed"]};
    await fs.writeFile(path.join(folder,"report.json"),JSON.stringify(report,null,2));
    console.log(JSON.stringify({...report,folder}));
  }finally{
    if(browser)assert(!(await closeOwnedApplication(browser,browser.process())).forced);
    for(const server of servers){server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}
  }
}
main().catch(error=>{console.error(error);process.exitCode=1;});
