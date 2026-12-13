import { sign, verify, digest, hex, verified } from "./identity.js";

const random = () => hex(crypto.getRandomValues(new Uint8Array(32)));
export async function seal(device, room, entry) {
  const nonce = random();
  const { ref, role, id, site } = entry.report;
  const hash = await digest(JSON.stringify([room, entry.signature, nonce]));
  const data = { ref, role, id, site, hash };
  return {
    ...entry,
    nonce,
    commit: {
      data,
      key: device.key,
      signature: await sign(device, "commit", [room, data]),
    },
  };
}
export async function checkCommit(room, c) {
  const { ref, role, id, site, hash } = c.data;
  const data = { ref, role, id, site, hash };
  if (
    typeof ref !== "string" ||
    !/^[A-Z0-9-]{2,32}$/.test(ref) ||
    !["sent", "received"].includes(role) ||
    typeof id !== "string" ||
    !/^[a-f0-9-]{36}$/.test(id) ||
    typeof site !== "string" ||
    !site.trim() ||
    site !== site.trim() ||
    site.length > 48 ||
    typeof hash !== "string" ||
    !/^[a-f0-9]{64}$/.test(hash) ||
    !(await verify(c.key, "commit", [room, data], c.signature))
  )
    throw Error("Invalid count commitment.");
  return { key: c.key, data, signature: c.signature };
}
export async function checkOpening(room, e, c) {
  const r = e.report;
  if (
    !c ||
    e.key !== c.key ||
    r.id !== c.data.id ||
    r.ref !== c.data.ref ||
    r.site !== c.data.site ||
    r.role !== c.data.role ||
    typeof e.nonce !== "string" ||
    !/^[a-f0-9]{64}$/.test(e.nonce) ||
    c.data.hash !== (await digest(JSON.stringify([room, e.signature, e.nonce])))
  )
    throw Error("Count does not match the signed commitment.");
}
const utf = new TextEncoder();
async function derive(password, salt) {
  if (password.length < 14)
    throw Error("Use at least 14 characters for your backup passphrase.");
  const base = await crypto.subtle.importKey(
    "raw",
    utf.encode(password),
    "PBKDF2",
    false,
    ["deriveKey"],
  );
  return crypto.subtle.deriveKey(
    {
      name: "PBKDF2",
      salt: utf.encode(salt),
      iterations: 600000,
      hash: "SHA-256",
    },
    base,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
}
export async function encryptQueue(room, entries, password) {
  const salt = random(),
    iv = crypto.getRandomValues(new Uint8Array(12));
  const data = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv, additionalData: utf.encode(room) },
    await derive(password, salt),
    utf.encode(JSON.stringify(entries)),
  );
  return { format: "relay-queue-1", salt, iv: [...iv], data: hex(data) };
}
export async function decryptQueue(room, file, password) {
  if (
    file.format !== "relay-queue-1" ||
    !Array.isArray(file.iv) ||
    file.iv.length !== 12 ||
    !/^([a-f0-9]{2})+$/.test(file.data)
  )
    throw Error("Invalid queue backup.");
  const data = await crypto.subtle.decrypt(
    {
      name: "AES-GCM",
      iv: new Uint8Array(file.iv),
      additionalData: utf.encode(room),
    },
    await derive(password, file.salt),
    Uint8Array.from(file.data.match(/../g), (x) => parseInt(x, 16)),
  );
  const entries = JSON.parse(new TextDecoder().decode(data));
  if (!Array.isArray(entries) || entries.length > 500)
    throw Error("Invalid queue.");
  for (const e of entries) {
    await verified(room, e);
    if (e.report.role !== "recount")
      await checkOpening(room, e, await checkCommit(room, e.commit));
  }
  return entries;
}
export function backoff(attempt, limited = false) {
  const base = Math.min(
    300000,
    (limited ? 65000 : 3000) * 2 ** Math.min(8, attempt),
  );
  return Math.round(base * (1 + Math.random() * 0.25));
}
