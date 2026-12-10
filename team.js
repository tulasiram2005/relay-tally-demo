import {
  createDevice,
  fingerprint,
  requestFor,
  verified,
  attest,
} from "./identity.js";
import { cases, merge } from "./core.js";
const $ = (s) => document.querySelector(s);
let device,
  room = "",
  state,
  db;
const msg = (s) => ($("#msg").textContent = s);
function tx(mode, fn) {
  return new Promise((resolve, reject) => {
    const t = db.transaction("data", mode);
    const req = fn(t.objectStore("data"));
    t.oncomplete = () => resolve(req.result);
    t.onabort = () => reject(t.error);
    t.onerror = () => reject(t.error);
  });
}
const get = (k) => tx("readonly", (store) => store.get(k));
const put = (k, v) => tx("readwrite", (store) => store.put(v, k));
async function boot() {
  db = await new Promise((res, rej) => {
    const req = indexedDB.open("relay-signed-v1", 1);
    req.onupgradeneeded = () => req.result.createObjectStore("data");
    req.onsuccess = () => res(req.result);
    req.onerror = () => rej(req.error);
  });
  await navigator.locks.request("relay-device", async () => {
    device = await get("device");
    if (!device) {
      device = await createDevice();
      await put("device", device);
    }
  });
  $("#pub").value = device.key;
  room = (await get("room")) || "";
  state = await get("cache-" + room);
  await render();
  if (room) await sync();
  else msg("Use two browser profiles or devices to try enrollment.");
}
async function call(id, action) {
  const response = await fetch("/api/cloud", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(await requestFor(device, id, action)),
    signal: AbortSignal.timeout(15000),
    cache: "no-store",
  });
  if (!response.headers.get("content-type")?.includes("application/json"))
    throw Error("This host has no sync API.");
  const next = await response.json();
  if (!response.ok)
    throw Error(typeof next === "string" ? next : "Sync failed.");
  for (const entry of next.entries) await verified(id, entry);
  return next;
}
function me() {
  return state?.members.find((m) => m.key === device.key);
}
async function accept(id, next) {
  room = id;
  state = next;
  await put("cache-" + room, state);
  await put("room", room);
  await render();
}
async function pending() {
  return (await get("queue-" + room)) || [];
}
async function sync() {
  if (!room) return;
  await navigator.locks.request("relay-team-" + room, async () => {
    let queue = await pending();
    let next = await call(room, { type: "read" });
    while (queue.length) {
      const batch = queue.slice(0, 1);
      next = await call(room, { type: "publish", entries: batch });
      queue = queue.slice(batch.length);
      await put("queue-" + room, queue);
    }
    await accept(room, next);
  });
  msg("Synced at " + new Date().toLocaleTimeString());
}
function node(tag, content) {
  const el = document.createElement(tag);
  el.textContent = content;
  return el;
}
async function render() {
  const active = !!(room && state && me()?.active);
  $("#setup").hidden = active;
  $("#desk").hidden = $("#sync").hidden = !active;
  if (!active) return;
  $("#room").value = room;
  $("#identity").textContent = "Signing as " + me().name + " · " + me().role;
  const owner = me().role === "owner";
  $("#approve").hidden = !owner;
  $("#count option[value=recount]").disabled = !owner;
  const queue = await pending(),
    rows = merge(
      state.entries.map((e) => e.report),
      queue.map((e) => e.report),
    );
  $("#summary").textContent =
    state.entries.length + " in cloud · " + queue.length + " queued on device";
  const items = $("#items");
  items.replaceChildren();
  if (!rows.length)
    items.append(node("p", "Signed observations will appear here."));
  for (const c of cases(rows)) {
    const box = node("section", "");
    box.className = "case";
    box.append(node("h3", c.ref + " · " + c.status));
    for (const r of c.items)
      box.append(
        node(
          "p",
          r.actor +
            " · " +
            r.role +
            " " +
            r.count +
            " · " +
            r.site +
            (r.note ? " · " + r.note : ""),
        ),
      );
    items.append(box);
  }
  for (const entry of queue) {
    const row = node(
      "p",
      "Queued · " +
        entry.report.ref +
        " · " +
        entry.report.role +
        " " +
        entry.report.count +
        " ",
    );
    const button = node("button", "Withdraw queued copy");
    button.onclick = () =>
      run(async () => {
        if (
          !confirm(
            "Withdraw this local copy from the upload queue? Previously synced evidence stays in the ledger.",
          )
        )
          return;
        await navigator.locks.request("relay-team-" + room, async () => {
          await put(
            "queue-" + room,
            (await pending()).filter((e) => e.report.id !== entry.report.id),
          );
        });
        await render();
        msg("Local queue updated.");
      });
    row.append(button);
    items.append(row);
  }
  const members = $("#members");
  members.replaceChildren();
  for (const m of state.members) {
    const line = node(
      "p",
      m.name + " · " + (m.active ? m.role : "revoked") + " ",
    );
    if (owner && m.active && m.role !== "owner") {
      const button = node("button", "Revoke");
      button.onclick = () =>
        run(async () => {
          if (confirm("Revoke access for " + m.name + "?"))
            await accept(
              room,
              await call(room, {
                type: "revoke",
                key: m.key,
                version: state.version,
              }),
            );
        });
      line.append(button);
    }
    members.append(line);
  }
}
let busy = false;
async function run(fn) {
  if (busy) return;
  busy = true;
  try {
    await fn();
  } catch (e) {
    msg(e.message || "Unable to complete the operation.");
  } finally {
    busy = false;
  }
}
function form(id, fn) {
  $(id).onsubmit = (e) => {
    e.preventDefault();
    const values = Object.fromEntries(new FormData(e.target));
    run(() => fn(values));
  };
}
form("#create", async (v) => {
  const id = await fingerprint(device.key);
  await accept(id, await call(id, { type: "create", name: v.name.trim() }));
  msg("Workspace ready. Approve the second device under Workspace & devices.");
});
form("#join", async (v) => {
  const id = v.room.trim();
  await accept(id, await call(id, { type: "read" }));
  msg("Enrollment verified.");
});
form("#approve", async (v) => {
  await accept(
    room,
    await call(room, {
      type: "approve",
      name: v.name.trim(),
      key: v.key.trim(),
      version: state.version,
    }),
  );
  $("#approve").reset();
  msg("Device approved.");
});
$("#count select").onchange = (e) => {
  $("#reason").hidden = e.target.value !== "recount";
  $("#reason textarea").required = !$("#reason").hidden;
};
form("#count", async (v) => {
  const row = {
    id: crypto.randomUUID(),
    time: new Date().toISOString(),
    ref: v.ref.toUpperCase().trim(),
    site: v.site.trim(),
    actor: me().name,
    role: v.role,
    count: Number(v.count),
  };
  await navigator.locks.request("relay-team-" + room, async () => {
    const queue = await pending(),
      known = merge(
        state.entries.map((e) => e.report),
        queue.map((e) => e.report),
      );
    if (v.role === "recount") {
      row.note = v.note.trim();
      row.covers = known.filter((r) => r.ref === row.ref).map((r) => r.id);
    }
    const entry = await attest(device, room, row);
    await put("queue-" + room, [...queue, entry]);
  });
  $("#count").reset();
  $("#reason").hidden = true;
  $("#reason textarea").required = false;
  await render();
  msg("Signed and saved on device. Sync when connected.");
  if (navigator.onLine) await sync();
});
$("#sync").onclick = () => run(sync);
$("#leave").onclick = () =>
  run(async () => {
    if (
      !confirm(
        "Disconnect this workspace? This device retains its key and cached reports.",
      )
    )
      return;
    await put("room", "");
    room = "";
    state = null;
    await render();
    msg("Disconnected.");
  });
$("#backup").onclick = () =>
  run(async () => {
    const url = URL.createObjectURL(
      new Blob([JSON.stringify({ room, ...state, pending: await pending() })], {
        type: "application/json",
      }),
    );
    const a = document.createElement("a");
    a.href = url;
    a.download = "signed-workspace.json";
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 30000);
  });
window.addEventListener("online", () => run(sync));
run(boot);
if ("serviceWorker" in navigator)
  navigator.serviceWorker.register("./sw.js").catch(() => {});
