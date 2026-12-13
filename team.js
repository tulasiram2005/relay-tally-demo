import { qr } from "./qr.js";
import {
  createDevice,
  recoveryKit,
  restoreAction,
  digest,
  sign,
  verify,
  fingerprint,
  requestFor,
  verified,
  attest,
} from "./identity.js";
import { cases, merge } from "./core.js";
let retry,
  limit = 25;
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
  const fragment = new URLSearchParams(window.location.hash.slice(1));
  if (fragment.has("invite")) {
    window.history.replaceState(null, "", window.location.pathname);
    if (room)
      return msg("Already connected. Use a separate browser profile to join.");
    const id = fragment.get("room"),
      token = fragment.get("invite");
    $("#claim").hidden = false;
    $("#create").hidden = true;
    form("#claim", async (v) => {
      await call(id, { type: "claim", token, name: v.name.trim() });
      $("#claim").hidden = true;
      $("#code").textContent =
        "Compare code " +
        (await fingerprint(device.key)).slice(0, 12) +
        " with the owner. After approval, tap Join approved workspace below.";
      $("#join").elements.room.value = id;
      msg("Request sent. Ask the owner to sync.");
    });
    msg("Join this team within 10 minutes.");
    return;
  }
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
  if (response.status === 429) {
    clearTimeout(retry);
    retry = setTimeout(() => {
      if (room === id && navigator.onLine) run(sync);
    }, 65000);
    throw Error(
      "Sync limit reached. Retrying in 65 seconds while this page is open.",
    );
  }
  if (!response.headers.get("content-type")?.includes("application/json"))
    throw Error("This host has no sync API.");
  const next = await response.json();
  if (!response.ok)
    throw Object.assign(
      Error(typeof next === "string" ? next : "Sync failed."),
      { status: response.status },
    );
  if (next.claimed || next.accepted) return next;
  for (const entry of [...next.entries, ...(next.proposals || [])]) {
    await verified(id, entry);
    for (const vote of entry.votes || []) {
      if (
        !(await verify(
          vote.key,
          "confirm",
          [id, entry.signature],
          vote.signature,
        ))
      )
        throw Error("Recount confirmation failed.");
    }
  }
  return next;
}
async function snapshot(id) {
  for (let attempt = 0; attempt < 3; attempt++) {
    const next = await call(id, { type: "read", page: 0 });
    try {
      for (let page = 1; next.more; page++) {
        const part = await call(id, {
          type: "read",
          page,
          version: next.version,
        });
        next.entries.push(...part.entries);
        next.more = part.more;
      }
      return next;
    } catch (error) {
      if (!error.message.includes("Ledger changed") || attempt === 2)
        throw error;
    }
  }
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
    let failure,
      batchSize = 10;
    while (queue.length) {
      const batch = queue.slice(0, batchSize);
      try {
        await call(room, { type: "publish", entries: batch, ack: true });
        queue = queue.slice(batch.length);
        await put("queue-" + room, queue);
      } catch (error) {
        if ([400, 403, 409, 413].includes(error.status) && batch.length > 1) {
          batchSize = 1;
          continue;
        }
        if (!error.status) throw error;
        failure = error;
        break;
      }
    }
    await accept(room, await snapshot(room));
    if (failure) throw failure;
  });
  clearTimeout(retry);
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
  $("#admin").hidden = !owner;
  $("#protection").textContent = state.recoveryReady
    ? "Recovery is enabled."
    : "Save a file before losing access to this browser.";
  $("#request").replaceChildren();
  const invitation = state.invitation;
  if (!invitation || invitation.claim || invitation.expires <= Date.now())
    $("#ticket").hidden = true;
  if (owner && invitation) {
    const claim = invitation.claim;
    const cancel = node("button", "Cancel invitation");
    cancel.onclick = () => run(() => update({ type: "cancel" }));
    if (claim && invitation.expires > Date.now()) {
      const code = (await fingerprint(claim.key)).slice(0, 12);
      const button = node("button", "Approve matching code");
      button.onclick = () =>
        run(async () => {
          if (
            window.confirm("Approve " + claim.name + " with code " + code + "?")
          )
            await update({ type: "approve", invited: true, ...claim });
        });
      $("#request").append(node("p", claim.name + " · " + code), button);
    } else
      $("#request").append(
        node(
          "p",
          "Expires " +
            new Date(invitation.expires).toLocaleTimeString() +
            ". Sync after the request.",
        ),
      );
    $("#request").append(cancel);
  }
  $("#sealed").replaceChildren();
  for (const r of state.sealed || []) {
    const row = node("p", r.ref + " · " + r.site + " · Count sealed ");
    const button = node(
      "button",
      "Record " + (r.role === "sent" ? "receipt" : "dispatch"),
    );
    button.onclick = () => {
      const f = $("#count").elements;
      f.ref.value = r.ref;
      f.site.value = r.site;
      f.role.value = r.role === "sent" ? "received" : "sent";
      f.role.onchange({ target: f.role });
      f.count.value = "";
      f.count.focus();
    };
    row.append(button);
    $("#sealed").append(row);
  }
  $("#proposals").replaceChildren();
  for (const p of state.proposals || []) {
    const r = p.report,
      box = node("section", "");
    box.className = "case";
    box.append(
      node("h3", r.ref + " · Recount pending"),
      node("p", r.site + " · " + r.count + " cartons · " + r.note),
    );
    const participant = state.entries.some(
      (e) =>
        e.key === device.key &&
        e.report.ref === r.ref &&
        e.report.role !== "recount",
    );
    if (
      participant &&
      p.key !== device.key &&
      !p.votes.some((v) => v.key === device.key)
    ) {
      const button = node("button", "Confirm " + r.count + " cartons");
      button.onclick = () =>
        run(async () =>
          update({
            type: "confirm",
            id: r.id,
            signature: await sign(device, "confirm", [room, p.signature]),
          }),
        );
      box.append(button);
    }
    if (participant || owner) {
      const button = node("button", "Dismiss proposal");
      button.onclick = () => run(() => update({ type: "dismiss", id: r.id }));
      box.append(button);
    }
    $("#proposals").append(box);
  }
  $("#approve").hidden = !owner;
  $("#count option[value=recount]").disabled = !owner;
  const queue = await pending(),
    rows = state.entries.map((e) => e.report);
  $("#summary").textContent =
    (state.used ?? state.entries.length) +
    " in cloud · " +
    queue.length +
    " queued on device · 500 maximum";
  const items = $("#items");
  items.replaceChildren();
  if (!rows.length && !state.sealed?.length)
    items.append(node("p", "Signed observations will appear here."));
  const list = cases(rows);
  $("#more").hidden = list.length <= limit;
  for (const c of list.slice(0, limit)) {
    const box = node("section", "");
    box.className = "case";
    box.append(node("h3", c.ref + " · " + c.status));
    if (c.closure)
      box.append(
        node(
          "p",
          state.entries.find((e) => e.report.id === c.closure.id)?.votes?.length
            ? "Participant confirmations recorded"
            : "Historical owner-only recount",
        ),
      );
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
  await accept(id, await snapshot(id));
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
    const queue = await pending();
    if ((state.used ?? state.entries.length) + queue.length >= 500)
      throw Error("Ledger full. Export and start a new ledger.");
    const known = merge(
      state.entries.map((e) => e.report),
      queue.filter((e) => e.report.role !== "recount").map((e) => e.report),
    );
    const related = known.filter((r) => r.ref === row.ref);
    if (
      v.role !== "recount" &&
      (related.some((r) => r.role === v.role || r.actor === row.actor) ||
        (state.sealed || []).some(
          (r) => r.ref === row.ref && r.role === row.role,
        ))
    )
      throw Error("Already reported. Check the ledger or request a recount.");
    if (v.role === "recount") {
      if (
        !["sent", "received"].every((role) =>
          state.entries.some(
            (e) => e.report.ref === row.ref && e.report.role === role,
          ),
        )
      )
        throw Error("Sync both counts before proposing a recount.");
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
async function update(action) {
  await accept(room, await call(room, { ...action, version: state.version }));
  msg("Workspace updated.");
}
$("#more").onclick = () =>
  run(async () => {
    limit += 25;
    await render();
  });
$("#invite").onclick = () =>
  run(async () => {
    const token = crypto.randomUUID();
    await update({ type: "invite", hash: await digest(token) });
    const code = qr(0, "M");
    code.addData(
      window.location.origin +
        window.location.pathname +
        "#room=" +
        room +
        "&invite=" +
        token,
    );
    code.make();
    $("#ticket").innerHTML = code.createSvgTag({
      cellSize: 4,
      margin: 16,
      scalable: true,
    });
    $("#ticket").hidden = false;
    const expires = state.invitation.expires;
    setTimeout(() => {
      if (state?.invitation?.expires === expires) $("#ticket").hidden = true;
    }, 600000);
  });
$("#kit").onclick = () =>
  run(async () => {
    if (
      state.recoveryReady &&
      !window.confirm("Replace your existing recovery file?")
    )
      return;
    const kit = await recoveryKit(room);
    await update({ type: "recovery", key: kit.key });
    const url = URL.createObjectURL(
      new Blob([JSON.stringify(kit)], { type: "application/json" }),
    );
    const a = node("a", "");
    a.href = url;
    a.download = "relay-owner-" + room.slice(0, 8) + ".json";
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 30000);
    msg("Check your recovery download. If missing, save a new file now.");
  });
form("#restore", async ({ file }) => {
  if (file.size > 4096) throw Error("Invalid recovery file.");
  const kit = JSON.parse(await file.text());
  if (
    !window.confirm("Retire the previous owner key and recover this workspace?")
  )
    return;
  await accept(
    kit.room,
    await call(kit.room, await restoreAction(kit, device)),
  );
  $("#restore").reset();
  msg("Owner restored. Save a new recovery file under Workspace & devices.");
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
    $("#create").hidden = false;
    $("#claim").hidden = true;
    $("#code").textContent = "";
    msg("Disconnected.");
  });
async function exportCopy() {
  const url = URL.createObjectURL(
    new Blob([JSON.stringify({ room, ...state, pending: await pending() })], {
      type: "application/json",
    }),
  );
  const a = document.createElement("a");
  a.href = url;
  a.download = "signed-workspace-" + room.slice(0, 8) + ".json";
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}
$("#backup").onclick = () => run(exportCopy);
$("#nextLedger").onclick = () =>
  run(async () => {
    await sync();
    if (
      state.sealed?.length ||
      state.proposals?.length ||
      cases(state.entries.map((e) => e.report)).some(
        (c) => c.status === "Waiting",
      )
    )
      throw Error("Finish pending submissions before switching ledgers.");
    if (
      !window.confirm(
        "Download a copy and open a new workspace? Keep your old workspace ID. Existing members stay in the original ledger.",
      )
    )
      return;
    await exportCopy();
    const series = crypto.randomUUID(),
      id = await digest(device.key + series);
    await accept(
      id,
      await call(id, { type: "create", name: me().name, series }),
    );
    msg("New ledger ready. Save a recovery file and invite your team.");
  });

window.addEventListener("online", () => run(sync));
run(boot);
if ("serviceWorker" in navigator)
  navigator.serviceWorker.register("./sw.js").catch(() => {});
