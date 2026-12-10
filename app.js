import { setupBlind } from "./blind.js";
import { cases, merge } from "./core.js";
const $ = (s) => document.querySelector(s),
  esc = (s) =>
    String(s).replace(
      /[&<>"']/g,
      (c) =>
        ({
          "&": "&amp;",
          "<": "&lt;",
          ">": "&gt;",
          '"': "&quot;",
          "'": "&#39;",
        })[c],
    );
const samples = [
  ["Chennai · Gate 4", 24, 22],
  ["Sriperumbudur · Bay 2", 36, null],
  ["Ennore · Shed 6", 18, 18],
  ["Ambattur · Dock 1", 40, 40],
  ["Oragadam · Gate 3", 12, 12],
].flatMap(([site, a, b], i) =>
  [a, b].flatMap((count, j) =>
    count === null
      ? []
      : [
          {
            id: "00000000-0000-4000-8000-0000000000" + i + j,
            ref: "RT-" + (1042 - i),
            site,
            count,
            actor: j ? "Kiran" : "Meera",
            role: j ? "received" : "sent",
            time: new Date(
              Date.UTC(2026, 10, 18, 5 - i, 12 + j * 8),
            ).toISOString(),
          },
        ],
  ),
);
const prefix = location.hostname.endsWith(".github.io")
  ? "relay-tally-demo:"
  : "";
let mode = localStorage[prefix + "workspace"] === "pilot" ? "pilot" : "demo",
  chosen = "",
  rows = [];
$("#mode").value = mode;
const read = () =>
  merge(
    JSON.parse(
      localStorage.getItem(prefix + "ledger-" + mode) ||
        JSON.stringify(mode === "demo" ? samples : []),
    ),
  );
function save(data) {
  return navigator.locks.request("relay-write", () => {
    const merged = merge(read(), data);
    localStorage.setItem(prefix + "ledger-" + mode, JSON.stringify(merged));
    rows = merged;
  });
}
const say = (t) => ($("#notice").textContent = t);
function reset() {
  chosen = "";
  $("#search").value = $("#filter").value = "";
  say("");
  render();
}
$("#mode").onchange = (e) => {
  mode = localStorage[prefix + "workspace"] = e.target.value;
  reset();
};
$("#search").oninput = $("#filter").onchange = render;
window.onstorage = () => {
  rows = read();
  render();
};
const badge = (s) => '<span class="badge ' + s + '">' + s + "</span>";
function render() {
  rows = read();
  $("#hint").textContent =
    mode === "demo"
      ? "Fictional records · Changes stay in this demo"
      : "Saved in this browser · Use fictional data only";
  $("#restore").hidden = mode !== "demo";
  const all = cases(rows),
    visible = all.filter(
      (c) =>
        (!$("#filter").value || c.status === $("#filter").value) &&
        [c.ref, ...c.items.map((r) => r.site)]
          .join(" ")
          .toLowerCase()
          .includes($("#search").value.trim().toLowerCase()),
    );
  $("#summary").textContent =
    all.length +
    (all.length === 1 ? " transfer · " : " transfers · ") +
    all.filter((x) => ["Review", "Mismatch"].includes(x.status)).length +
    " for review · " +
    all.filter((x) => x.status === "Waiting").length +
    " waiting";
  const c = visible.find((x) => x.ref === chosen) || visible[0];
  $("#list").innerHTML =
    visible
      .map(
        (x) =>
          '<button class="row" aria-pressed="' +
          (x === c) +
          '" data-ref="' +
          x.ref +
          '"><span><b>' +
          x.ref +
          "</b><em>" +
          esc(x.items[0].site) +
          "</em></span>" +
          badge(x.status) +
          "</button>",
      )
      .join("") || "<p>No handoffs here.</p>";
  const panel = $("#detail");
  if (!c) {
    panel.innerHTML =
      "<h2>" +
      (all.length ? "No matching handoffs" : "Start a handoff") +
      "</h2><p>" +
      (all.length
        ? "Change the search or filter."
        : "Agree on a unique reference with the other party, then record your carton count. You can also import reports under Exchange records.") +
      "</p>";
    return;
  }
  chosen = c.ref;
  const n = (side) => (c[side].length === 1 ? c[side][0].count : null);
  const a = n("sent"),
    b = n("received"),
    max = Math.max(a, b, 1);
  const bar = (label, v) =>
    '<div class="measure"><small>' +
    label +
    "</small><strong>" +
    (v ?? "—") +
    "</strong>" +
    (max <= 48
      ? '<div class="cartons" aria-hidden="true">' +
        Array.from(
          { length: max },
          (_, i) => '<i class="' + (i < (v || 0) ? "full" : "empty") + '"></i>',
        ).join("") +
        "</div>"
      : '<div class="track"><div style="width:' +
        (100 * (v || 0)) / max +
        '%"></div></div>') +
    "</div>";
  const action = {
    Mismatch: [
      Math.abs(c.delta) +
        " " +
        (Math.abs(c.delta) === 1 ? "carton" : "cartons") +
        (c.delta < 0 ? " fewer received" : " extra received"),
      "Recount together before release. Record the agreed total and keep both original reports.",
    ],
    Resolved: [
      "Recount recorded · " + c.closure?.count + " cartons",
      esc(c.closure?.note || ""),
    ],
    Waiting: [
      "Waiting for " + (a === null ? "sender" : "receiver"),
      "Ask the other party to count and exchange records. A missing report may still be offline.",
    ],
    Review: [
      "Check the original reports",
      "A side reported twice, aliases overlap or sites differ. Confirm the reference with both parties. Multiple counts on one side are left uncombined.",
    ],
    Matched: [
      "Reported counts agree",
      "Confirm condition and complete the usual paperwork. Matching counts alone cannot establish custody.",
    ],
  }[c.status];
  panel.innerHTML =
    '<div class="line"><small>Transfer receipt</small>' +
    badge(c.status) +
    "</div><h2>" +
    c.ref +
    '</h2><p class="site">' +
    esc(c.items[0].site) +
    '</p><div class="chart ' +
    c.status +
    '">' +
    bar("Cartons sent", a) +
    bar("Cartons received", b) +
    '</div><div class="action"><h3>' +
    action[0] +
    "</h3><p>" +
    action[1] +
    '</p></div><div class="line"><h3>Report history</h3><button id="another">Add report</button></div>' +
    c.items
      .map(
        (r) =>
          "<article><div><b>" +
          esc(r.actor) +
          " · " +
          r.role +
          " " +
          r.count +
          (r.note ? " · " + esc(r.note) : "") +
          "</b><em>" +
          esc(r.site) +
          "</em></div><time>" +
          new Date(r.time).toLocaleString(undefined, {
            dateStyle: "medium",
            timeStyle: "short",
          }) +
          "</time></article>",
      )
      .join("");
  if (
    c.sent.length &&
    c.received.length &&
    ["Mismatch", "Review"].includes(c.status)
  ) {
    const b = document.createElement("button");
    b.textContent = "Record recount";
    b.onclick = () => recount(c);
    panel.querySelector(".action").append(b);
  }
  if (c.status === "Resolved") $("#another").textContent = "Add evidence";
  if (mode === "pilot") {
    const download = document.createElement("button");
    download.textContent = "Export this transfer";
    download.style.marginTop = "20px";
    download.onclick = () => exportRows(c.items);
    panel.append(download);
  }
  $("#another").onclick = () => openEntry(c);
}
$("#list").onclick = (e) => {
  const button = e.target.closest("button");
  if (button) {
    chosen = button.dataset.ref;
    render();
    $("#detail").focus({ preventScroll: true });
    if (innerWidth < 800) $("#detail").scrollIntoView();
  }
};
function openEntry(c) {
  const f = $("#report");
  f.reset();
  $("#where").textContent =
    mode === "demo" ? "Sample workspace · Demo only" : "Pilot workspace";
  if (c) {
    f.elements.ref.value = c.ref;
    f.elements.site.value = c.items[0].site;
    f.elements.role.value = c.sent.length ? "received" : "sent";
  }
  $("#entry output").textContent = "";
  $("#entry").showModal();
}
$("#add").onclick = () => openEntry();
document
  .querySelectorAll(".close")
  .forEach((b) => (b.onclick = () => b.closest("dialog").close()));
$("#report").onsubmit = async (e) => {
  e.preventDefault();
  try {
    const v = Object.fromEntries(new FormData(e.target));
    v.ref = v.ref.toUpperCase();
    await save([
      {
        ...v,
        actor: v.actor.trim(),
        site: v.site.trim(),
        count: Number(v.count),
        id: crypto.randomUUID(),
        time: new Date().toISOString(),
      },
    ]);
    $("#entry").close();
    reset();
    chosen = v.ref;
    render();
    say("Saved " + v.ref + " on this device.");
  } catch (err) {
    $("#entry output").textContent = err.message;
  }
};
$("#exchange").onclick = () => {
  if (mode !== "pilot") {
    $("#mode").value = "pilot";
    $("#mode").dispatchEvent(new Event("change"));
  }
  $("#transfer output").textContent = "";
  $("#transfer").showModal();
};
const result = (t) => ($("#transfer output").textContent = t);
$("#export").onclick = () => exportRows(read());
function exportRows(records) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(
    new Blob([JSON.stringify(records)], { type: "application/json" }),
  );
  a.download = "relay-" + Date.now() + ".json";
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 30000);
}
$("#import").onclick = () => $("#file").click();
$("#file").onchange = async (e) => {
  try {
    const f = e.target.files[0];
    if (!f) return;
    if (f.size > 1000000) throw Error("File too large");
    await save(JSON.parse(await f.text()));
    reset();
    result("Merged. " + rows.length + " reports on device.");
  } catch (err) {
    result(err.message);
  } finally {
    e.target.value = "";
  }
};
$("#sync").onclick = async () => {
  const btn = $("#sync");
  btn.disabled = true;
  result("Exchanging reports…");
  const workspace = mode;
  try {
    const r = await fetch("/api/sync", {
      method: "POST",
      headers: {
        Authorization: "Bearer " + $("#key").value,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(read()),
      signal: AbortSignal.timeout(15000),
    });
    if (!r.ok) throw Error("Check connection, key and server setup.");
    const data = await r.json();
    if (mode !== workspace) throw Error("Workspace changed. Retry in Pilot.");
    await save(data);
    reset();
    result(
      "Exchange complete. " +
        rows.length +
        " local reports. Sync again for later changes.",
    );
  } catch (err) {
    result("Sync incomplete. Local records retained. " + err.message);
  } finally {
    btn.disabled = false;
  }
};
function network() {
  $("#network").textContent = navigator.onLine ? "Online" : "Offline";
}
window.ononline = window.onoffline = network;
network();
render();
if ("serviceWorker" in navigator)
  navigator.serviceWorker
    .register("./sw.js")
    .then(() => navigator.serviceWorker.ready)
    .then(() => ($("#cache").textContent = "Offline app cached."))
    .catch(() => ($("#cache").textContent = "Offline cache unavailable."));

if (location.hostname.endsWith(".github.io")) {
  $("#signed-link").href = "https://relay-tally.tb7808.workers.dev/team.html";
  $("#remote").hidden = true;
  $("#transfer h2").textContent = "Exchange pilot files";
  document
    .querySelector("footer")
    .prepend("Public demo · Use fictional data only. ");

  $("#exchange").textContent = "Exchange files";
}
function select(ref) {
  reset();
  chosen = ref;
  render();
  $("#detail").scrollIntoView({ block: "nearest" });
}
setupBlind(async (reports) => {
  mode = localStorage[prefix + "workspace"] = $("#mode").value = "pilot";
  await save(reports);
  select(reports[0].ref);
  say("Blind exchange saved in Pilot. Identities remain unverified.");
});
function recount(c) {
  const d = $("#resolve"),
    f = d.querySelector("form");
  f.reset();
  f.querySelector("output").textContent = "";
  d.showModal();
  f.onsubmit = async (e) => {
    e.preventDefault();
    try {
      const v = Object.fromEntries(new FormData(f));
      await save([
        {
          ...v,
          actor: v.actor.trim(),
          count: Number(v.count),
          role: "recount",
          ref: c.ref,
          site: c.items[0].site,
          id: crypto.randomUUID(),
          time: new Date().toISOString(),
          covers: c.items.map((x) => x.id),
        },
      ]);
      d.close();
      select(c.ref);
    } catch (err) {
      f.querySelector("output").textContent = err.message;
    }
  };
}

$("#restore").onclick = () => {
  if (
    confirm(
      "Restore the fictional examples? This clears only changes in Sample.",
    )
  ) {
    localStorage.removeItem(prefix + "ledger-demo");
    reset();
  }
};

if (location.hostname.endsWith(".workers.dev")) {
  $("#remote").hidden = true;
  $("#exchange").textContent = "Exchange files";
  $("#transfer h2").textContent = "Exchange pilot files";
}
