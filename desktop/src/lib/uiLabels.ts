export const modelRole:Record<string,string>={planner:"规划",executor:"执行",reviewer:"审查",escalation:"升级处理"};
export const budgetLabel:Record<string,string>={
  api_calls:"每任务请求次数",api_tokens:"每任务累计 Token",api_cost:"每任务费用上限",local_repairs:"本地修复次数",
  task_seconds:"任务总时限（秒）",request_seconds:"单次请求（秒）",verification_seconds:"单次验证（秒）",
  global_api_calls:"全局请求次数",global_api_tokens:"全局累计 Token",global_api_cost:"全局费用上限",planning_attempts:"规划尝试次数"
};
export const policyLabel:Record<string,string>={"single-agent":"单智能体（在线）","local-first":"本地优先","local-only":"仅本地","api-only":"仅在线"};
export function testStatus(status?:string){
  return status==="PASS"?"通过":status==="FAIL"?"失败":"未测试";
}
