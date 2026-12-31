import {expect, it, vi} from "vitest";
import {TurnFollowups} from "./turnFollowups";

it("uses only delivered user instructions for Shell authorization and ignores replayed events", async () => {
  const followups = new TurnFollowups("检查改动");
  expect(followups.shellRequest()).toBe("检查改动");
  expect(followups.markDelivered("unrelated")).toBe(false);
  await followups.submit("commit", "直接提交到 main", async () => {});
  expect(followups.shellRequest()).toBe("");
  expect(followups.markDelivered("commit")).toBe(true);
  expect(followups.shellRequest()).toBe("直接提交到 main");
  await followups.submit("stop", "不要提交", async () => {});
  expect(followups.shellRequest()).toBe("");
  expect(followups.markDelivered("stop")).toBe(true);
  expect(followups.markDelivered("commit")).toBe(false);
  expect(followups.shellRequest()).toBe("不要提交");
  expect(new TurnFollowups().shellRequest()).toBe("");
});

it("never grants a delayed older request or truncates a later restriction", async () => {
  const followups = new TurnFollowups("提交代码");
  await followups.submit("old", "git commit", async () => {});
  await followups.submit("new", "继续", async () => {});
  followups.markDelivered("new");
  followups.markDelivered("old");
  expect(followups.shellRequest()).toBe("继续");
  await followups.submit("long", "提交代码" + " ".repeat(48000) + "不要提交", async () => {});
  followups.markDelivered("long");
  expect(followups.shellRequest()).toBe("");
});

it("shares the original acknowledgement across concurrent and repeated sends", async () => {
  const followups = new TurnFollowups();
  let acknowledge!: () => void;
  const send = vi.fn(() => new Promise<void>(resolve => { acknowledge = resolve; }));
  const first = followups.submit("message-1", "prompt", send);
  const retry = followups.submit("message-1", "prompt", send);
  expect(retry).toBe(first);
  expect(followups.has("message-1")).toBe(true);
  await Promise.resolve();
  acknowledge();
  await expect(retry).resolves.toBeUndefined();
  await expect(followups.submit("message-1", "prompt", send)).resolves.toBeUndefined();
  expect(send).toHaveBeenCalledTimes(1);
});

it("retains uncertain delivery without resending or inventing acknowledgement", async () => {
  const followups = new TurnFollowups();
  const send = vi.fn(async () => { throw new Error("ack lost"); });
  await expect(followups.submit("message-1", "original", send)).rejects.toThrow("ack lost");
  await expect(followups.submit("message-1", "original", send)).rejects.toThrow("ack lost");
  await expect(followups.submit("message-1", "changed", send)).rejects.toThrow();
  expect(send).toHaveBeenCalledTimes(1);
});
