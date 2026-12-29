// Single receipt validator for the Electron supervisor and standalone S0 probe.
// PID comparison is to the actual launcher, never to the host interpreter.
const pid = v => Number.isSafeInteger(v) && v > 0 && v <= 0xffffffff;
const creation = v => typeof v === "string" && /^[1-9][0-9]{0,19}$/.test(v) && BigInt(v) <= 0xffffffffffffffffn;

/** @param {unknown} value @param {string} token @param {number} launcher @param {number} owner */
function confirmedHostExit(value, token, launcher, owner) {
  if (!value || typeof value !== "object") return false;
  const p = value;
  const chain = p.identity_chain;
  if (p.token !== token || p.owner_pid !== owner || p.launcher_pid !== launcher ||
      p.identity_verified !== true || !Array.isArray(chain) || chain.length < 2 || chain.length > 16 ||
      !chain.every(i => i && pid(i.pid) && creation(i.creation_time)) ||
      new Set(chain.map(i => i.pid)).size !== chain.length ||
      chain[0].pid !== owner || chain[1].pid !== launcher || chain.at(-1).pid !== p.host_pid ||
      chain.some((i,n) => n > 0 && BigInt(i.creation_time) < BigInt(chain[n-1].creation_time)) ||
      p.state !== "clean" || p.confirmed_exit !== true || p.active_processes !== 0) return false;
  if (p.job_state === "not_started") return p.child_pid === undefined && p.child_creation_time === undefined;
  if (!pid(p.child_pid) || chain.some(i=>i.pid===p.child_pid) || !creation(p.child_creation_time) ||
      BigInt(p.child_creation_time) < BigInt(chain.at(-1).creation_time)) return false;
  if (p.job_state === "suspended_terminated") return true;
  return p.job_state === "empty" && p.job_cleanup?.confirmed_exit === true && p.job_cleanup.active_processes === 0;
}

module.exports = {confirmedHostExit};
