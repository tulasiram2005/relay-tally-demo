import {
  start,
  respond,
  offerOf,
  reveal,
  verify,
  encode,
  decode,
} from "./seal.js";
import { qr, scan } from "./qr.js";
const $ = (s) => document.querySelector(s);
const key = "relay-blind-v1";
const sessions = () => JSON.parse(localStorage.getItem(key) || "{}");
const input = (label, name, attrs = 'maxlength="48"') =>
  "<label>" +
  label +
  '<input required name="' +
  name +
  '" ' +
  attrs +
  "></label>";
const count =
  input("Your alias", "actor") +
  input(
    "Cartons counted",
    "count",
    'type="number" min="0" max="99999" inputmode="numeric"',
  );
async function photo(file) {
  const img = await createImageBitmap(file);
  const scale = Math.min(1, 1600 / Math.max(img.width, img.height));
  const canvas = document.createElement("canvas");
  canvas.width = img.width * scale;
  canvas.height = img.height * scale;
  const ctx = canvas.getContext("2d");
  ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
  img.close();
  const data = ctx.getImageData(0, 0, canvas.width, canvas.height);
  const code = scan(data.data, data.width, data.height);
  if (!code)
    throw Error(
      "No readable QR. Fill the frame, avoid glare or paste the code.",
    );
  return code.data;
}
export function setupBlind(onComplete) {
  const d = $("#blind"),
    body = $("#steps"),
    error = $("#blind output");
  const fail = (e) => (error.textContent = e.message || String(e));
  function page(title, help, html = "") {
    error.textContent = "";
    body.innerHTML = "<h2></h2><p></p>" + html;
    body.firstChild.textContent = title;
    body.children[1].textContent = help;
    d.scrollTop = 0;
  }
  function form(fields, label, submit) {
    body.insertAdjacentHTML(
      "beforeend",
      "<form>" +
        fields +
        '<button class="primary">' +
        label +
        "</button></form>",
    );
    body.querySelector("form").onsubmit = async (e) => {
      e.preventDefault();
      const btn = e.target.querySelector("button");
      btn.disabled = true;
      try {
        const v = Object.fromEntries(new FormData(e.target));
        await submit({ ...v, actor: v.actor.trim(), count: Number(v.count) });
      } catch (err) {
        fail(err);
      } finally {
        btn.disabled = false;
      }
    };
  }
  async function persist(state, previous) {
    await navigator.locks.request(key, () => {
      const all = sessions(),
        id = state.offer.hash;
      if (JSON.stringify(all[id]) !== JSON.stringify(previous))
        throw Error("Session changed. Reopen it from the handoff list.");
      all[id] = state;
      localStorage.setItem(key, JSON.stringify(all));
    });
    return show(state);
  }
  function receive(label, handle) {
    body.insertAdjacentHTML(
      "beforeend",
      "<hr><h3>" +
        label +
        '</h3><label>Take or choose a QR photo<input type="file" accept="image/*"></label><label>Or paste a transfer code<textarea rows="2"></textarea></label><button class="read">Read code</button>',
    );
    const read = async (text) => {
      try {
        await handle(decode(text.trim()));
      } catch (e) {
        fail(e);
      }
    };
    body.querySelector("[type=file]").onchange = async (e) => {
      try {
        if (e.target.files[0]) await read(await photo(e.target.files[0]));
      } catch (err) {
        fail(err);
      } finally {
        e.target.value = "";
      }
    };
    body.querySelector(".read").onclick = () =>
      read(body.querySelector("textarea:not([readonly])").value);
  }
  function display(packet) {
    const text = encode(packet),
      code = qr(0, "M");
    code.addData(text);
    code.make();
    body.insertAdjacentHTML(
      "beforeend",
      '<div class="qr">' +
        code.createSvgTag({ cellSize: 4, margin: 16, scalable: true }) +
        '</div><button class="copy">Copy transfer code</button><details><summary>Select code manually</summary><textarea readonly></textarea></details>',
    );
    body.querySelector("textarea[readonly]").value = text;
    body.querySelector(".copy").onclick = async () => {
      try {
        await navigator.clipboard.writeText(text);
        error.textContent = "Copied. Share only with your counterpart.";
      } catch {
        fail(Error("Select the code manually below."));
      }
    };
  }
  function show(s) {
    const name = s.offer.ref + " · " + s.offer.site;
    if (s.final) {
      page(
        "3 / 3   Compare counts",
        name +
          (s.sent
            ? " · Show the final code to the receiver. Open the receipt to save both reports to Pilot."
            : " · The sender’s count matches the original seal. Open the receipt to save both reports to Pilot."),
        '<button class="primary finish">Open receipt</button>',
      );
      body.querySelector(".finish").onclick = async () => {
        try {
          await onComplete([s.final.sent, s.final.received]);
          d.close();
        } catch (e) {
          fail(e);
        }
      };
      display(s.final);
    } else if (s.sent) {
      page(
        "1 / 3   Share the seal",
        name +
          " · Ask the receiver to open Blind handoff → Receive and photograph this code. Your count stays here.",
      );
      display(s.offer);
      receive("Read the receiver’s reply", async (packet) =>
        persist(await reveal(s, packet), s),
      );
    } else {
      page(
        "2 / 3   Return your count",
        name +
          " · Your count is locked here. Show this reply to the sender, then read their final code.",
      );
      display(s.reply);
      receive("Check the sender’s reveal", async (packet) => {
        await verify(s, packet);
        await persist({ ...s, final: packet }, s);
      });
    }
  }
  function home() {
    page(
      "Blind handoff",
      "Use two devices. Open this app on both before going offline. Use fictional data. Identities are unverified.",
      '<button class="primary send">Send cartons</button> <button class="join">Receive</button><h3 class="saved">Saved on this device</h3>',
    );
    body.querySelector(".send").onclick = () => {
      page(
        "Seal your count",
        "Use a fresh transfer reference. Keep this device until the exchange finishes.",
      );
      form(
        input(
          "Reference",
          "ref",
          'minlength="2" maxlength="32" pattern="[a-zA-Z0-9\\-]+"',
        ) +
          input("Site", "site") +
          count,
        "Seal and show QR",
        async (v) =>
          persist(
            await start(v.ref.toUpperCase(), v.site.trim(), v.actor, v.count),
          ),
      );
    };
    body.querySelector(".join").onclick = () => {
      page(
        "Receive cartons",
        "Count before checking paperwork. The sender’s first code hides their total.",
      );
      receive("Read the sender’s seal", async (packet) => {
        const offer = offerOf(packet),
          saved = sessions()[offer.hash];
        if (saved) {
          if (saved.sent)
            throw Error("Use a separate device or browser profile to receive.");
          return show(saved);
        }
        page(
          "Lock your count",
          offer.ref +
            " · " +
            offer.site +
            " · Check the site before continuing.",
        );
        form(count, "Lock and reply", (v) =>
          persist(respond(offer, v.actor, v.count)),
        );
      });
    };
    const all = Object.values(sessions()).reverse();
    if (!all.length)
      body.insertAdjacentHTML(
        "beforeend",
        "<p>Unfinished exchanges will appear here.</p>",
      );
    for (const s of all) {
      const b = document.createElement("button");
      b.className = "resume";
      b.textContent =
        s.offer.ref +
        " · " +
        (s.sent ? "Sender" : "Receiver") +
        " · " +
        (s.final
          ? "Open final code"
          : s.sent
            ? "Awaiting reply"
            : "Awaiting reveal");
      b.onclick = () => show(s);
      body.append(b);
    }
  }
  $("#begin").onclick = () => {
    home();
    d.showModal();
  };
  $("#back").onclick = home;
}
