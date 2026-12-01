type Transport={request(route:string):Promise<unknown>};
function record(value:unknown):Record<string,unknown>{
 if(!value||typeof value!=="object"||Array.isArray(value))throw new Error("Invalid recovery response");
 return value as Record<string,unknown>;
}
export async function inspectOriginalSession(source:Transport,id:string){
 if(!/^[A-Za-z0-9_-]{1,128}$/.test(id))throw new Error("Invalid session ID");
 const snapshot=record(record(await source.request("/api/session/"+id)).data);
 if(snapshot.id!==id)throw new Error("Session identity mismatch");
 const active=record(await source.request("/api/session/active"));
 const outcome=typeof snapshot.outcome==="string"?snapshot.outcome:"unknown";
 return {sessionId:id,outcome,active:Object.prototype.hasOwnProperty.call(active,id),verified:false as const,canResume:false as const,requiresConfirmation:true as const};
}

export function recoverCompletedExchange(context:unknown, messageId:string, appended: ReadonlySet<string> = new Set(),
  normalizeAnswer: (text:string)=>string = text=>text) {
  const messages = record(context).data;
  if (!Array.isArray(messages) || messages.length > 10000) return;
  const start = messages.findIndex(message=>message?.type === "user" && message.id === messageId);
  if (start < 0) return;
  let text = "";
  for (const message of messages.slice(start + 1)) {
    if (message?.type === "user" && !appended.has(message.id)) return;
    if (message?.type === "idle") {
      const outcome = message.outcome;
      if (outcome === "succeeded" || outcome === "failed" || outcome === "interrupted") return {outcome,text};
      return;
    }
    if (message?.type !== "assistant" || message.finish === "error" || !Array.isArray(message.content)) continue;
    let answer = "";
    for (const part of message.content) {
      if (part?.type === "text" && typeof part.text === "string") answer += part.text;
      if (answer.length > 200000) return;
    }
    text += normalizeAnswer(answer);
    if (text.length > 200000) return;
  }
}

export type RecoveredTerminalOutcome = {outcome: "succeeded" | "failed" | "interrupted"; text: string};

/**
 * Durable session context wins over missing or ambiguous terminal events.
 * This prevents false failures when model relay calls succeeded but the event
 * stream disconnected or reported an incomplete terminal signal.
 */
export function reconcileRecoveredOutcome(
  recovered: RecoveredTerminalOutcome | undefined,
  current: {terminal: boolean; finished: boolean; outcome: string},
): {terminal: boolean; finished: boolean; outcome: string; recoveredSucceeded: boolean} {
  if (!recovered) return {...current, recoveredSucceeded: false};
  if (recovered.outcome === "succeeded") {
    return {terminal: true, finished: true, outcome: "succeeded", recoveredSucceeded: true};
  }
  if (recovered.outcome === "failed" || recovered.outcome === "interrupted") {
    if (current.outcome === "succeeded") return {...current, recoveredSucceeded: false};
    return {terminal: true, finished: true, outcome: recovered.outcome, recoveredSucceeded: false};
  }
  return {...current, recoveredSucceeded: false};
}
