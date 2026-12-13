import {
  seal,
  checkCommit,
  checkOpening,
  encryptQueue,
  decryptQueue,
  backoff,
} from "./protocol.js";
let failures = 0,
  lastSync,
  poll,
  checks = 0;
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
  let response;
  const payload = await requestFor(device, id, action);
  try {
    response = await fetch("/api/cloud", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(15000),
      cache: "no-store",
    });
  } catch {
    response = null;
  }
  if (!response || response.status === 429 || response.status >= 500) {
    const delay = backoff(failures++, response?.status === 429);
    clearTimeout(retry);
    if (room === id)
      retry = setTimeout(() => {
        if (room === id && navigator.onLine) run(sync);
      }, delay);
    throw Error(
      (response?.status === 429
        ? "Sync limit reached."
        : navigator.onLine
          ? "Service unavailable."
          : "Offline. Important counts remain on this device.") +
        (room === id
          ? " Retry in " +
            Math.ceil(delay / 1000) +
            "s while online or tap Sync now."
          : " Try again when connected."),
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
  if (next.history) {
    for (const record of next.history)
      await validate(
        id,
        record.entries,
        record.decision ? [record.decision] : [],
      );
    return next;
  }
  for (const c of next.commits || []) await checkCommit(id, c);
  await validate(
    id,
    [...next.entries, ...(next.proposals || [])],
    next.decisions || [],
  );
  return next;
}
async function validate(id, entries, decisions) {
  for (const entry of [...entries, ...decisions]) {
    if (entry.commit)
      await checkOpening(id, entry, await checkCommit(id, entry.commit));
    if (entry.decision) {
      const d = entry.decision;
      if (
        !(await verify(
          d.key,
          "decision",
          [id, entry.signature, d.reason],
          d.signature,
        ))
      )
        throw Error("Invalid supervisor signature.");
    }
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
async function sync(automatic = false) {
  if (!automatic) checks = 0;
  if (!room) return;
  await navigator.locks.request("relay-team-" + room, async () => {
    let queue = await pending();
    for (const e of queue)
      if (!e.commit && e.report.role !== "recount")
        Object.assign(e, await seal(device, room, e));
    if (queue.length) await put("queue-" + room, queue);
    const staged = queue.filter((e) => e.commit && !e.staged);
    for (let i = 0; i < staged.length; i += 10) {
      const chunk = staged.slice(i, i + 10);
      await call(room, {
        type: "commit",
        entries: chunk.map((e) => e.commit),
        ack: true,
      });
      for (const e of chunk) e.staged = true;
      await put("queue-" + room, queue);
    }
    let next = await snapshot(room);
    const ready = queue.filter((e) => {
      if (e.report.role === "recount") return true;
      const commits = next.commits || [];
      const own = commits.some(
        (c) => c.signature === e.commit.signature && c.key === e.key,
      );
      const other = commits.some(
        (c) =>
          c.key !== e.key &&
          next.members.some((m) => m.key === c.key) &&
          c.data.ref === e.report.ref &&
          c.data.role !== e.report.role &&
          c.data.site.toLowerCase() === e.report.site.toLowerCase(),
      );
      const legacy = next.entries.some(
        (x) =>
          !x.commit &&
          x.key !== e.key &&
          x.report.ref === e.report.ref &&
          x.report.role !== e.report.role &&
          x.report.role !== "recount" &&
          x.report.site.toLowerCase() === e.report.site.toLowerCase(),
      );
      return own && (other || legacy);
    });
    const observed = new Set(
      [...next.entries, ...(next.proposals || [])].map((e) => e.signature),
    );
    queue = queue.filter((e) => !observed.has(e.signature));
    await put("queue-" + room, queue);
    for (let i = 0; i < ready.length; i += 10) {
      const chunk = ready.slice(i, i + 10);
      await call(room, {
        type: "publish",
        entries: chunk.map((e) => ({ ...e, relay: e.key !== device.key })),
        ack: true,
      });
      queue = queue.filter((e) => !chunk.includes(e));
      await put("queue-" + room, queue);
    }
    if (ready.length) next = await snapshot(room);
    lastSync = new Date().toLocaleTimeString();
    await accept(room, next);
    clearTimeout(poll);
    if (
      queue.some((e) => e.staged) ||
      next.commits?.some((c) =>
        next.entries.some((e) => e.report.ref === c.data.ref),
      )
    )
      if (checks++ < 3)
        poll = setTimeout(
          () => {
            if (navigator.onLine && !document.hidden) run(() => sync(true));
          },
          30000 + Math.random() * 5000,
        );
  });
  failures = 0;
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
  $("#succession").replaceChildren();
  const deputy = state.members.find((m) => m.key === state.deputy);
  if (deputy) {
    const d = $("#succession");
    d.append(
      node(
        "p",
        "Backup administrator · " +
          deputy.name +
          (state.takeOverAt
            ? " · Ownership can transfer after " +
              new Date(state.takeOverAt).toLocaleString()
            : ""),
      ),
    );
    if (owner || state.deputy === device.key) {
      const b = node(
        "button",
        owner
          ? "Cancel authority"
          : state.takeOverAt
            ? "Complete takeover"
            : "Request ownership",
      );
      b.onclick = () =>
        run(async () => {
          if (
            window.confirm(
              owner
                ? "Remove backup authority and cancel any pending request?"
                : "Start or complete recovery? After 24 hours, completing it disables the old owner.",
            )
          )
            await update({ type: owner ? "veto" : "succeed" });
        });
      d.append(b);
    }
  }
  $("#adminNotice").textContent = state.takeOverAt
    ? "Ownership transfer requested. Check Workspace & devices before " +
      new Date(state.takeOverAt).toLocaleString()
    : "";
  $("#history").textContent =
    "Load archive (" +
    (state.archived || 0) +
    (state.archived === 1 ? " transfer)" : " transfers)");
  $("#history").hidden = !state.archived;
  $("#past").replaceChildren();
  cursor = "";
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
    const commits = (state.commits || []).filter((c) => c.data.ref === r.ref);
    if (commits.length > 1 || commits.some((c) => c.key === device.key)) {
      $("#sealed").append(
        node(
          "p",
          r.ref + " · Count sealed · Both devices must sync to reveal.",
        ),
      );
      continue;
    }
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
    if (owner && p.deadline) {
      box.append(
        node(
          "p",
          "Supervisor option after " + new Date(p.deadline).toLocaleString(),
        ),
      );
      if (Date.now() >= p.deadline) {
        const button = node("button", "Record supervisor decision");
        button.onclick = () =>
          run(async () => {
            const reason = window
              .prompt(
                "Reason for accepting this count without all signatures (48 characters max)",
              )
              ?.trim();
            if (reason)
              await update({
                type: "decide",
                id: r.id,
                reason,
                signature: await sign(device, "decision", [
                  room,
                  p.signature,
                  reason,
                ]),
              });
          });
        box.append(button);
      }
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
  $("#health").textContent =
    (lastSync
      ? "Last successful sync " + lastSync
      : "Sync to check the latest records") +
    (queue.length
      ? " · Keep this browser and back up " + queue.length + " pending reports."
      : "") +
    (state.used >= 400
      ? " · Active ledger nearing capacity. Archive completed transfers."
      : "");
  const items = $("#items");
  items.replaceChildren();
  if (!rows.length && !state.sealed?.length)
    items.append(node("p", "Signed observations will appear here."));
  const list = cases(rows);
  $("#more").hidden = list.length <= limit;
  for (const c of list.slice(0, limit)) {
    const box = node("section", "");
    box.className = "case";
    const d = state.decisions?.find((x) => x.report.ref === c.ref);
    box.append(
      node("h3", c.ref + " · " + (d ? "Supervisor decision" : c.status)),
    );
    if (d)
      box.append(
        node(
          "p",
          d.report.count +
            " cartons · " +
            d.decision.reason +
            " · Missing participant agreement",
        ),
      );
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
    if (entry.staged) {
      row.append(
        node("span", " · Sealed. Sync the other device, then sync here."),
      );
      items.append(row);
      continue;
    }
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
      if (state.deputy !== m.key) {
        const delegate = node("button", "Designate backup");
        delegate.onclick = () =>
          run(async () => {
            if (
              window.confirm(
                "Allow " +
                  m.name +
                  " to take ownership after a 24-hour hold? Only choose a trusted administrator.",
              )
            )
              await update({ type: "delegate", key: m.key });
          });
        line.append(delegate);
      }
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
    if (
      (state.used ?? state.entries.length) +
        queue.filter((e) => !e.staged).length >=
      500
    )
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
    let entry = await attest(device, room, row);
    if (row.role !== "recount") entry = await seal(device, room, entry);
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
  const history = [];
  let after = "";
  while (history.length < (state.archived || 0)) {
    const page = await call(room, {
      type: "history",
      after,
      version: state.version,
    });
    if (!page.history.length)
      throw Error("Incomplete archive. Sync again before exporting.");
    history.push(...page.history);
    after = history.at(-1).entries[0].report.ref;
  }
  const url = URL.createObjectURL(
    new Blob(
      [
        JSON.stringify({
          room,
          ...state,
          history,
          pendingCount: (await pending()).length,
        }),
      ],
      {
        type: "application/json",
      },
    ),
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

let cursor = "";
$("#history").onclick = () =>
  run(async () => {
    const { history } = await call(room, { type: "history", after: cursor });
    for (const record of history) {
      const c = cases(record.entries.map((e) => e.report))[0];
      cursor = c.ref;
      $("#past").append(
        node(
          "p",
          c.ref +
            " · " +
            (record.decision
              ? "Supervisor decision " +
                record.decision.report.count +
                " · " +
                record.decision.decision.reason
              : c.status) +
            " · " +
            c.items
              .map((r) => r.actor + " " + r.role + " " + r.count)
              .join(" / "),
        ),
      );
    }
    $("#history").hidden = history.length < 10;
  });
$("#archive").onclick = () =>
  run(async () => {
    if (
      window.confirm("Move up to 50 finished transfers to read-only history?")
    )
      await update({ type: "archive" });
  });
form("#vault", async ({ password, file }) => {
  const entries = await pending();
  if (!file?.size) {
    if (!entries.length) throw Error("No pending reports to back up.");
    const encrypted = await encryptQueue(room, entries, password);
    const a = node("a", "");
    a.href = URL.createObjectURL(
      new Blob([JSON.stringify(encrypted)], { type: "application/json" }),
    );
    a.download = "relay-queue.json";
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 30000);
    msg("Store the backup separately from the passphrase and device.");
  } else {
    if (file.size > 5000000) throw Error("Backup too large.");
    const restored = await decryptQueue(
      room,
      JSON.parse(await file.text()),
      password,
    );
    if (
      restored.some(
        (e) =>
          e.key !== device.key &&
          (me().role !== "owner" ||
            e.report.role === "recount" ||
            !state.members.some((m) => m.active && m.key === e.key)),
      )
    )
      throw Error(
        "Restore as original signer or owner for active members only.",
      );
    await navigator.locks.request("relay-team-" + room, async () => {
      const current = await pending();
      const ids = new Set(
        [...state.entries, ...current].map((e) => e.report.id),
      );
      const fresh = restored
        .filter((e) => !ids.has(e.report.id))
        .map((e) => ({ ...e, staged: false }));
      await put("queue-" + room, [...current, ...fresh]);
    });
    await render();
    msg("Backup verified. Review the pending reports, then sync.");
  }
  $("#vault").reset();
});
window.addEventListener("online", () => run(sync));
run(boot);
if ("serviceWorker" in navigator)
  navigator.serviceWorker.register("./sw.js").catch(() => {});
