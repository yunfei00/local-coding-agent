const {test}=require("node:test");
const assert=require("node:assert/strict");
const {inspectAsk,inspectCorrelation}=require("./native-shell-contract.cjs");
const expected={command:"echo marker > file.txt",cwd:process.cwd(),session:"session_fixture"};
test("permission patterns are not evidence of the exact command",()=>{
  const result=inspectAsk({sessionID:expected.session,action:"shell",requestID:"per_test",resources:[expected.command]},expected);
  assert.equal(result.commandExact,false);
  assert.equal(result.cwdExact,false);
  assert.equal(result.operationIdentity,false);
});
test("exact input and operation identity can be evaluated without wildcard inference",()=>{
  const result=inspectAsk({sessionID:expected.session,action:"shell",requestID:"per_test",metadata:{input:{command:expected.command,cwd:expected.cwd},callID:"call_fixture"}},expected);
  assert.equal(result.commandExact,true);
  assert.equal(result.cwdExact,true);
  assert.equal(result.operationIdentity,true);
});
test("relative or missing cwd and empty request id cannot prove the contract",()=>{
  const result=inspectAsk({sessionID:expected.session,action:"shell",requestID:"",metadata:{input:{command:expected.command,cwd:"."},callID:"call_fixture"}},expected);
  assert.equal(result.cwdExact,false);
  assert.equal(result.cwdAbsolute,false);
  assert.equal(result.requestIdentity,false);
});

test("tool association requires an exact source tuple and does not prove final invocation",()=>{
  const e={type:"session.tool.called",data:{sessionID:expected.session,assistantMessageID:"msg",id:"call",
    input:{command:expected.command,workdir:expected.cwd}}};
  assert.equal(inspectCorrelation({},[e],expected).exactSourceMatches,0);
  const ask={source:{type:"tool",messageID:"msg",id:"call"}};
  const linked=inspectCorrelation(ask,[e],expected);
  assert.equal(linked.exactSourceMatches,1);assert.equal(linked.inputCommandExact,true);
  assert.equal(linked.finalInvocationVerified,false);
  assert.equal(inspectCorrelation(ask,[e,e],expected).exactSourceMatches,2);
});

test("shared receipt validation accepts verified launcher ancestry, rejects mismatched identities and nonempty Jobs",()=>{
  const {confirmedHostExit}=require("../../../desktop/electron/hostReceipt.js");
  const identity_chain=[{pid:1,creation_time:"100"},{pid:2,creation_time:"200"},{pid:3,creation_time:"300"}];
  const proof={token:"fixture",owner_pid:1,launcher_pid:2,host_pid:3,identity_chain,identity_verified:true,
    child_pid:4,child_creation_time:"400",state:"clean",confirmed_exit:true,active_processes:0,
    job_state:"empty",job_cleanup:{confirmed_exit:true,active_processes:0}};
  assert.equal(confirmedHostExit(proof,"fixture",2,1),true);
  assert.equal(confirmedHostExit(proof,"fixture",3,1),false);
  assert.equal(confirmedHostExit({...proof,identity_chain:[...identity_chain.slice(0,2),{pid:3,creation_time:"10"}]},"fixture",2,1),false);
  assert.equal(confirmedHostExit({...proof,job_cleanup:{confirmed_exit:true,active_processes:1}},"fixture",2,1),false);
  assert.equal(confirmedHostExit({...proof,job_state:"assigned"},"fixture",2,1),false);
  assert.equal(confirmedHostExit({...proof,token:"old"},"fixture",2,1),false);
});
