#!/usr/bin/env node
/**
 * End-to-end check for Leads, in a real (headless) Google Chrome, with no packages.
 *
 *   npm run dev                       # then, in another terminal:
 *   npm run ui:leads                  # BASE defaults to http://localhost:3000
 *   BASE=https://spiralny-os.up.railway.app UI_EMAIL=… UI_PASSWORD=… npm run ui:leads   # read-only parts
 *
 *  1. The board, the list and a lead's own page at 360, 390, 768, 1024, 1280 and 1440 wide, in light
 *     and dark: nothing scrolls sideways, no broken values, the current view is marked.
 *  2. The team's day, start to finish (only against localhost: it writes): add a lead, see the
 *     duplicate warning, log a call, add and finish a task, add a note, change the plan, close with
 *     Back, move the card with "Move to…", drag it on the board, open its own page, remove it, Undo,
 *     and remove it again (test leads are named "UI check …").
 *  3. "Move to…" on a phone.
 * And the browser saw no console errors, exceptions or failed requests. Exits 1 if anything fails.
 * PARTS=2 runs only some parts.
 */
import { launchChrome, sleep } from "./lib/chrome.mjs";

const BASE = (process.env.BASE ?? "http://localhost:3000").replace(/\/$/, "");
const LOCAL = /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(BASE);
const WIDTHS = [360, 390, 768, 1024, 1280, 1440];
const PARTS = new Set((process.env.PARTS ?? "1,2,3").split(",").map((s) => s.trim()));
const part = (n) => PARTS.has(String(n));
const results = [];
const check = (name, ok, detail = "") => {
  results.push({ name, ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  (${detail})` : ""}`);
};

const p = await launchChrome(9557);
const READY = `!document.querySelector('[aria-busy="true"][aria-label^="Loading"]')`;

async function open(path) {
  await p.goto(`${BASE}${path}`, 300);
  if ((await p.eval("location.pathname")) === "/sign-in") {
    if (!process.env.UI_EMAIL || !process.env.UI_PASSWORD) throw new Error("The site asked to sign in: set UI_EMAIL and UI_PASSWORD.");
    await p.waitFor("!!document.querySelector('#email')");
    await p.eval(`document.querySelector('#email').focus()`);
    await p.send("Input.insertText", { text: process.env.UI_EMAIL });
    await p.eval(`document.querySelector('#password').focus()`);
    await p.send("Input.insertText", { text: process.env.UI_PASSWORD });
    await p.tap("button[type=submit]");
    await p.waitFor("location.pathname !== '/sign-in'", 30000);
    await p.goto(`${BASE}${path}`, 300);
  }
  await p.waitFor(READY, 30000);
  await sleep(500);
}

/** The visible element matching a CSS selector whose text (or aria-label) contains `text`. */
const find = (selector, text = "") =>
  `[...document.querySelectorAll(${JSON.stringify(selector)})].find((el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 && ((el.innerText || "") + " " + (el.getAttribute("aria-label") || "")).includes(${JSON.stringify(text)}); })`;

async function click(selector, text = "") {
  const measure = () =>
    p.eval(
      `(() => { const el = ${find(selector, text)}; if (!el) return null; el.scrollIntoView({ block: "center" }); const r = el.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`,
    );
  let box = await measure();
  if (!box) throw new Error(`Couldn't find ${selector} "${text}"`);
  // Hover first, then measure again: some things move under the mouse (toasts spread out on hover).
  await p.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: box.x, y: box.y });
  await sleep(400);
  box = (await measure()) ?? box;
  await p.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: box.x, y: box.y });
  for (const type of ["mousePressed", "mouseReleased"])
    await p.send("Input.dispatchMouseEvent", { type, x: box.x, y: box.y, button: "left", clickCount: 1 });
  await sleep(250);
}

