import { chromium, webkit } from "playwright";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
const base="https://relay-tally.tb7808.workers.dev";
const url = base + "/team.html";
const wait = (p, s, text) =>
  p.locator(s).filter({ hasText: text }).first().waitFor({ state: "visible" });
async function run(engine) {
  const browser = await engine.launch();
  try {
    const page = async () => {
      const context = await browser.newContext({
        viewport: { width: 390, height: 844 },
        isMobile: true,
        hasTouch: true,
      });
      const p = await context.newPage();
      p.setDefaultTimeout(15000);
      p.on("pageerror", (e) => console.error("Page error", e.message));
      return p;
    };
    const a = await page(),
      b = await page(),
      c = await page();
    try {
      const root = await a.request.get(base + "/");
      assert.equal(root.status(), 200);
      assert.match(await root.text(), /Relay Tally/);
      await a.goto(url);
      await wait(a, "#trust", "can read counts");
      await wait(a, "#msg", "Use two");
      await a.fill("#create input", "Dispatch");
      await a.click("#create button");
      await wait(a, "#msg", "Workspace ready");
      await a.click("#desk summary");
      await a.click("#invite");
      await a.waitForSelector("#ticket svg");
      const invite = await a.evaluate(async () => {
        const svg = document.querySelector("#ticket svg");
        const image = new Image();
        image.src =
          "data:image/svg+xml;charset=utf-8," +
          encodeURIComponent(new XMLSerializer().serializeToString(svg));
        await image.decode();
        const canvas = document.createElement("canvas");
        canvas.width = canvas.height = 900;
        const ctx = canvas.getContext("2d");
        ctx.drawImage(image, 0, 0, 900, 900);
        const { scan } = await import("./qr.js");
        return scan(ctx.getImageData(0, 0, 900, 900).data, 900, 900)?.data;
      });
      assert(invite?.startsWith(url + "#room="));
      await b.goto(invite);
      await b.fill("#claim input", "Receiver");
      await b.click("#claim button");
      await wait(b, "#msg", "Request sent");
      await a.click("#sync");
      await wait(a, "#request", "Approve matching code");
      assert(
        (await b.textContent("#code")).includes(
          (await a.textContent("#request p")).split(" · ")[1],
        ),
      );
      a.once("dialog", (d) => d.accept());
      await a.click("#request button");
      await wait(a, "#members", "Receiver");
      await b.click("#join button");
      await wait(b, "#msg", "Enrollment verified");
      async function submit(p, role, count) {
        await p.fill("#count [name=ref]", "BROWSER-01");
        await p.fill("#count [name=site]", "Gate 4");
        await p.selectOption("#count select", role);
        await p.fill("#count [name=count]", String(count));
        if (role === "recount")
          await p.fill("#reason textarea", "Joint count on dock");
        await p.click("#count button");
      }
      await submit(a, "sent", 24);
      await wait(a, "#summary", "1 in cloud");
      await b.click("#sync");
      await wait(b, "#sealed", "Count sealed");
      assert(!(await b.textContent("#items")).includes("24"));
      await b.waitForFunction(
        () => !!navigator.serviceWorker.controller,
        null,
        { timeout: 30000 },
      );
      await b.context().setOffline(true);
      const desk = await b.context().newPage();
      await desk.goto(base + "/", {
        waitUntil: "domcontentloaded",
        timeout: 15000,
      });
      assert.match(await desk.title(), /Relay Tally/);
      await desk.close();
      await submit(b, "received", 22);
      await wait(b, "#summary", "1 queued");
      await b.click("#desk summary");
      await b.fill("#vault [name=password]", "an example test password");
      const saveQueue = b.waitForEvent("download");
      await b.click("#vault button");
      const encrypted = await readFile(await (await saveQueue).path());
      assert(!encrypted.toString().includes("BROWSER-01"));
      await b.setInputFiles("#vault [name=file]", {
        name: "reports.json",
        mimeType: "application/json",
        buffer: encrypted,
      });
      await b.fill("#vault [name=password]", "an example test password");
      await b.click("#vault button");
      await wait(b, "#msg", "Backup verified");
      await b.reload({ waitUntil: "domcontentloaded" });
      await wait(b, "#summary", "1 queued");
      await b.waitForFunction(
        () =>
          !document
            .querySelector("#msg")
            .textContent.includes("Loading device"),
      );
      await b.context().setOffline(false);
      await b.click("#sync");
      await wait(b, "#summary", "2 in cloud · 0 queued");
      await a.click("#sync");
      await wait(a, "#items", "Mismatch");
      await b.click("#sync");
      await wait(b, "#items", "Mismatch");
      await wait(b, "#summary", "2 in cloud · 0 queued");

      await submit(a, "recount", 23);
      await wait(a, "#proposals", "Recount pending");
      await b.click("#sync");
      await wait(b, "#proposals", "Confirm 23");
      await b.click("#proposals button");
      await wait(b, "#items", "Resolved");
      await a.click("#sync");
      await wait(a, "#items", "Resolved");
      for (const p of [a, b])
        assert(
          await p.evaluate(
            () => document.documentElement.scrollWidth <= innerWidth,
          ),
        );
      a.once("dialog", (d) => d.accept());
      await a.click("#members button:has-text('Designate backup')");
      await wait(a, "#succession", "Backup administrator");
      a.once("dialog", (d) => d.accept());
      await a.click("#archive");
      await wait(a, "#history", "1 transfer");
      await a.click("#history");
      await wait(a, "#past", "Resolved");
      const download = a.waitForEvent("download");
      await a.click("#kit");
      const file = await download;
      const kit = await readFile(await file.path());
      await c.goto(url);
      await wait(c, "#msg", "Use two");
      await c.click("#setup summary");
      await c.setInputFiles("#restore input", {
        name: "kit.json",
        mimeType: "application/json",
        buffer: kit,
      });
      c.once("dialog", (d) => d.accept());
      await c.click("#restore button");
      await wait(c, "#msg", "Owner restored");
      await c.click("#desk summary");
      await c.click("#history");
      await wait(c, "#past", "Resolved");
      await a.click("#sync");
      await wait(a, "#msg", "access denied");
      console.log(
        engine.name(),
        base,
        "QR → sealed → offline reload → mismatch → countersigned resolution → recovery passed",
      );
    } catch (e) {
      for (const p of [a, b, c])
        if (await p.locator("#msg").count())
          console.log(await p.textContent("#msg"));
      throw e;
    }
  } finally {
    await browser.close();
  }
}
await run({ chromium, webkit }[process.env.ENGINE]);
