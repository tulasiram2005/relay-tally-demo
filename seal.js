import { merge } from "./core.js";
const hex = (bytes) =>
  Array.from(bytes, (x) => x.toString(16).padStart(2, "0")).join("");
const valid = (h) => typeof h === "string" && /^[a-f0-9]{64}$/.test(h);
const check = (ok) => {
  if (!ok)
    throw Error("This code does not match the expected handoff or step.");
};
const report = (ref, site, actor, count, role) =>
  merge([
    {
      id: crypto.randomUUID(),
      ref,
      site,
      actor,
      count,
      role,
      time: new Date().toISOString(),
    },
  ])[0];
async function digest(sent, salt) {
  check(valid(salt));
  const bytes = new TextEncoder().encode(
    JSON.stringify(["relay-v1", merge([sent])[0], salt]),
  );
  return hex(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)));
}
export async function start(ref, site, actor, count) {
  const sent = report(ref, site, actor, count, "sent"),
    salt = hex(crypto.getRandomValues(new Uint8Array(32)));
  return {
    sent,
    salt,
    offer: { step: "offer", ref, site, hash: await digest(sent, salt) },
  };
}
export function offerOf(o) {
  check(o?.step === "offer" && valid(o.hash));
  report(o.ref, o.site, "validation", 0, "sent");
  return { step: "offer", ref: o.ref, site: o.site, hash: o.hash };
}
export function respond(o, actor, count) {
  const offer = offerOf(o);
  return {
    offer,
    reply: {
      step: "reply",
      hash: offer.hash,
      received: report(offer.ref, offer.site, actor, count, "received"),
    },
  };
}
export async function reveal(state, reply) {
  check(
    !state.final && reply?.step === "reply" && reply.hash === state.offer.hash,
  );
  const received = merge([reply.received])[0];
  check(
    received.role === "received" &&
      received.ref === state.sent.ref &&
      received.site === state.sent.site &&
      received.id !== state.sent.id &&
      (await digest(state.sent, state.salt)) === reply.hash,
  );
  return {
    ...state,
    final: {
      step: "final",
      hash: reply.hash,
      sent: state.sent,
      salt: state.salt,
      received,
    },
  };
}
export async function verify(state, final) {
  check(
    final?.step === "final" &&
      final.hash === state.offer.hash &&
      final.sent?.role === "sent" &&
      final.sent.ref === state.offer.ref &&
      final.sent.site === state.offer.site &&
      (await digest(final.sent, final.salt)) === state.offer.hash,
  );
  check(
    JSON.stringify(merge([final.received])[0]) ===
      JSON.stringify(state.reply.received) &&
      final.sent.id !== state.reply.received.id,
  );
  return merge([final.sent, state.reply.received]);
}
export function encode(packet) {
  return (
    "RT1." +
    btoa(
      Array.from(new TextEncoder().encode(JSON.stringify(packet)), (n) =>
        String.fromCharCode(n),
      ).join(""),
    )
  );
}
export function decode(text) {
  check(text.startsWith("RT1.") && text.length < 5000);
  return JSON.parse(
    new TextDecoder("utf-8", { fatal: true }).decode(
      Uint8Array.from(atob(text.slice(4)), (x) => x.charCodeAt(0)),
    ),
  );
}
