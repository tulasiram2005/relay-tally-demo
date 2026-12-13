import { merge } from "./core.js";
const utf = new TextEncoder();
const algorithm = { name: "ECDSA", namedCurve: "P-256" };
const signing = { name: "ECDSA", hash: "SHA-256" };
export const hex = (data) =>
  Array.from(new Uint8Array(data), (x) => x.toString(16).padStart(2, "0")).join(
    "",
  );
const bytes = (s) => Uint8Array.from(s.match(/../g), (x) => parseInt(x, 16));
export const validKey = (s) =>
  typeof s === "string" && /^04[a-f0-9]{128}$/.test(s);
export async function createDevice() {
  const pair = await crypto.subtle.generateKey(algorithm, false, [
    "sign",
    "verify",
  ]);
  return {
    key: hex(await crypto.subtle.exportKey("raw", pair.publicKey)),
    privateKey: pair.privateKey,
  };
}
export async function fingerprint(key) {
  if (!validKey(key)) throw Error("Invalid device key");
  return hex(await crypto.subtle.digest("SHA-256", bytes(key)));
}
export async function publicKey(key) {
  if (!validKey(key)) throw Error("Invalid device key");
  return crypto.subtle.importKey("raw", bytes(key), algorithm, false, [
    "verify",
  ]);
}
const payload = (type, data) =>
  utf.encode(JSON.stringify(["relay-tally", 1, type, data]));
export async function sign(device, type, data) {
  return hex(
    await crypto.subtle.sign(signing, device.privateKey, payload(type, data)),
  );
}
export async function verify(key, type, data, signature) {
  if (typeof signature !== "string" || !/^[a-f0-9]{128}$/.test(signature))
    return false;
  return crypto.subtle.verify(
    signing,
    await publicKey(key),
    bytes(signature),
    payload(type, data),
  );
}
export async function attest(device, room, row) {
  const report = merge([row])[0];
  return {
    report,
    key: device.key,
    signature: await sign(device, "report", [room, report]),
  };
}
export async function verified(room, entry) {
  const report = merge([entry.report])[0];
  if (!(await verify(entry.key, "report", [room, report], entry.signature)))
    throw Error("Report signature failed");
  return { report, key: entry.key, signature: entry.signature };
}
export async function requestFor(device, room, action) {
  const data = { room, action, time: Date.now(), nonce: crypto.randomUUID() };
  return {
    key: device.key,
    data,
    signature: await sign(device, "request", data),
  };
}

// This separate, offline credential can rotate ownership but cannot sign as the old device.
export async function recoveryKit(room) {
  const pair = await crypto.subtle.generateKey(algorithm, true, [
    "sign",
    "verify",
  ]);
  return {
    room,
    key: hex(await crypto.subtle.exportKey("raw", pair.publicKey)),
    secret: hex(await crypto.subtle.exportKey("pkcs8", pair.privateKey)),
  };
}
export async function restoreAction(kit, device) {
  const privateKey = await crypto.subtle.importKey(
    "pkcs8",
    bytes(kit.secret),
    algorithm,
    false,
    ["sign"],
  );
  const proof = await sign({ privateKey }, "restore", [kit.room, device.key]);
  return { type: "restore", proof };
}
export async function digest(text) {
  return hex(await crypto.subtle.digest("SHA-256", utf.encode(text)));
}
