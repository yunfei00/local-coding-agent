const {createServer}=require("node:http");
const {createHash,randomBytes}=require("node:crypto");

async function startSite(){
  const username="fixture-"+randomBytes(8).toString("hex");
  const password=randomBytes(24).toString("base64url");
  const session=randomBytes(18).toString("hex");
  const marker=randomBytes(12).toString("hex");
  const file=Buffer.from("Synthetic release report: "+marker+"\n");
  const sha256=createHash("sha256").update(file).digest("hex");
  const hits={login:0,rejected:0,download:0,lookups:0};
  const server=createServer(async(req,res)=>{
    const html=page=>{res.setHeader("Content-Type","text/html; charset=utf-8");res.end(page);};
    const signedIn=req.headers.cookie?.split(";").some(value=>value.trim()==="fixture="+session);
    if(req.method==="GET"&&req.url==="/login"){
      return html('<form method="post" action="/login"><label>Username <input id="user" name="user"></label>'+
        '<label>Password <input type="password" id="pass" name="pass"></label><button id="sign-in">Sign in</button></form>');
    }
    if(req.method==="POST"&&req.url==="/login"){
      hits.login++;
      let body="";
      for await(const chunk of req){
        body+=chunk.toString();
        if(body.length>8192){res.writeHead(413).end();return;}
      }
      const values=new URLSearchParams(body);
      if(values.get("user")!==username||values.get("pass")!==password){
        hits.rejected++;
        res.writeHead(401).end("Login rejected");
        return;
      }
      res.writeHead(303,{Location:"/releases","Set-Cookie":"fixture="+session+"; Path=/; HttpOnly; SameSite=Strict"}).end();
      return;
    }
    if(!signedIn){res.writeHead(302,{Location:"/login"}).end();return;}
    if(req.url==="/releases"){
      hits.lookups++;
      return html('<main id="ready"><p id="version">2026.1</p><span id="sha">'+sha256+'</span>'+
        '<a id="download" href="/artifact">Download</a></main>');
    }
    if(req.url==="/artifact"){
      hits.download++;
      res.writeHead(200,{"Content-Type":"text/plain","Content-Length":file.length,
        "Content-Disposition":'attachment; filename="release-report.txt"'}).end(file);
      return;
    }
    res.writeHead(404).end();
  });
  await new Promise(resolve=>server.listen(0,"127.0.0.1",resolve));
  return {origin:"http://127.0.0.1:"+server.address().port,username,password,hits,marker,sha256,
    close(){server.closeAllConnections();return new Promise(resolve=>server.close(resolve));}};
}

module.exports={startSite};
