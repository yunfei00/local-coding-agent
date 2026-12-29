import {expect, it, vi} from "vitest";
import {TurnFollowups} from "./turnFollowups";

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