async function type(selector, text) {
  await p.eval(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); el.focus(); el.select?.(); })()`);
  await p.send("Input.insertText", { text });
}

/** Picks an option in a native <select> the way a person would (React sees a change event). */
async function choose(selector, value) {
  await p.eval(`(() => {
    const el = ${selector.startsWith("[...") ? selector : `document.querySelector(${JSON.stringify(selector)})`};
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value").set.call(el, ${JSON.stringify(value)});
    el.dispatchEvent(new Event("change", { bubbles: true }));
  })()`);
  await sleep(300);
}

const waitText = (text, timeout = 15000) => p.waitFor(`document.body.innerText.includes(${JSON.stringify(text)})`, timeout);
const sheetOpen = `!!document.querySelector('[data-slot="sheet-content"]')`;

const OVERFLOW = `(() => {
  const vw = document.documentElement.clientWidth; const bad = [];
  for (const el of document.querySelectorAll("main *")) {
    const r = el.getBoundingClientRect();
    if (r.right <= vw + 1 || r.width === 0) continue;
    let a = el.parentElement, clipped = false;
    while (a && a !== document.body) {
      if (["auto", "scroll", "hidden", "clip"].includes(getComputedStyle(a).overflowX) && a.getBoundingClientRect().right <= vw + 1) { clipped = true; break; }
      a = a.parentElement;
    }
    if (!clipped) bad.push(el.tagName.toLowerCase() + (el.id ? "#" + el.id : "") + "." + String(el.className).slice(0, 40));
  }
  return { sideways: document.documentElement.scrollWidth - vw, bad: bad.slice(0, 3) };
})()`;
const BROKEN = `(document.querySelector('main')?.innerText.match(/\\bNaN\\b|\\bundefined\\b|\\bInfinity\\b|\\[object Object\\]|Invalid Date/g) ?? []).length`;

try {
  let someLead = null;
  // 1. Every view, every width, both themes.
  if (part(1)) {
    await p.viewport(1440);
    await open("/leads?view=list");
    someLead = await p.eval(`document.querySelector('main a[href^="/leads/"]')?.getAttribute("href") ?? null`);
    const pages = [
      { path: "/leads", view: "Board" },
      { path: "/leads?view=list", view: "List" },
      ...(someLead ? [{ path: someLead, view: null }] : []),
    ];
    for (const theme of ["light", "dark"]) {
      await p.colorScheme(theme);
      for (const width of WIDTHS) {
        await p.viewport(width);
        const failures = [];
        for (const { path, view } of pages) {
          await open(path);
          const o = await p.eval(OVERFLOW);
          const broken = await p.eval(BROKEN);
          const current = view ? await p.eval(`document.querySelector('nav[aria-label="Leads views"] [aria-current="page"]')?.innerText ?? null`) : null;
          if (o.sideways > 0 || o.bad.length) failures.push(`${path}: sideways ${o.sideways}px ${o.bad.join(",")}`);
          if (broken) failures.push(`${path}: ${broken} broken values`);
          if (view && current !== view) failures.push(`${path}: marked "${current}"`);
        }
        check(`${theme} ${width}px: no sideways scroll, no broken values, view marked`, failures.length === 0, failures.join(" | "));
      }
    }
    await p.colorScheme("light");
  }

  // 2. A day's work on one lead (writes, so only locally).
  if (part(2) && LOCAL) {
    const stamp = Date.now().toString(36);
    const name = `UI check ${stamp}`;
    const email = `ui-check-${stamp}@example.com`;
    await p.viewport(1440);
    // Test leads left behind by an earlier run that was cut short.
    await open("/leads?view=list&q=UI%20check");
    const leftovers = await p.eval(
      `[...new Set([...document.querySelectorAll('main a[href^="/leads/"]')].filter((a) => a.innerText.startsWith("UI check")).map((a) => a.getAttribute("href")))]`,
    );
    for (const href of leftovers) {
      await open(href);
      await click("button", "More actions");
      await click('[role="menuitem"]', "Remove from Leads");
      await waitText("was removed from Leads.");
    }
    await open("/leads");

    await click("button", "Add lead");
    await p.waitFor(`!!document.querySelector('#lead-name')`);
    await type("#lead-name", name);
    await type("#lead-email", email);
    await choose("#lead-source", "referral");
    await type("#lead-note", "Asked about the 100% plan on the phone.");
    await click("button[type=submit]", "Add lead");
    const opened = await p.waitFor(`/^\\/leads\\/[0-9a-f-]{36}$/.test(location.pathname) && [...document.querySelectorAll('[data-slot="sheet-content"] h2')].some((h) => h.innerText === ${JSON.stringify(name)})`, 20000);
    check("Add lead creates the lead and opens it over the board", opened);
    const id = (await p.eval("location.pathname")).split("/")[2];
    check("the new lead starts in New, with its note and source", await p.eval(`(() => {
      const s = document.querySelector('[data-slot="sheet-content"]'); const t = s?.innerText ?? "";
      return s.querySelector('select')?.value === "new" && t.includes("Asked about the 100% plan") && t.includes("Referral");
    })()`));

    // Logging a call moves it to Contacted and writes the history.
    await click('[data-slot="sheet-content"] button', "Log a contact");
    await click('[role="menuitem"]', "A call");
    await click('[data-slot="sheet-content"] button', "No answer");
    const contacted = await p.waitFor(`document.querySelector('[data-slot="sheet-content"] select')?.value === "contacted" && document.querySelector('[data-slot="sheet-content"]').innerText.includes("called: no answer")`);
    check("logging a call moves a new lead to Contacted and adds it to the history", contacted);

    // A task, due today, then ticked off.
    await click('[data-slot="sheet-content"] button', "Add a task");
    await type(`#new-task-${id}`, "Call back about the 100% plan");
    const today = await p.eval(`new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York" }).format(new Date())`);
    await p.eval(`(() => { const el = document.querySelector('[data-slot="sheet-content"] input[name="dueOn"]'); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(el, "${today}"); el.dispatchEvent(new Event("input", { bubbles: true })); })()`);
    await click('[data-slot="sheet-content"] button[type=submit]', "Add task");
    check("a task is added with its due day", await waitText("Due today"));
    await click('[data-slot="sheet-content"] input[type=checkbox]');
    check("ticking a task finishes it", await p.waitFor(`document.querySelector('[data-slot="sheet-content"]').innerText.includes("finished a task: Call back")`));

    // A note.
    await type(`#note-${id}`, "Wants to start in January.");
    await click('[data-slot="sheet-content"] button[type=submit]', "Save note");
    check("a note is saved", await p.waitFor(`document.querySelector('[data-slot="sheet-content"]').innerText.includes("added a note") && document.querySelector('[data-slot="sheet-content"]').innerText.includes("Wants to start in January.")`));

    // An edit in place.
    await click('[data-slot="sheet-content"] button', "Edit plan");
    await choose(`#plan-${id}`, "90%");
    await click('[data-slot="sheet-content"] button[type=submit]', "Save");
    check("editing the plan saves it and says so in the history", await p.waitFor(`document.querySelector('[data-slot="sheet-content"]').innerText.includes("set the plan to 90% plan")`));

    // Back closes the sheet; the board shows the card where it now is.
    await p.send("Runtime.evaluate", { expression: "history.back()" });
    await p.waitFor(`!(${sheetOpen}) && location.pathname === "/leads"`);
    await p.waitFor(READY);
    const inContacted = `!!document.querySelector('#col-contacted')?.closest('section')?.innerText.includes(${JSON.stringify(name)})`;
    check("Back closes the lead; the board has it in Contacted", await p.waitFor(inContacted));

    // Move to… (the keyboard and phone way).
    await click("button", `Move ${name} to another stage`);
    await click('[role="menuitem"]', "Thinking it over");
    const inThinking = `!!document.querySelector('#col-thinking')?.closest('section')?.innerText.includes(${JSON.stringify(name)})`;
    check("Move to… moves the card", await p.waitFor(inThinking));
    await p.waitFor(`document.body.innerText.includes(${JSON.stringify(`${name} moved to Thinking it over`)})`, 5000);

    // Drag it with the mouse to Getting their license.
    const from = await p.eval(`(() => { const a = ${find("article", name)}; a.scrollIntoView({ block: "center" }); const r = a.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + 12 }; })()`);
    const to = await p.eval(`(() => { const r = document.querySelector('#col-getting_license').closest('section').getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + 60 }; })()`);
    await p.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: from.x, y: from.y });
    await p.send("Input.dispatchMouseEvent", { type: "mousePressed", x: from.x, y: from.y, button: "left", clickCount: 1 });
    for (let i = 1; i <= 12; i++) {
      await p.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: from.x + ((to.x - from.x) * i) / 12, y: from.y + ((to.y - from.y) * i) / 12, button: "left", buttons: 1 });
      await sleep(30);
    }
    await p.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: to.x, y: to.y, button: "left", clickCount: 1 });
    const inLicense = `!!document.querySelector('#col-getting_license')?.closest('section')?.innerText.includes(${JSON.stringify(name)})`;
    check("dragging the card moves it to another stage", await p.waitFor(inLicense));
    await sleep(800);
    check(
      "a drag doesn't also open the lead",
      !(await p.eval(sheetOpen)),
      `${await p.eval("location.pathname")} ${await p.eval(`(document.querySelector('[data-slot="sheet-content"]')?.innerText ?? "").slice(0, 80)`)} ${await p.eval(`document.querySelector('[data-slot="sheet-content"]')?.getAttribute("data-state") ?? ""`)}`,
    );
    await open("/leads");
    check("the move is saved (still there after a reload)", await p.waitFor(inLicense));

    // Adding the same email again points at the existing lead.
    await click("button", "Add lead");
    await p.waitFor(`!!document.querySelector('#lead-name')`);
    await type("#lead-email", email.toUpperCase());
    await click("button[type=submit]", "Add lead");
    check("adding someone twice says they're already in Leads", await waitText("is already in Leads"));
    await p.press("Escape", "Escape");
    await sleep(300);

    // The lead's own page (a shared link or a refresh).
    await open(`/leads/${id}`);
    check("a lead's own page shows the whole record", await p.eval(`!(${sheetOpen}) && document.querySelector('main h2')?.innerText === ${JSON.stringify(name)} && document.body.innerText.includes("History")`));

    // Remove, Undo, remove again (cleanup).
    await click("button", "More actions");
    await click('[role="menuitem"]', "Remove from Leads");
    check("Remove takes them off the board", await waitText("was removed from Leads."));
    await click("[data-sonner-toast] button", "Undo");
    check("Undo puts them back", await p.waitFor(`!document.body.innerText.includes("was removed from Leads.") && !!document.querySelector('select')`));
    await click("button", "More actions");
    await click('[role="menuitem"]', "Remove from Leads");
    await waitText("was removed from Leads.");
    await open("/leads");
    check("a removed lead isn't on the board", !(await p.eval(`document.querySelector('main').innerText.includes(${JSON.stringify(name)})`)));
  } else if (part(2)) {
    console.log("SKIP  the team's day (it writes data): only runs against localhost");
  }

  // 3. Move to… on a phone (the board is one stage at a time there).
  if (part(3)) {
    await p.viewport(390);
    await open("/leads");
    const chips = await p.eval(`document.querySelectorAll('[role="radiogroup"][aria-label="Stage"] [role="radio"]').length`);
    check("phone: the board is one stage at a time, with a chip per stage", chips === 6, `${chips} chips`);
    const card = await p.eval(`(${find('main article button[aria-label^="Move "]')})?.getAttribute("aria-label") ?? null`);
    if (card) {
      await click("button", card);
      const items = await p.eval(`document.querySelectorAll('[role="menuitem"]').length`);
      check("phone: Move to… lists the other five stages", items === 5, `${items} items`);
      await p.press("Escape", "Escape");
    }
  }

  const problems = p.problems.filter((x) => !/favicon/.test(x));
  check("no console errors, exceptions or failed requests", problems.length === 0, problems.slice(0, 5).join(" | "));
} catch (error) {
  check("the check ran to the end", false, error instanceof Error ? error.message : String(error));
} finally {
  await p.close();
}

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length} of ${results.length} checks passed.`);
process.exit(failed.length ? 1 : 0);
