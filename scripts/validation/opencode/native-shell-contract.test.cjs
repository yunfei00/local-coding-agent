const {test}=require("node:test");
const assert=require("node:assert/strict");
const {inspectAsk}=require("./native-shell-contract.cjs");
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
