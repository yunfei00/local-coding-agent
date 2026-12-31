import {afterEach,expect,it,vi} from "vitest";
import {ShellApprovals} from "./shellApprovals";

afterEach(()=>vi.useRealTimers());

function fixture() {
  const closed=vi.fn();
  const queue=new ShellApprovals(closed);
  const controller=new AbortController();
  let id="";
  const result=queue.request("turn","thread",controller.signal,ticket=>{id=ticket.id;});
  return {queue,closed,id,result,controller};
}

it("consumes only one decision for its own turn",async()=>{
  const {queue,closed,id,result}=fixture();
  expect(()=>queue.respond(id,"other","allow_once")).toThrow();
  expect(queue.respond(id,"turn","allow_once")).toBe("allow_once");
  expect(queue.respond(id,"turn","deny")).toBe("closed");
  expect(await result).toBe("allow_once");
  expect(closed).toHaveBeenCalledTimes(1);
});

it("removes the card and fails closed on expiry, including delayed clicks",async()=>{
  vi.useFakeTimers();
  const {queue,closed,id,result}=fixture();
  vi.advanceTimersByTime(240_000);
  expect(await result).toBe("expired");
  expect(closed).toHaveBeenCalledWith(expect.objectContaining({id}),"expired");
  expect(queue.respond(id,"turn","allow_once")).toBe("closed");
  const late=fixture();
  vi.setSystemTime(Date.now()+241_000);
  expect(late.queue.respond(late.id,"turn","allow_once")).toBe("expired");
  expect(await late.result).toBe("expired");
});

it("revokes on stop or broker disconnect and does not revive a denied request",async()=>{
  const {queue,closed,id,result,controller}=fixture();
  controller.abort();
  expect(await result).toBe("cancelled");
  expect(queue.respond(id,"turn","allow_once")).toBe("closed");
  expect(closed).toHaveBeenCalledTimes(1);
  const denied=fixture();
  expect(denied.queue.respond(denied.id,"turn","deny")).toBe("deny");
  expect(denied.queue.respond(denied.id,"turn","allow_once")).toBe("closed");
  expect(await denied.result).toBe("deny");
});
