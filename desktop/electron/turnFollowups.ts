export class TurnFollowups {
  private readonly entries = new Map<string, {prompt: string; acknowledgement: Promise<void>; delivered:boolean}>();
  private latestId?:string;

  constructor(private readonly initialRequest = "") {}

  // Only a user message delivered to this turn may authorize a Git operation.
  // While a correction is queued, do not keep using an earlier grant.
  shellRequest():string {
    if (!this.latestId) return this.initialRequest;
    const entry = this.entries.get(this.latestId);
    return entry?.delivered && entry.prompt.length <= 48000 ? entry.prompt : "";
  }

  nativeMessageIds(): Set<string> {
    return new Set([...this.entries.keys()].map(id => "msg_" + id));
  }

  has(id: string): boolean {
    return this.entries.has(id);
  }

  markDelivered(id:string):boolean {
    const entry = this.entries.get(id);
    if (!entry || entry.delivered) return false;
    entry.delivered = true;
    return true;
  }

  submit(id: string, prompt: string, send: () => Promise<void>): Promise<void> {
    const existing = this.entries.get(id);
    if (existing) {
      if (existing.prompt !== prompt) return Promise.reject(new Error("追加消息 ID 已绑定其他内容"));
      return existing.acknowledgement;
    }
    if (this.entries.size >= 20) return Promise.reject(new Error("追加消息达到上限"));
    // Keep the original result even if the acknowledgement was lost after the engine accepted.
    const acknowledgement = Promise.resolve().then(send);
    this.entries.set(id, {prompt, acknowledgement, delivered:false});
    this.latestId = id;
    return acknowledgement;
  }
}
