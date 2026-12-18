#!/usr/bin/env node
/**
 * End-to-end check for Leads, in a real (headless) Google Chrome, with no packages.
 *
 *   npm run dev                       # then, in another terminal:
 *   npm run ui:leads                  # BASE defaults to http://localhost:3000
 *   BASE=https://spiralny-os.up.railway.app UI_EMAIL=… UI_PASSWORD=… npm run ui:leads   # read-only parts
 *
 *  1. The board, the list, a lead's page and Settings pages at 360, 390, 768, 1024, 1280 and 1440
 *     wide, in light and dark: nothing scrolls sideways, no broken values, the current view is marked.
 *  2. The team's day, start to finish (only against localhost: it writes): add a lead (it opens as a
 *     page in three columns), see the duplicate warning, log a call, add, change, move and finish a task, add a note,
 *     change the plan, History, "← Leads" back to the board, the arrow keys on the board, move the card
 *     with "Move to…" by keyboard (it keeps the focus), drag it on the board, remove it, Undo, and
 *     remove it again (test leads are named "UI check …").
 *  3. "Move to…" on a phone.
 *  4. Settings (only against localhost): /settings and old #links open the right page, the list of
 *     pages, your signature, a template (and a typo in one), a lead field, the opt-out list.
 *  5. A conversation (only against localhost): a text and an email (held: a test server never sends),
 *     a template, scheduling and canceling, tags, stopping and allowing texts.
 *  6. A reply on the board (only against localhost): a text comes in (the dev-only simulator), the card
 *     shows it unread, the "unread" chip finds it, the sidebar counts it, opening the lead marks it read,
 *     and the phone layout (Conversation first, then About and the rest).
 *  7. HighLevel (read-only; needs people already brought over): Settings says what came across, the
 *     "Came in through: HighLevel" filter, and an imported lead's record (its history line, folded
 *     automated emails, calls, appointments, form answers) at every width. Never starts an import.
 *  8. Automations (only against localhost: it writes): Settings lists them, On asks first, Test on
 *     "100% benefits", a test lead tagged into it, what it would send (nothing is sent), the run on the
 *     lead and on the automation's page at every width, and stopping it for the lead. Puts the
 *     automation back the way it was.
 *  9. Forms and onboarding (only against localhost: it writes): a form's live preview and saving a
 *     change, the contact form sent like a visitor would, a Welcome link opened, filled (photo too)
 *     and refused the second time, then Onboarding: approve (locally Google isn't connected, so it
 *     waits under "Needs a look"), decline, and every width.
 * 10. Calls (only against localhost: it writes): Settings → Calls saves a change and puts it back.
 * 11. The automation builder (only against localhost: it writes): a new automation, what starts it,
 *     steps added at "+" (a wait, an if with a text under Yes), save, publish, try it on a lead,
 *     undo, remove a step, the phone outline, every width, and archiving it.
 * 12. Switching over (only against localhost: it writes): the checklist's stages, ticking a step and
 *     unticking it, the date of HighLevel's last marketing email, and every width.
 * 13. Newsletters (only against localhost: it writes; a test server never sends): a new one, what it
 *     needs before it can go, its words with a field and a fallback, the live preview, who gets it
 *     (the count follows the stages and a tag), Save, a test to yourself (kept, not sent), Schedule
 *     for later (it waits: email is off), Unschedule, leaving with unsaved changes asks, Duplicate,
 *     Delete (asking first), and every width.
 * 14. Files on automation emails (only against localhost: it writes): a new automation, Details →
 *     Add a PDF (a file that only says it's a PDF is refused), downloading it back, attaching it to
 *     the email ("with a file"), publish, Try it lists it, removing it asks and takes it off the
 *     email, every width; then archived.
 * And the browser saw no console errors, exceptions or failed requests. Exits 1 if anything fails.
 * PARTS=2 runs only some parts.
 */
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { launchChrome, sleep } from "./lib/chrome.mjs";

const BASE = (process.env.BASE ?? "http://localhost:3000").replace(/\/$/, "");
const LOCAL = /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(BASE);
const WIDTHS = [360, 390, 768, 1024, 1280, 1440];
const PARTS = new Set((process.env.PARTS ?? "1,2,3,4,5,6,7,8,9,10,11,12,13,14").split(",").map((s) => s.trim()));
const part = (n) => PARTS.has(String(n));
const results = [];
const check = (name, ok, detail = "") => {
  results.push({ name, ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  (${detail})` : ""}`);
};

const p = await launchChrome(9557);
/** Set while part 8 has an automation in Test, so a failed run still puts it back. */
let restoreMode = null;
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
  // A textarea or input selects its words; the chip editor (contenteditable) selects all its contents.
  await p.eval(
    `(() => { const el = document.querySelector(${JSON.stringify(selector)}); el.focus(); if (el.isContentEditable) { const r = document.createRange(); r.selectNodeContents(el); const s = getSelection(); s.removeAllRanges(); s.addRange(r); } else el.select?.(); })()`,
  );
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
/** A lead's own page is open (leads open as a page: there's no sheet over the board). */
const sheetOpen = `/^\\/leads\\/[0-9a-f-]{36}$/.test(location.pathname)`;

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
    await open("/leads?view=list&from=highlevel&sort=name");
    const imported = await p.eval(`document.querySelector('main a[href^="/leads/"]')?.getAttribute("href") ?? null`);
    const pages = [
      { path: "/leads", view: "Board" },
      { path: "/leads?view=list", view: "List" },
      ...(someLead ? [{ path: someLead, view: null }] : []),
      ...(imported ? [{ path: imported, view: null }] : []),
      { path: "/settings/sending", view: null },
      { path: "/settings/automations", view: null },
      { path: "/settings/you", view: null },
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
          const current = view ? await p.eval(`document.querySelector('[role="radiogroup"][aria-label="Show leads as"] [aria-checked="true"]')?.innerText ?? null`) : null;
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
      await p.waitFor(`location.pathname === "/leads"`, 15000);
    }
    await open("/leads");

    await click("button", "Add lead");
    await p.waitFor(`!!document.querySelector('#lead-name')`);
    await type("#lead-name", name);
    await type("#lead-email", email);
    await click("#lead-source");
    await click('[role="option"]', "Referral");
    await type("#lead-note", "Asked about the 100% plan on the phone.");
    await click("button[type=submit]", "Add lead");
    const opened = await p.waitFor(`${sheetOpen} && document.querySelector('main h1')?.innerText === ${JSON.stringify(name)}`, 20000);
    check("Add lead creates the lead and opens its page", opened);
    const id = (await p.eval("location.pathname")).split("/")[2];
    // Below 1280 some columns sit behind tabs, so these read the whole page's text, shown or not.
    const has = (t) => `(document.querySelector('main')?.textContent ?? "").includes(${JSON.stringify(t)})`;
    const stageIs = (label) => `(document.querySelector('main button[aria-label^="Stage: "]')?.getAttribute("aria-label") ?? "").startsWith("Stage: ${label}.")`;
    check("the new lead starts in New, with its note and source", await p.eval(`${stageIs("New")} && ${has("Asked about the 100% plan")} && ${has("Referral")}`));
    check(
      "at 1440 the page has three columns: About, the conversation, and Tasks / Notes / History",
      await p.eval(`["About them", "Tasks, notes and history"].every((t) => [...document.querySelectorAll("main h2")].some((h) => h.textContent === t && h.closest("section")?.getBoundingClientRect().width > 200)) && !!document.querySelector('form[aria-label^="Write to"]')`),
    );

    // Logging a call moves it to Contacted and writes the history.
    await click("main button", "More actions");
    await click('[role="menuitem"]', "Log a call");
    await click("main button", "No answer");
    const contacted = await p.waitFor(`${stageIs("Contacted")} && ${has("called: no answer")}`);
    check("logging a call moves a new lead to Contacted and adds it to the history", contacted);

    // A task, due today: changed, moved to tomorrow, asked about before deleting, then ticked off.
    await click("main button", "Add a task");
    await type(`#new-${id}-title`, "Call back about the 100% plan");
    const today = await p.eval(`new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York" }).format(new Date())`);
    await p.eval(`(() => { const el = document.querySelector('main input[name="dueOn"]'); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(el, "${today}"); el.dispatchEvent(new Event("input", { bubbles: true })); })()`);
    await click("main button[type=submit]", "Add task");
    check("a task is added with its due day", await waitText("Due today"));
    const tasks = `section[aria-labelledby="tasks-${id}"]`;
    await click(`${tasks} button`, "Call back about the 100% plan");
    const prefilled = await p.waitFor(`document.querySelector('${tasks} form [name=title]')?.value === "Call back about the 100% plan" && document.querySelector('${tasks} form input[name=dueOn]')?.value === "${today}"`);
    check("a task's words open it to change, filled in", prefilled);
    await type(`${tasks} form [name=title]`, "Call back about the 100% plan, after 5");
    await click(`${tasks} form button[type=submit]`, "Save");
    check("a changed task says so in the history", await p.waitFor(has("changed a task from “Call back about the 100% plan” to “Call back about the 100% plan, after 5”")));
    await click(`${tasks} button`, "More for the task");
    await click('[role="menuitem"]', "Move to tomorrow");
    check("⋯ → Move to tomorrow moves it, with a history line", await p.waitFor(`${has("Due tomorrow")} && ${has("moved a task to")}`));
    await click(`${tasks} button`, "More for the task");
    await click('[role="menuitem"]', "Delete");
    const asked = await p.waitFor(`!!document.querySelector('${tasks} [aria-label="Delete this task"]') && document.activeElement?.innerText === "Keep it"`);
    check("deleting a task asks first (Keep it has the focus)", asked);
    await click(`${tasks} [aria-label="Delete this task"] button`, "Keep it");
    check("Keep it keeps the task", await p.eval(`document.querySelectorAll('${tasks} li').length === 1 && !document.querySelector('${tasks} [aria-label="Delete this task"]')`));
    await click(`${tasks} input[type=checkbox]`);
    check("ticking a task finishes it", await p.waitFor(has("finished a task: Call back")));

    // A note (Tasks, Notes and History are one column, one under another).
    await type(`#note-${id}`, "Wants to start in January.");
    await click("main button[type=submit]", "Save note");
    check("a note is saved", await p.waitFor(`${has("added a note")} && ${has("Wants to start in January.")}`));

    // An edit in place, in About: a choice from a list saves as it's picked.
    await click("main button", "Edit plan");
    await choose(`#plan-${id}`, "90%");
    check("editing the plan saves it and says so in the history", await p.waitFor(has("set the plan to 90% plan")));
    check("History lists what happened", await p.waitFor(`[...document.querySelectorAll('main section[aria-labelledby="history-${id}"] li')].some((li) => li.innerText.includes("set the plan to 90% plan"))`));

    // "← Leads" goes back to the board, which shows the card where it now is.
    await click("main a", "Leads");
    await p.waitFor(`!(${sheetOpen}) && location.pathname === "/leads"`);
    await p.waitFor(READY);
    const inContacted = `!!document.querySelector('#col-contacted')?.closest('section')?.innerText.includes(${JSON.stringify(name)})`;
    check("← Leads goes back to the board; it has the lead in Contacted", await p.waitFor(inContacted));

    // The keyboard on the board: one Tab stop per stage, the arrow keys between cards and stages.
    const focusCard = `(${find("[data-board-item]", name)}).focus()`;
    const focusedStage = `document.activeElement?.dataset.boardItem ? document.activeElement.closest("[data-stage]")?.dataset.stage : null`;
    const stops = await p.eval(`[...document.querySelectorAll('[role="group"][aria-label="Board"] [data-board-item]')].filter((el) => el.getClientRects().length && el.tabIndex === 0).map((el) => el.closest("[data-stage]").dataset.stage)`);
    check("the board has one Tab stop per stage with leads", stops.length === new Set(stops).size && stops.includes("contacted"), stops.join(", "));
    await p.eval(focusCard);
    await p.press("ArrowRight");
    const right = await p.eval(focusedStage);
    await p.press("ArrowLeft");
    check("the arrow keys go from stage to stage", right !== null && right !== "contacted" && (await p.eval(focusedStage)) === "contacted", `right: ${right}`);

    // Move to… (the keyboard and phone way), by keyboard: the card keeps the focus where it lands.
    await p.eval(focusCard);
    await p.press("Tab");
    check("Tab from a card goes to its Move to… menu", (await p.eval("document.activeElement?.getAttribute('aria-label')")) === `Move ${name} to another stage`);
    await p.press("Enter");
    await p.waitFor(`document.activeElement?.getAttribute("role") === "menuitem"`);
    await sleep(300);
    // The menu moves its focus a moment after each key.
    for (let i = 0; i < 6 && !(await p.eval(`document.activeElement?.innerText.includes("Thinking it over")`)); i++) {
      await p.press("ArrowDown");
      await sleep(150);
    }
    await p.press("Enter");
    const inThinking = `!!document.querySelector('#col-thinking')?.closest('section')?.innerText.includes(${JSON.stringify(name)})`;
    check("Move to… moves the card", await p.waitFor(inThinking));
    check("the moved card keeps the focus in its new stage", await p.waitFor(`(${focusedStage}) === "thinking" && document.activeElement.innerText.includes(${JSON.stringify(name)})`, 5000));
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
      `on ${await p.eval("location.pathname")}`,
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
    check(
      "a lead's own page shows the whole record",
      await p.waitFor(`document.querySelector('main h1')?.innerText === ${JSON.stringify(name)} && !!document.querySelector('main section[aria-labelledby="history-${id}"]')`, 15000),
    );

    // Remove (back to the board, with Undo), Undo, remove again (cleanup).
    await click("button", "More actions");
    await click('[role="menuitem"]', "Remove from Leads");
    check(
      "Remove goes back to the board, with Undo",
      await p.waitFor(`location.pathname === "/leads" && document.body.innerText.includes("was removed from Leads")`, 15000),
    );
    await p.waitFor(READY);
    await click("[data-sonner-toast] button", "Undo");
    check("Undo puts them back", await p.waitFor(`document.querySelector('main').innerText.includes(${JSON.stringify(name)})`, 15000));
    await open(`/leads/${id}`);
    await click("button", "More actions");
    await click('[role="menuitem"]', "Remove from Leads");
    await p.waitFor(`location.pathname === "/leads"`, 15000);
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

  const stamp = Date.now().toString(36);
  const templateName = `UI check template ${stamp}`;

  // 4. Settings (writes, so only locally).
  if (part(4) && LOCAL) {
    await p.viewport(1280);
    await open("/settings");
    check("/settings opens Sending (for Marcel and OpsLabs)", await p.waitFor(`location.pathname === "/settings/sending"`, 10000));
    await open("/settings#templates");
    check("an old /settings#… link opens that part's own page", await p.waitFor(`location.pathname === "/settings/templates"`, 10000));
    check(
      "Settings lists its pages beside the page, the current one marked",
      await p.eval(
        `(() => { const links = [...document.querySelectorAll('nav[aria-label="Settings"] a')].filter((a) => a.getBoundingClientRect().width > 0); return ["Sending", "Templates", "Calls", "Automations", "Forms", "Tags", "Lead fields", "Opt-outs", "Bringing leads over", "Switching over"].every((t) => links.some((a) => a.innerText === t)) && links.find((a) => a.getAttribute("aria-current") === "page")?.innerText === "Templates"; })()`,
      ),
    );
    // Test templates left behind by an earlier run that was cut short.
    for (let i = 0; i < 10 && (await p.eval(`!!${find("button", "UI check template")}`)); i++) {
      await click("button", "UI check template");
      await click("button", "Delete template");
      await click("button", "Delete");
      await waitText("Template deleted");
      await sleep(300);
    }
    await click('nav[aria-label="Settings"] a', "Sending");
    await p.waitFor(`location.pathname === "/settings/sending" && !!document.querySelector('[role="radiogroup"][aria-label^="Email"]')`);
    check(
      "a test copy of Spiral OS can't be switched to send to leads",
      // Email's and texts' On (the label may carry more words after "On"): both there, both off limits.
      await p.eval(`(() => { const on = [...document.querySelectorAll('[role="radiogroup"] [role="radio"]')].filter((r) => r.innerText.trim().startsWith("On")); return on.length === 2 && on.every((r) => r.disabled); })()`),
    );
    await open("/settings/you");
    await type("#my-signature", `UI check signature ${stamp}`);
    await click("button", "Save changes");
    check("your signature is saved", await waitText("Saved"));

    await open("/settings/templates");
    await click("button", "New text");
    await p.waitFor(`!!document.querySelector('#template-body')`);
    await type('form[aria-label="New template"] input', templateName);
    await type("#template-body", "Hi {{frist_name}}");
    await click("button[type=submit]", "Save template");
    check("a typo in a merge field is caught before saving", await waitText("doesn't know {{frist_name}}"));
    await type("#template-body", "Hi {{first_name|there}}, it's {{my_first_name|the team}} from Spiral NY.");
    await click("button[type=submit]", "Save template");
    check("a text template is saved and listed", await p.waitFor(`!document.querySelector('#template-body') && document.body.innerText.includes(${JSON.stringify(templateName)})`));

    // A lead field (one with a fixed name, shown again if an earlier run hid it).
    await open("/settings/fields");
    if (await p.eval(`!!${find("li", "UI check field")} && ${find("li", "UI check field")}.innerText.includes("Show again")`)) {
      await p.eval(`(${find("li", "UI check field")}).querySelector("button").click()`);
      await waitText("shows on leads again");
    } else if (!(await p.eval(`!!${find("button", "Edit UI check field")}`))) {
      await click("button", "New field");
      await type('form[aria-label="New field"] input', "UI check field");
      await click('form[aria-label="New field"] button[type=submit]', "Add field");
      await waitText("added to every lead");
    }
    check("a lead field is defined", await p.waitFor(`!!${find("button", "Edit UI check field")}`));

    const optOut = `ui-check-optout-${stamp}@example.com`;
    await open("/settings/opt-outs");
    await type('input[placeholder="Their email"]', optOut);
    await click("button[type=submit]", "Add");
    check("an address is added to the opt-out list", await waitText(optOut));
    // Lifting one asks first (the chip's ×, then "Allow emails").
    await click(`button[aria-label=${JSON.stringify(`Let ${optOut} get emails again`)}]`);
    await click("button", "Allow emails");
    check("and removed again", await p.waitFor(`!document.body.innerText.includes(${JSON.stringify(optOut)})`));
  } else if (part(4)) {
    console.log("SKIP  Settings (it writes data): only runs against localhost");
  }

  // 5. A conversation with a test lead (writes, so only locally).
  let convoId = null;
  const convoName = `UI check convo ${stamp}`;
  if (part(5) && LOCAL) {
    await p.viewport(1280);
    await open("/leads");
    await click("button", "Add lead");
    await p.waitFor(`!!document.querySelector('#lead-name')`);
    await type("#lead-name", convoName);
    await type("#lead-email", `ui-check-convo-${stamp}@example.com`);
    await type("#lead-phone", `(646) 555-${String(1000 + Math.floor(Math.random() * 8999))}`);
    await click("button[type=submit]", "Add lead");
    await p.waitFor(`/^\\/leads\\/[0-9a-f-]{36}$/.test(location.pathname)`, 20000);
    convoId = (await p.eval("location.pathname")).split("/")[2];
    await open(`/leads/${convoId}`);
    check("the lead's page has the conversation and the composer", await p.eval(`!!document.querySelector('form[aria-label^="Write to"]') && document.body.innerText.includes("No messages yet")`));
    // The composer says plainly, above the words, that what's sent here is kept, not sent.
    check("the composer says sending is switched off here", await p.eval(`/switched off, so this is kept here, not sent/.test(document.querySelector('form[aria-label^="Write to"]')?.innerText ?? "")`));

    await type('textarea[id^="body-"]', "Hi {{first_name}}, do you have 10 minutes today?");
    check("the composer counts the text's length", await p.eval(`[...document.querySelectorAll('[aria-live="polite"]')].some((e) => e.textContent.includes("characters, 1 text"))`));
    await click('form[aria-label^="Write to"] button[type=submit]', "Send");
    // After 8 PM or before 9 AM in New York the composer asks first (quiet hours for texts).
    if (await p.waitFor(`!!${find("button", "Send now anyway")}`, 4000)) {
      check("in quiet hours, the composer asks before texting (send in the morning, or now anyway)", await p.eval(`!!${find("button", "Send at ")}`));
      await click("button", "Send now anyway");
    }
    check("a text is kept, marked Not sent, with the reason", await waitText("Sending texts is switched off, so nothing was sent."));
    check("merge fields are filled in", await waitText("Hi UI, do you have 10 minutes today?"));

    await click('form[aria-label^="Write to"] button', "Templates");
    await click("[data-slot=popover-content] button", templateName);
    // Written to one person, a template arrives with their details already filled in (never {{codes}}).
    check(
      "a template fills the message, with their details as words",
      await p.waitFor(`(() => { const v = document.querySelector('textarea[id^="body-"]')?.value ?? ""; return v.startsWith("Hi UI, it's ") && !v.includes("{{"); })()`),
    );
    await click("button", "Send later");
    await click("[data-slot=popover-content] button", "9:00 AM");
    await click('form[aria-label^="Write to"] button[type=submit]', "Schedule");
    check("a scheduled text shows when it will go", await waitText("Scheduled for"));
    await click("li button", "Cancel");
    check("and can be canceled before it goes", await waitText("before it went out."));

    await click('form[aria-label^="Write to"] button', "Email");
    await type('input[id^="subject-"]', "Your Spiral NY application");
    await type('textarea[id^="body-"]', "Hi {{first_name}},\n\nThanks for starting your application.");
    await click('form[aria-label^="Write to"] button[type=submit]', "Send");
    check("an email is kept with its subject", await p.waitFor(`[...document.querySelectorAll("main li")].some((li) => li.innerText.includes("Your Spiral NY application") && li.innerText.includes("Not sent"))`));

    await click("button", "Add a tag");
    await type(`#tag-${convoId}`, `UI check tag ${stamp}`);
    await p.press("Enter", "Enter");
    check("a tag is added and written in the history", await p.waitFor(`document.body.textContent.includes("tagged them “UI check tag ${stamp}”")`));
    await click("button", `Remove the tag UI check tag ${stamp}`);
    check("and taken off again", await p.waitFor(`document.body.textContent.includes("took off the tag “UI check tag ${stamp}”")`));

    if (part(4)) {
      // An empty field waits behind "Show … empty fields".
      if (!(await p.eval(`!!${find("button", "Edit ui check field")}`))) await click("button", "empty field");
      await click("button", "Edit ui check field");
      await type(`#field-ui_check_field-${convoId}`, "Met at the open house");
      await click(`form button[type=submit]`, "Save");
      check("a lead field is filled in on the lead and written in the history", await p.waitFor(`document.body.textContent.includes("set UI check field to “Met at the open house”")`));
    }

    await click("button", "Stop texts");
    await click('form[aria-label^="Write to"] button', "Text");
    check("stopping texts blocks the composer and says why", await waitText("They opted out of texts"));
    await click("button", "Allow texts again");
    check("allowing them again opens it", await p.waitFor(`!document.body.innerText.includes("They opted out of texts")`));
  } else if (part(5)) {
    console.log("SKIP  a conversation (it writes data): only runs against localhost");
  }

  // 6. A reply on the board (writes, so only locally): a text comes in from the test lead. There's no
  //    separate Inbox: the card shows it, the "unread" chip finds it, Leads in the sidebar counts it.
  if (part(6) && LOCAL && convoId) {
    await p.viewport(1280);
    await open(`/leads/${convoId}`);
    const digits = await p.eval(`(document.body.innerText.match(/\\(646\\) 555-\\d{4}/) ?? [""])[0].replace(/\\D/g, "")`);
    const payload = JSON.stringify({ kind: "sms", from: `+1${digits}`, body: "Yes! After 4pm works." });
    const sent = await p.eval(`fetch("/api/dev/messages", { method: "POST", headers: { "content-type": "application/json" }, body: ${JSON.stringify(payload)} }).then((r) => r.json())`);
    check("a text comes in from the lead (dev-only simulator)", sent?.status === "stored", JSON.stringify(sent));
    await open("/leads");
    const card = find("main article", convoName);
    check("the card shows their reply, marked unread", await p.eval(`(${card})?.innerText.includes("Yes! After 4pm works.") && (${card})?.textContent.includes("unread repl")`));
    check("the sidebar's Leads shows the unread count", await p.eval(`/Leads\\D{0,12}\\d+/.test(document.querySelector('nav[aria-label="Spiral OS tools"]')?.innerText ?? "")`));
    await click("main button[aria-pressed]", "unread");
    await p.waitFor(`new URLSearchParams(location.search).get("show") === "unread"`);
    await p.waitFor(READY);
    check("the unread chip finds them", await p.waitFor(`!!${find("main a", convoName)}`));
    await click("main a", convoName);
    await p.waitFor(`location.pathname === "/leads/${convoId}"`);
    check("opening it shows the reply in the conversation", await waitText("Yes! After 4pm works."));
    await sleep(1500);
    await open("/leads?show=unread");
    check("opening it marked it read", !(await p.eval(`document.querySelector('main')?.innerText.includes(${JSON.stringify(convoName)})`)));
    await p.viewport(390);
    await open(`/leads/${convoId}`);
    check(
      "phone: the lead opens on its conversation, with tabs for About and the rest, and a way back",
      await p.eval(
        `document.querySelector('main [role="tab"][aria-selected="true"]')?.innerText === "Conversation" && !!${find("main li", "Yes! After 4pm works.")} && !!${find("main a", "Leads")}`,
      ),
    );
    await click('main [role="tab"]', "About");
    check("phone: About shows their details", await p.eval(`!!${find("main dt", "Email")}`));
    await p.viewport(1280);
  }

  // 7. HighLevel: what came across, read-only.
  if (part(7)) {
    await p.viewport(1440);
    await open("/settings/highlevel");
    const section = await p.eval(`document.getElementById("highlevel")?.closest("section")?.innerText ?? ""`);
    check("Settings has the HighLevel page", section.includes("Bringing leads over"));
    await click("summary", "How it decides");
    const rules = await p.eval(`document.getElementById("highlevel")?.closest("section")?.innerText ?? ""`);
    check("its rules say who comes across and that passwords are never copied", rules.includes("Who comes across") && rules.includes("passwords, which are never copied") && !/password:/i.test(rules));
    const running = /Step \d+ of \d+|Paused/.test(section);
    if (!running && /brought over on/.test(section)) {
      check("it says when people were brought over, and that it keeps checking", section.includes("Keeping up until HighLevel is canceled"));
      check("the archive download is there", await p.eval(`!!document.querySelector('a[href="/api/leads/highlevel-archive"]')`));
    }
    await open("/leads?view=list&from=highlevel");
    const brought = await p.eval(`!!document.querySelector('main a[href^="/leads/"]')`);
    if (!brought) {
      check("HighLevel people on the board (skipped: none yet; bring them over in Settings first)", true);
    } else {
      check("the filter shows its chip", await p.eval(`[...document.querySelectorAll('ul[aria-label="Filters on"] button')].some((b) => b.innerText.includes("From HighLevel"))`));
      // The record of someone with a history in HighLevel: their texts and calls.
      const href = await p.eval(`(async () => {
        const links = [...new Set([...document.querySelectorAll('main a[href^="/leads/"]')].map((a) => a.getAttribute("href")))].slice(0, 40);
        return links;
      })()`);
      let rich = null;
      for (const h of href) {
        await open(h);
        const t = await p.eval(`document.querySelector("main")?.textContent ?? ""`);
        if (t.includes("brought them over from HighLevel") && /automated emails from HighLevel|Call|Missed call/.test(t)) {
          rich = h;
          break;
        }
      }
      check("an imported lead shows where it came from and its HighLevel conversation", Boolean(rich));
      if (rich) {
        const folded = await p.eval(`!!${find("button", "automated")}`);
        if (folded) {
          await click("button", "automated");
          check("a run of automated emails opens to show them", await p.waitFor(`document.querySelector('ol[aria-label*="automated"]')?.children.length > 2`));
        }
        for (const width of [360, 1024]) {
          await p.viewport(width);
          await open(rich);
          const o = await p.eval(OVERFLOW);
          check(`the imported lead at ${width}px: no sideways scroll`, o.sideways <= 0 && !o.bad.length, o.bad.join(","));
        }
      }
    }
  }

  // 8. Automations (writes, so only locally).
  if (part(8) && LOCAL) {
    const KEY = "benefits_100";
    const mode = `[role="radiogroup"][aria-label*="100% benefits"]`;
    const modeNow = `(document.querySelector('${mode} [aria-checked="true"]')?.innerText ?? "").toLowerCase() || null`;
    const autoName = `UI check auto ${stamp}`;
    const dev = (body) => p.eval(`fetch("/api/dev/automations", { method: "POST", headers: { "content-type": "application/json" }, body: ${JSON.stringify(JSON.stringify(body))} }).then((r) => r.json())`);
    await p.viewport(1280);
    await open("/settings/automations");
    const listed = await p.eval(`document.querySelectorAll('[role="radiogroup"][aria-label$="Off, Test or On"]').length`);
    check("Settings lists the automations, each with Off, Test and On", listed >= 10, `${listed} switches`);
    const before = await p.eval(modeNow);
    await click(`${mode} [role="radio"]`, "On");
    check("switching one On asks first", await p.waitFor(`!!${find('[role="group"]', "This sends real emails and texts")}`, 4000));
    await click('[role="group"] button', "Cancel");
    check("and Cancel leaves it as it was", (await p.eval(modeNow)) === before);
    if (before !== "test") {
      // If the run dies before the end, the finally block below puts it back.
      restoreMode = { key: KEY, mode: before ?? "off" };
      await click(`${mode} [role="radio"]`, "Test");
      check("Test switches it to testing", await waitText("“100% benefits” email is testing"));
    }

    // A test lead tagged into it.
    await open("/leads");
    await click("button", "Add lead");
    await p.waitFor(`!!document.querySelector('#lead-name')`);
    await type("#lead-name", autoName);
    await type("#lead-email", `ui-check-auto-${stamp}@example.com`);
    await click("button[type=submit]", "Add lead");
    await p.waitFor(`/^\\/leads\\/[0-9a-f-]{36}$/.test(location.pathname)`, 20000);
    const autoId = (await p.eval("location.pathname")).split("/")[2];
    await open(`/leads/${autoId}`);
    await click("button", "Add a tag");
    await type(`#tag-${autoId}`, "100% benefits");
    await p.press("Enter", "Enter");
    await p.waitFor(`document.body.textContent.includes("tagged them “100% benefits”")`);
    const tick = await dev({ kind: "tick" });
    check("the tag starts the automation (the tick reads the event)", tick?.events?.started >= 1, JSON.stringify(tick?.events));
    await open(`/leads/${autoId}`);
    const panel = `document.querySelector('[aria-labelledby="automations-${autoId}"]')?.innerText ?? ""`;
    const shown = await p.eval(panel);
    check(
      "the lead shows the automation, marked as a test, with what it does next",
      shown.includes("“100% benefits” email") && shown.includes("Test: sends nothing") && shown.includes("Next: Email “Keep More of What You Earn"),
      shown.replace(/\s+/g, " ").slice(0, 160),
    );

    // Past the one-minute wait: it would send the email, and sends nothing.
    const skipped = await dev({ kind: "skip-wait", personId: autoId });
    check("after the wait, the test run takes its step", skipped?.moved === 1 && skipped?.tick?.runs?.steps >= 1, JSON.stringify(skipped));
    await open(`/leads/${autoId}`);
    check("the next step is the tag a day later", (await p.eval(panel)).includes("Next: Add the tag “2025 campaign”"));
    check("nothing was sent or kept in the conversation", await p.eval(`document.body.innerText.includes("No messages yet")`));

    // The automation's own page: who's been through it (with each step), and the email as a lead gets it.
    await p.viewport(1440, 1000);
    await open(`/settings/automations/${KEY}`);
    await click("[role=tab]", "Who's been through it");
    const item = find("li", autoName);
    check("the automation's page lists the test lead, in progress", await p.waitFor(`(${item})?.innerText.includes("In progress") && (${item})?.innerText.includes("Test")`, 5000));
    await p.eval(`(${item})?.querySelector('button[aria-label^="Show each step"]')?.click()`);
    check("its steps say what it would have sent", await p.eval(`(${item})?.innerText.includes("Would email “Keep More of What You Earn")`));
    check("and the row says what it did last", await p.eval(`(${item})?.innerText.includes("Last: Would email “Keep More of What You Earn")`));
    // The groups, counted over everyone: one loads from the server when it's chosen.
    const chip = `[role="group"][aria-label="Show who"] button`;
    if (await p.eval(`document.querySelectorAll('${chip}').length`)) {
      await click(chip, "In progress");
      const rows = `[...document.querySelectorAll('[role="tabpanel"] ul[data-runs] > li')]`;
      check(
        "choosing “In progress” shows only those in it now, the test lead among them",
        await p.waitFor(`${rows}.length > 0 && ${rows}.every((li) => li.innerText.includes("In progress")) && ${rows}.some((li) => li.innerText.includes(${JSON.stringify(autoName)}))`, 10000),
      );
      await click(chip, "Everyone");
    } else console.log("SKIP  the groups on “Who's been through it” (only one group so far)");
    await click("[role=tab]", "Builder");
    await click("main button[aria-pressed]", "Keep More of What You Earn");
    await click("aside button", "See it as a lead will");
    const frame = `document.querySelector('iframe[title="The email as a lead gets it"]')`;
    await p.waitFor(`!!${frame}?.contentDocument?.body?.innerText.includes("Success in real estate")`, 8000);
    check(
      "the whole email can be read before switching it on, its blanks labelled",
      await p.eval(`(() => { const t = ${frame}?.contentDocument?.body?.innerText ?? ""; return t.includes("Sign Up Now") && t.includes("first name") && !t.includes("{{"); })()`),
    );
    for (const theme of ["light", "dark"]) {
      await p.colorScheme(theme);
      const failures = [];
      for (const width of WIDTHS) {
        await p.viewport(width);
        for (const path of [`/settings/automations/${KEY}`, `/leads/${autoId}`]) {
          await open(path);
          const o = await p.eval(OVERFLOW);
          const broken = await p.eval(BROKEN);
          if (o.sideways > 0 || o.bad.length) failures.push(`${width} ${path}: sideways ${o.sideways}px ${o.bad.join(",")}`);
          if (broken) failures.push(`${width} ${path}: ${broken} broken values`);
        }
      }
      check(`${theme}: the automation's page and the lead's panel at every width, no sideways scroll`, failures.length === 0, failures.join(" | "));
    }
    await p.colorScheme("light");

    // Stopping it for the lead.
    await p.viewport(1280);
    await open(`/leads/${autoId}`);
    await click(`[aria-labelledby="automations-${autoId}"] button`, "Stop for this lead");
    check("stopping asks first", await p.waitFor(`!!${find('[role="group"]', "Stop this test for them?")}`, 4000));
    await click('[role="group"] button', "Stop it");
    check("Stop it stops it, and the panel goes (a test leaves no history)", await p.waitFor(`!document.querySelector('[aria-labelledby="automations-${autoId}"]')`));

    // Put things back.
    await open("/settings/automations");
    if (before && before !== "test") {
      await click(`${mode} [role="radio"]`, before === "on" ? "On" : "Off");
      if (before === "on") await click('[role="group"] button', "Switch on");
      await waitText(`“100% benefits” email is ${before === "on" ? "on" : "off"}`);
    }
    restoreMode = null;
    await open(`/leads/${autoId}`);
    await click("button", "More actions");
    await click('[role="menuitem"]', "Remove from Leads");
    await p.waitFor(`location.pathname === "/leads"`, 15000);
  } else if (part(8)) {
    console.log("SKIP  Automations (it writes data): only runs against localhost");
  }

  // 9. Forms and onboarding (writes, so only locally).
  if (part(9) && LOCAL) {
    const formName = `UI check form ${stamp}`;
    await p.viewport(1280);
    await open("/settings/forms");
    check("Settings lists the forms", await p.eval(`["Contact form", "Welcome form", "Welcome Referral Agent form", "Welcome Park License form"].every((n) => document.getElementById("forms")?.closest("section")?.innerText.includes(n))`));
    await open("/settings/forms/contact");
    await type("#form-title", `Get in touch ${stamp}`);
    check("the preview shows a change before it's saved", await p.waitFor(`document.querySelector('[aria-labelledby="preview"]')?.innerText.includes("Get in touch ${stamp}")`, 4000));
    await click("button", "Save changes");
    check("saving a change says so", await waitText("Form saved"));
    // Put the heading back on a fresh page (the first save's refresh would otherwise wipe what's typed), and make
    // sure it stuck.
    await open("/settings/forms/contact");
    await type("#form-title", "Get in touch");
    await p.waitFor(`${find("button", "Save changes")}?.disabled === false`, 4000);
    await click("button", "Save changes");
    await p.waitFor(`!${find("button", "Save changes")} && !${find("button", "Saving…")}`, 8000);
    await open("/settings/forms/contact");
    check("the heading is put back", await p.eval(`document.querySelector("#form-title")?.value === "Get in touch"`));

    // The contact form, sent the way a visitor would (after the 3-second time trap).
    await p.viewport(390);
    await open("/f/contact");
    await click("form button[type=submit]");
    check("sending it empty says what's missing, next to each field", await p.eval(`document.querySelectorAll('[id$="-error"]').length === 3`));
    await type("#f-full_name", formName);
    await type("#f-email", `ui-check-form-${stamp}@example.com`);
    await type("#f-message", "Tell me about the 100% plan.");
    await sleep(3200);
    await click("form button[type=submit]");
    check("the contact form sends and thanks them", await waitText("Thank you!"));
    await p.viewport(1280);
    await open(`/leads?view=list&q=${encodeURIComponent(formName)}`);
    const formLead = await p.eval(`document.querySelector('main a[href^="/leads/"]')?.getAttribute("href") ?? null`);
    check("it made a lead", Boolean(formLead));
    if (formLead) {
      await open(formLead);
      check("whose history has the form and its answers", await p.eval(`document.querySelector("main")?.textContent.includes("They sent the Contact form")`));
    }

    // A Welcome form from a single-use link.
    const agentName = `UI check agent ${stamp}`;
    await open("/leads");
    await click("button", "Add lead");
    await p.waitFor(`!!document.querySelector('#lead-name')`);
    await type("#lead-name", agentName);
    await type("#lead-email", `ui-check-agent-${stamp}@example.com`);
    await click("button[type=submit]", "Add lead");
    await p.waitFor(`/^\\/leads\\/[0-9a-f-]{36}$/.test(location.pathname)`, 20000);
    const agentId = (await p.eval("location.pathname")).split("/")[2];
    const link = await p.eval(`fetch("/api/dev/forms", { method: "POST", body: JSON.stringify({ kind: "welcome-link", personId: "${agentId}", slug: "welcome" }) }).then((r) => r.json()).then((j) => j.url)`);
    await p.viewport(390);
    await open(link);
    check("the Welcome form knows who it's for", await p.eval(`document.querySelector("#f-email")?.value === "ui-check-agent-${stamp}@example.com" && document.querySelector("#f-first_name")?.value === "UI"`));
    await type("#f-last_name", `Agent ${stamp}`);
    await type("#f-phone", "(646) 555-0177");
    await type("#f-password", "a good long password");
    await type("#f-bio", "Brooklyn rentals and sales.");
    const { root } = await p.send("DOM.getDocument", {});
    const { nodeId } = await p.send("DOM.querySelector", { nodeId: root.nodeId, selector: "#f-photo" });
    await p.send("DOM.setFileInputFiles", { nodeId, files: [fileURLToPath(new URL("../public/brand/spiralny-logo@2x.png", import.meta.url))] });
    await sleep(3200);
    await click("form button[type=submit]");
    check("the Welcome form sends, photo and all", await waitText("Thank you!", 20000));
    await open(link);
    check("the same link can't be used twice", await waitText("You've already sent this form"));

    // Onboarding: approve (Google isn't connected locally, so it stops for a person), then decline.
    await p.viewport(1280);
    await open("/onboarding");
    // The card has the name they gave on the form ("UI Agent <stamp>").
    const card = find("li", `Agent ${stamp}`);
    check(
      "Onboarding has them waiting for a yes, with the address it proposes",
      await p.eval(`(() => { const c = ${card}; return !!c && c.closest("section")?.innerText.startsWith("Waiting for your yes") && c.querySelector('[id^="email-"]')?.value === "uiagent${stamp}@spiralny.com"; })()`),
    );
    await p.eval(`(${card})?.setAttribute("data-check", "agent")`);
    // Never against a real Google Workspace or spiralny.com: approving would make the accounts (each a paid seat).
    // .env.local may hold the provisioning key, so start the server with PROVISIONING_SERVICE_ACCOUNT_KEY= blank.
    if (!(await p.eval(`document.querySelector("main").innerText.includes("can't make Google accounts or SPiRALNY Cloud logins yet")`)))
      throw new Error("Google accounts or Cloud logins are connected on this server, so it won't approve: start it with PROVISIONING_SERVICE_ACCOUNT_KEY= (and no WordPress password)");
    await click('li[data-check="agent"] button', "Approve and set up");
    check("approving starts it; without Google connected it waits for a person", await p.waitFor(`document.body.innerText.includes("Google account set-up isn't connected yet")`, 20000));
    // It moved to "Needs a look" (a new card): find it again, in one step (the page refreshes itself).
    await sleep(3500);
    await p.eval(`[...(${card})?.querySelectorAll("button") ?? []].find((b) => b.innerText.trim() === "Decline")?.click()`);
    await sleep(300);
    await click('[role="group"] button', "Decline");
    check("declining it says nothing was set up", await waitText("Declined: nothing was set up"));
    for (const theme of ["light", "dark"]) {
      await p.colorScheme(theme);
      const failures = [];
      for (const width of WIDTHS) {
        await p.viewport(width);
        for (const path of ["/f/contact", "/settings/forms/contact", "/onboarding"]) {
          await open(path);
          const o = await p.eval(OVERFLOW);
          if (o.sideways > 0 || o.bad.length) failures.push(`${width} ${path}: sideways ${o.sideways}px ${o.bad.join(",")}`);
          if (await p.eval(BROKEN)) failures.push(`${width} ${path}: broken values`);
        }
      }
      check(`${theme}: forms, the form editor and Onboarding at every width, no sideways scroll`, failures.length === 0, failures.join(" | "));
    }
    await p.colorScheme("light");
    await p.viewport(1280);
    for (const href of [formLead, `/leads/${agentId}`].filter(Boolean)) {
      await open(href);
      await click("button", "More actions");
      await click('[role="menuitem"]', "Remove from Leads");
      await p.waitFor(`location.pathname === "/leads"`, 15000);
    }
  } else if (part(9)) {
    console.log("SKIP  Forms and onboarding (it writes data): only runs against localhost");
  }

  // 10. Calls (writes, so only locally).
  if (part(10) && LOCAL) {
    await p.viewport(1280);
    await open("/settings/calls");
    check("Settings has Calls, with what callers hear", await p.eval(`!!document.getElementById("calls") && document.querySelector("#notice-in")?.value.length > 10`));
    const before = await p.eval(`document.querySelector("#ring-seconds").value`);
    await choose("#ring-seconds", before === "30" ? "25" : "30");
    await click("section:has(#calls) button", "Save changes");
    check("a change to Calls is saved", await waitText("Saved"));
    await open("/settings/calls");
    check("and stays after a reload", await p.eval(`document.querySelector("#ring-seconds").value === ${JSON.stringify(before === "30" ? "25" : "30")}`));
    await choose("#ring-seconds", before);
    await click("section:has(#calls) button", "Save changes");
    await waitText("Saved");
  } else if (part(10)) {
    console.log("SKIP  Calls (it writes data): only runs against localhost");
  }

  // 11. The automation builder (writes, so only locally).
  if (part(11) && LOCAL) {
    await p.viewport(1440, 1000);
    // Test automations left by an earlier run that was cut short: archived.
    await open("/settings/automations");
    const leftovers = await p.eval(`[...new Set([...document.querySelectorAll('a[href^="/settings/automations/ui_check_flow"]')].map((a) => a.getAttribute("href")))]`);
    for (const href of leftovers) {
      await open(href);
      await click("[role=tab]", "Details");
      await click("button", "Archive…");
      await click('[role="group"] button', "Archive");
      await p.waitFor(`location.pathname === "/settings/automations"`, 15000);
    }
    const flowName = `UI check flow ${stamp}`;
    const leadName = `UI check builder ${stamp}`;
    await open("/leads");
    await click("button", "Add lead");
    await p.waitFor(`!!document.querySelector('#lead-name')`);
    await type("#lead-name", leadName);
    await type("#lead-email", `ui-check-builder-${stamp}@example.com`);
    await type("#lead-phone", "(646) 555-0143");
    await click("button[type=submit]", "Add lead");
    await p.waitFor(`/^\\/leads\\/[0-9a-f-]{36}$/.test(location.pathname)`, 20000);
    const builderLead = (await p.eval("location.pathname")).split("/")[2];

    await open("/settings/automations");
    check("Automations are grouped in folders", await p.eval(`["Sign-ups", "Meetings", "Follow-ups"].every((f) => [...document.querySelectorAll("main h3")].some((h) => h.innerText.startsWith(f)))`));
    await click("main button", "New automation");
    await type("#new-a-name", flowName);
    await choose("#new-a-event", "tag.added");
    // Folder: picked from the list, or "New folder…" and its name.
    await click("#new-a-folder");
    await click('[role="option"]', "New folder…");
    await type('input[aria-label="New folder\'s name"]', "UI check");
    await click("form[aria-label='New automation'] button", "Create and open");
    check("New automation opens it in the builder, never published", await p.waitFor(`/^\\/settings\\/automations\\/ui_check_flow_/.test(location.pathname) && document.body.innerText.includes("Never published")`, 20000));
    const flowPath = await p.eval("location.pathname");
    await p.waitFor(READY, 30000);

    await click("main button[aria-pressed]", "Starts");
    check("the start opens in the panel", await p.waitFor(`!!document.querySelector("#trigger-event")`, 5000));
    await type("#match-tag-input", "ui check tag");
    await p.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 });
    await p.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 });
    check("Enter adds the tag as a chip", await p.waitFor(`!!document.querySelector('button[aria-label="Remove “ui check tag”"]') && document.querySelector("#match-tag-input").value === ""`, 5000));
    // Another way in ("or when"), shown in the start card's words, then taken away again.
    await click("button", "Add another way it starts");
    check("another way in can be added", await p.waitFor(`!!document.querySelector("#also-0-event")`, 5000));
    await choose("#also-0-event", "stage.changed");
    check("the start card says both ways", await p.waitFor(`[...document.querySelectorAll("main button[aria-pressed]")].some((b) => b.innerText.includes("or when a lead moves stage"))`, 5000));
    await click("button", "Remove this way it starts");
    check("and removed", await p.waitFor(`!document.querySelector("#also-0-event") && ![...document.querySelectorAll("main button[aria-pressed]")].some((b) => b.innerText.includes("or when"))`, 5000));
    await click("button", "Add a step at the end of this path");
    await click('[role="menuitem"]', "Wait a while");
    check("+ adds a step there and opens it", await p.waitFor(`document.querySelector("#panel-kind")?.innerText === "Wait"`, 5000));
    await type('input[id^="amount-wait"]', "2");
    await click("main ol > li:last-child button", "Add a step at the end of this path");
    await click('[role="menuitem"]', "If / otherwise");
    await p.waitFor(`document.querySelector("#panel-kind")?.innerText === "If / otherwise"`, 5000);
    await click('section[aria-label="When yes"] button', "Add a step at the end of this path");
    await click('[role="menuitem"]', "Text");
    check("an if has its own paths, each with its +", await p.waitFor(`!!document.querySelector('section[aria-label="When yes"] button[aria-pressed="true"]')`, 5000));
    check("the change bar says it isn't saved", await waitText("Changes not saved yet."));
    await click('[aria-label="Changes"] button', "Save draft");
    check("Save draft keeps it without making it live", await waitText("Draft saved"));
    // The page refreshes after a save: Publish is pressed once it can be (a click while it can't is lost).
    await p.waitFor(`(() => { const b = ${find('[aria-label="Changes"] button', "Publish")}; return !!b && !b.disabled; })()`, 10000);
    await click('[aria-label="Changes"] button', "Publish");
    check("Publish makes it version 1", await waitText("Published: version 1"));
    await open(flowPath);
    check("once published it can be switched", await p.eval(`!!document.querySelector('[role="radiogroup"][aria-label$="Off, Test or On"]') && !document.body.innerText.includes("Never published")`));

    await click("[role=tab]", "Try it on a lead");
    await type("#try-search", leadName);
    await p.waitFor(`[...document.querySelectorAll("main ul button")].some((b) => b.innerText.includes(${JSON.stringify(leadName)}))`, 15000);
    await click("main ul button", leadName);
    check(
      "Try it shows each step for the lead, when, with their words",
      await p.waitFor(`(() => { const t = document.querySelector("main").innerText; return t.includes("Emails ui-check-builder-") && t.includes("Wait 2 days") && t.includes("Checks whether they have an email address: yes.") && t.includes("Texts (646) 555-0143"); })()`, 20000),
    );

    await click("[role=tab]", "Details");
    await type("#a-name", "Renamed for a moment");
    check("a change in Settings shows in the change bar", await waitText("Changes not saved yet."));
    await click('[aria-label="Changes"] button', "Undo changes");
    check("Undo changes puts it back", await p.waitFor(`document.querySelector("#a-name")?.value === ${JSON.stringify(flowName)}`, 5000));
    // A goal: tagging them ends it at once; its words name how runs ended, and Try it says it.
    await type("#goal-tag", "UI check done");
    check("a goal's words can be named once its tag is chosen", await p.waitFor(`document.querySelector("#goal-reached")?.placeholder === "Tagged “UI check done”"`, 5000));
    await type("#goal-reached", "All done");
    await click("[role=tab]", "Try it on a lead");
    await type("#try-search", leadName);
    await p.waitFor(`[...document.querySelectorAll("main ul button")].some((b) => b.innerText.includes(${JSON.stringify(leadName)}))`, 15000);
    await click("main ul button", leadName);
    check("Try it says when it's done", await p.waitFor(`document.querySelector("main").innerText.includes("It's done when they're tagged “UI check done”.")`, 20000));
    await click('[aria-label="Changes"] button', "Undo changes");
    await click("[role=tab]", "Details");
    check("and Undo takes the goal off again", await p.waitFor(`document.querySelector("#goal-tag")?.value === "" && !document.querySelector("#goal-reached")`, 5000));
    await click("[role=tab]", "Builder");
    await click("main button[aria-pressed]", "Wait 2 days");
    await click("aside button", "Remove");
    await click('[role="group"] button', "Remove");
    check("a step can be removed (asking first)", await p.waitFor(`![...document.querySelectorAll("main button[aria-pressed]")].some((b) => b.innerText.includes("Wait 2 days"))`, 5000));
    await click('[aria-label="Changes"] button', "Undo changes");

    await p.viewport(390, 900);
    await open(flowPath);
    check("on a phone the steps are an outline, with how to change them", await p.eval(`document.body.innerText.includes("To change the steps, open this on a computer")`));
    for (const theme of ["light", "dark"]) {
      await p.colorScheme(theme);
      const failures = [];
      for (const width of WIDTHS) {
        await p.viewport(width);
        for (const path of [flowPath, "/settings/automations/signup_welcome"]) {
          await open(path);
          const o = await p.eval(OVERFLOW);
          if (o.sideways > 0 || o.bad.length) failures.push(`${width} ${path}: sideways ${o.sideways}px ${o.bad.join(",")}`);
          if (await p.eval(BROKEN)) failures.push(`${width} ${path}: broken values`);
        }
      }
      check(`${theme}: the builder at every width, no sideways scroll`, failures.length === 0, failures.join(" | "));
    }
    await p.colorScheme("light");
    await p.viewport(1440, 1000);

    // A goal in one click on the lead's page ("Mark “Documents received”"): the run offers it, it
    // asks first, and the tag ends the run. In Test, on this part's own lead and automation only.
    const devTick = () =>
      p.eval(`fetch("/api/dev/automations", { method: "POST", headers: { "content-type": "application/json" }, body: '{"kind":"tick"}' }).then((r) => r.json())`);
    await open(flowPath);
    await click("[role=tab]", "Details");
    await type("#goal-tag", "UI check done");
    await p.waitFor(`(() => { const b = ${find('[aria-label="Changes"] button', "Publish")}; return !!b && !b.disabled; })()`, 10000);
    await click('[aria-label="Changes"] button', "Publish");
    check("a goal is published with it", await waitText("Published: version 2"));
    await open(flowPath);
    const flowMode = `[role="radiogroup"][aria-label$="Off, Test or On"] [role="radio"]`;
    await click(flowMode, "Test");
    check("and it goes to Test", await p.waitFor(`[...document.querySelectorAll('${flowMode}')].some((b) => b.innerText.trim() === "Test" && b.getAttribute("aria-checked") === "true")`, 10000));
    await open(`/leads/${builderLead}`);
    await click("button", "Add a tag");
    await type(`#tag-${builderLead}`, "ui check tag");
    await p.press("Enter", "Enter");
    await p.waitFor(`document.body.textContent.includes("tagged them “ui check tag”")`);
    const goalTick = await devTick();
    check("the tag starts it for the lead", goalTick?.events?.started >= 1, JSON.stringify(goalTick?.events));
    await open(`/leads/${builderLead}`);
    const runPanel = `[aria-labelledby="automations-${builderLead}"]`;
    check("the run on their page offers its goal", await p.waitFor(`!!${find(`${runPanel} button`, "Mark “UI check done”")}`, 10000));
    {
      const failures = [];
      for (const theme of ["light", "dark"]) {
        await p.colorScheme(theme);
        for (const width of [390, 1024, 1470]) {
          await p.viewport(width);
          await open(`/leads/${builderLead}`);
          const o = await p.eval(OVERFLOW);
          if (o.sideways > 0 || o.bad.length) failures.push(`${theme} ${width}: sideways ${o.sideways}px ${o.bad.join(",")}`);
        }
      }
      check("the lead's page with the goal button, no sideways scroll", failures.length === 0, failures.join(" | "));
      await p.colorScheme("light");
      await p.viewport(1440, 1000);
      await open(`/leads/${builderLead}`);
    }
    await click(`${runPanel} button`, "Mark “UI check done”");
    check(
      "marking it asks first (Not yet has the focus)",
      await p.waitFor(`!!${find('[role="group"]', "Mark “UI check done”? It ends this test for them.")} && document.activeElement?.innerText === "Not yet"`, 4000),
    );
    await click('[role="group"] button', "Not yet");
    check("Not yet leaves it as it was", await p.waitFor(`!document.querySelector('${runPanel} [role="group"]') && !!${find(`${runPanel} button`, "Mark “UI check done”")}`, 4000));
    await click(`${runPanel} button`, "Mark “UI check done”");
    await click('[role="group"] button', "Yes, mark it");
    check(
      "Yes tags them, and the run says it's ending",
      await p.waitFor(`(document.querySelector('${runPanel}')?.innerText ?? "").includes("They have “UI check done”, so this test is ending for them.") && document.body.textContent.includes("tagged them “UI check done”")`, 10000),
    );
    await devTick();
    await open(`/leads/${builderLead}`);
    check("the next tick ends it, and the panel goes (a test leaves no history)", await p.waitFor(`!document.querySelector('${runPanel}')`, 10000));

    await open(flowPath);
    await click("[role=tab]", "Details");
    await click("button", "Archive…");
    await click('[role="group"] button', "Archive");
    check("archiving takes it off the list", await p.waitFor(`location.pathname === "/settings/automations" && !document.body.innerText.includes(${JSON.stringify(flowName)})`, 15000));
    await open(`/leads/${builderLead}`);
    await click("button", "More actions");
    await click('[role="menuitem"]', "Remove from Leads");
    await p.waitFor(`location.pathname === "/leads"`, 15000);
  } else if (part(11)) {
    console.log("SKIP  The automation builder (it writes data): only runs against localhost");
  }

  // 12. Switching over (writes, so only locally).
  if (part(12) && LOCAL) {
    await p.viewport(1280);
    await open("/settings/sending");
    check("Settings links to the switch-over checklist", await p.eval(`!!document.querySelector('a[href="/settings/cutover"]')`));
    await open("/settings/cutover");
    check(
      "the checklist shows how far along it is, in four stages",
      await p.eval(`/\\d+ of \\d+ steps done/.test(document.querySelector("main").innerText) && ["Everything connected", "Side by side", "Turning Spiral OS on", "Before canceling HighLevel"].every((t) => document.querySelector("main").innerText.includes(t))`),
    );
    const box = `document.querySelector('input[aria-label="Zaps repointed to Spiral OS: done"]')`;
    const was = await p.eval(`${box}?.checked`);
    await click('input[aria-label="Zaps repointed to Spiral OS: done"]');
    check("a step done outside Spiral OS can be ticked, saying who and when", await p.waitFor(`${box}?.checked === ${!was} && (${!was} ? document.querySelector("main").innerText.includes("Ticked by") : true)`, 8000));
    await click('input[aria-label="Zaps repointed to Spiral OS: done"]');
    await p.waitFor(`${box}?.checked === ${was}`, 8000);
    const date = new Date(Date.now() - 40 * 86_400_000).toISOString().slice(0, 10);
    await p.eval(`(() => { const el = document.querySelector("#last-marketing"); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(el, "${date}"); el.dispatchEvent(new Event("input", { bubbles: true })); el.dispatchEvent(new Event("change", { bubbles: true })); })()`);
    await click("button", "Save");
    check("the last marketing email's date says when HighLevel can be canceled", await p.waitFor(`document.querySelector("main").innerText.includes("cancel no earlier than")`, 8000));
    await p.eval(`(() => { const el = document.querySelector("#last-marketing"); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(el, ""); el.dispatchEvent(new Event("input", { bubbles: true })); el.dispatchEvent(new Event("change", { bubbles: true })); })()`);
    await click("button", "Save");
    await p.waitFor(`document.querySelector("main").innerText.includes("Enter the date of the last one below")`, 8000);
    for (const theme of ["light", "dark"]) {
      await p.colorScheme(theme);
      const failures = [];
      for (const width of WIDTHS) {
        await p.viewport(width);
        await open("/settings/cutover");
        const o = await p.eval(OVERFLOW);
        if (o.sideways > 0 || o.bad.length) failures.push(`${width}: sideways ${o.sideways}px ${o.bad.join(",")}`);
        if (await p.eval(BROKEN)) failures.push(`${width}: broken values`);
      }
      check(`${theme}: the checklist at every width, no sideways scroll`, failures.length === 0, failures.join(" | "));
    }
    await p.colorScheme("light");
  } else if (part(12)) {
    console.log("SKIP  Switching over (it writes data): only runs against localhost");
  }

  // 13. Newsletters (writes, so only locally; a test server never sends).
  if (part(13) && LOCAL) {
    const nlName = `UI check news ${Date.now().toString(36)}`;
    const nlRows = `[...document.querySelectorAll('main a[href^="/settings/newsletters/"]')]`;
    const deleteOpen = async () => {
      await click("main button", "More for this newsletter");
      await click('[role="menuitem"]', "Delete");
      await click('[role="dialog"] button', "Delete it");
      await p.waitFor(`location.pathname === "/settings/newsletters"`, 15000);
    };
    await p.viewport(1440, 900);
    // A newsletter needs Spiral NY's postal address: a stand-in while this runs, if there's none.
    const setAddress = async (value) => {
      await open("/settings/sending");
      await p.eval(`(() => { const el = document.querySelector("#company-address"); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(el, ${JSON.stringify(value)}); el.dispatchEvent(new Event("input", { bubbles: true })); })()`);
      await click("button", "Save changes");
      await waitText("Saved");
    };
    await open("/settings/sending");
    const hadAddress = await p.eval(`!!document.querySelector("#company-address")?.value.trim()`);
    if (!hadAddress) await setAddress("UI check, 1 Test St, New York, NY 10001");
    await open("/settings/newsletters");
    check("Settings lists Newsletters under Messages", await p.eval(`!!document.querySelector('a[href="/settings/newsletters"][aria-current="page"]')`));
    // Drafts left by an earlier run that was cut short.
    for (const href of await p.eval(`${nlRows}.filter((a) => a.innerText.includes("UI check news")).map((a) => a.getAttribute("href"))`)) {
      await open(href);
      if (await p.eval(`document.querySelector("main")?.innerText.includes("Draft")`)) await deleteOpen();
    }
    await open("/settings/newsletters");
    await click("main button", "New newsletter");
    await type("#new-n-name", nlName);
    await click("form[aria-label='New newsletter'] button", "Create and open");
    check(
      "New newsletter opens it as a draft",
      await p.waitFor(`/^\\/settings\\/newsletters\\/[0-9a-f-]{36}$/.test(location.pathname) && document.querySelector("main h1")?.innerText === ${JSON.stringify(nlName)}`, 20000),
    );
    const nlPath = await p.eval("location.pathname");
    await p.waitFor(READY, 30000);
    check("a new draft says what it needs before it can go", await waitText("Before it can go: Write a subject."));
    await type("#nl-body", "Hi {{first_name|there}}, we have news. Read it at https://spiralny.com/");
    await type("#nl-subject", "News for {{first_name}}");
    check("a name field with no fallback is caught", await waitText("a fallback"));
    await type("#nl-subject", "News for {{first_name|there}}");
    check("the change bar says it isn't saved", await waitText("You have changes that aren't saved."));
    check(
      "the preview shows the email as people get it, the field as a blank",
      await p.waitFor(`(() => { const b = document.querySelector('iframe[title="The newsletter as people get it"]')?.contentDocument?.body?.innerText ?? ""; return b.includes("we have news") && b.includes("first name") && b.includes("Unsubscribe"); })()`, 8000),
    );
    const people = `Number((document.querySelector("main").innerText.match(/([\\d,]+) (?:people|person) would get it/) || [])[1]?.replace(/,/g, "") ?? NaN)`;
    await p.waitFor(`!Number.isNaN(${people})`, 8000);
    const everyone = await p.eval(people);
    await click("main label", "Signed");
    check("the count of who gets it follows the stages", await p.waitFor(`${people} !== ${everyone} && !document.querySelector('[aria-label="Counting"]')`, 10000), `was ${everyone}`);
    await click("main label", "Signed");
    await p.waitFor(`${people} === ${everyone}`, 10000);
    if (await p.eval(`!!${find("main button", "Add a tag")}`)) {
      await click("main button", "Add a tag");
      const tagName = await p.eval(`document.querySelector("[data-slot=popover-content] ul button span")?.innerText ?? null`);
      if (tagName) {
        await click("[data-slot=popover-content] ul button", tagName);
        check("a tag narrows who gets it", await p.waitFor(`!!${find("main button", "Take off " + tagName)} && ${people} <= ${everyone}`, 10000));
        await click("main button", `Take off ${tagName}`);
      } else await p.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape" });
    }
    await click('[aria-label="Changes"] button', "Save draft");
    check("Save draft keeps it", await waitText("Draft saved"));
    await click("main button", "Send a test to me");
    check("a test to yourself is kept, not sent, on a test server", await waitText("Test kept, not sent", 20000));

    // Leaving with a change asks first; Stay keeps it.
    await type("#nl-name", `${nlName} changed`);
    await click("main a", "Newsletters");
    check("leaving with unsaved changes asks first", await waitText("Leave without saving?"));
    await click('[role="dialog"] button', "Stay");
    check(
      "Stay keeps the page and the change",
      await p.waitFor(`!document.querySelector('[role="dialog"]') && location.pathname === ${JSON.stringify(nlPath)} && document.querySelector("#nl-name").value.endsWith("changed")`, 5000),
    );
    await click('[aria-label="Changes"] button', "Undo changes");
    check("Undo changes puts the name back", await p.waitFor(`document.querySelector("#nl-name").value === ${JSON.stringify(nlName)} && !document.querySelector('[aria-label="Changes"]')`, 5000));

    await click("main button", "Schedule…");
    check("Schedule says how many and how long", await p.waitFor(`/Send “UI check news/.test(document.querySelector('[role="dialog"]')?.innerText ?? "") && /To [\\d,]+ (people|person) from/.test(document.querySelector('[role="dialog"]').innerText)`, 8000));
    await click('[role="dialog"] [role="radio"]', "Later");
    await p.waitFor(`!!document.querySelector("#nl-day")?.value && !!document.querySelector("#nl-time")?.value`, 5000);
    await click('[role="dialog"] button[type=submit]', "Schedule it");
    check(
      "scheduled for later, it says when and that it waits while email is off",
      await p.waitFor(`(() => { const t = document.querySelector("main").innerText; return t.includes("Scheduled") && t.includes("Goes out") && t.includes("It will wait: email is switched off."); })()`, 15000),
    );
    await click("main button", "Unschedule");
    check("Unschedule makes it a draft again", await waitText("Back to a draft"));
    await p.waitFor(`!!${find("main button", "Schedule…")}`, 10000);

    await click("main button", "More for this newsletter");
    await click('[role="menuitem"]', "Duplicate as a new draft");
    check(
      "Duplicate makes a new draft with the same words",
      await p.waitFor(`location.pathname !== ${JSON.stringify(nlPath)} && document.querySelector("main h1")?.innerText === ${JSON.stringify(`Copy of ${nlName}`)}`, 15000),
      await p.eval(`location.pathname + " | " + document.querySelector("main h1")?.innerText`),
    );
    await p.waitFor(READY, 30000);
    await deleteOpen();
    check("Delete (asking first) takes the copy off the list", await p.eval(`!${nlRows}.some((a) => a.innerText.startsWith(${JSON.stringify(`Copy of ${nlName}`)}))`));
    check("the list shows the draft with its subject", await p.eval(`${nlRows}.some((a) => a.innerText === ${JSON.stringify(nlName)}) && /News for\\s*first name/.test(document.querySelector("main").innerText)`));

    for (const theme of ["light", "dark"]) {
      await p.colorScheme(theme);
      const failures = [];
      for (const width of WIDTHS) {
        await p.viewport(width);
        for (const path of ["/settings/newsletters", nlPath]) {
          await open(path);
          const o = await p.eval(OVERFLOW);
          if (o.sideways > 0 || o.bad.length) failures.push(`${width} ${path}: sideways ${o.sideways}px ${o.bad.join(",")}`);
          if (await p.eval(BROKEN)) failures.push(`${width} ${path}: broken values`);
        }
      }
      check(`${theme}: Newsletters at every width, no sideways scroll`, failures.length === 0, failures.join(" | "));
    }
    await p.colorScheme("light");
    await p.viewport(1440, 900);
    await open(nlPath);
    await deleteOpen();
    if (!hadAddress) await setAddress("");
  } else if (part(13)) {
    console.log("SKIP  Newsletters (it writes data): only runs against localhost");
  }

  if (part(14) && LOCAL) {
    await p.viewport(1440, 1000);
    // Test automations left by an earlier run that was cut short: archived.
    await open("/settings/automations");
    for (const href of await p.eval(`[...new Set([...document.querySelectorAll('a[href^="/settings/automations/ui_check_files"]')].map((a) => a.getAttribute("href")))]`)) {
      await open(href);
      await click("[role=tab]", "Details");
      await click("button", "Archive…");
      await click('[role="group"] button', "Archive");
      await p.waitFor(`location.pathname === "/settings/automations"`, 15000);
    }
    const fstamp = Date.now().toString(36);
    const filesName = `UI check files ${fstamp}`;
    const filesLead = `UI check files lead ${fstamp}`;
    const dir = mkdtempSync(join(tmpdir(), "spiral-ui-files-"));
    const pdfPath = join(dir, "UI check agreement.pdf");
    const fakePath = join(dir, "Not really.pdf");
    writeFileSync(pdfPath, "%PDF-1.4\n1 0 obj << /Type /Catalog >> endobj\ntrailer << /Root 1 0 R >>\n%%EOF\n");
    writeFileSync(fakePath, "<html><body>Only says it's a PDF</body></html>");
    /** Chooses a file in the Files panel's hidden picker (0: Add a PDF), as the file chooser would. */
    const choosePdf = async (index, path) => {
      const r = await p.send("Runtime.evaluate", { expression: `document.querySelectorAll('section[aria-labelledby="files"] input[type=file]')[${index}]` });
      await p.send("DOM.setFileInputFiles", { files: [path], objectId: r.result.objectId });
    };

    await open("/leads");
    await click("button", "Add lead");
    await p.waitFor(`!!document.querySelector('#lead-name')`);
    await type("#lead-name", filesLead);
    await type("#lead-email", `ui-check-files-${fstamp}@example.com`);
    await click("button[type=submit]", "Add lead");
    await p.waitFor(`/^\\/leads\\/[0-9a-f-]{36}$/.test(location.pathname)`, 20000);
    const filesLeadId = (await p.eval("location.pathname")).split("/")[2];

    await open("/settings/automations");
    await click("main button", "New automation");
    await type("#new-a-name", filesName);
    await choose("#new-a-event", "tag.added");
    await click("form[aria-label='New automation'] button", "Create and open");
    await p.waitFor(`/^\\/settings\\/automations\\/ui_check_files_/.test(location.pathname)`, 20000);
    const filesPath = await p.eval("location.pathname");
    await p.waitFor(READY, 30000);

    await click("[role=tab]", "Details");
    check("Files says what to do when there are none", await waitText("None yet. Add a PDF here, then attach it to an email in the Builder."));
    await choosePdf(0, fakePath);
    check("a file that only says it's a PDF is refused", await waitText("Only PDF files can be attached."));
    // That refusal was the point: it isn't a failed request of the page's own.
    for (let i = p.problems.length - 1; i >= 0; i--) if (/HTTP 415 .*\/api\/automations\//.test(p.problems[i])) p.problems.splice(i, 1);
    await choosePdf(0, pdfPath);
    check(
      "Add a PDF keeps it, named from the file, with its size and who uploaded it",
      await p.waitFor(`(() => { const s = document.querySelector('section[aria-labelledby="files"]'); return !!s && [...s.querySelectorAll("input:not([type=file])")].some((i) => i.value === "UI check agreement") && /uploaded .* No email carries it yet\\./.test(s.innerText); })()`, 15000),
    );
    const dl = await p.eval(
      `fetch(document.querySelector('section[aria-labelledby="files"] a[href^="/api/automations/"]').href).then(async (r) => ({ status: r.status, cd: r.headers.get("content-disposition") ?? "", head: (await r.text()).slice(0, 5) }))`,
    );
    check("the file downloads back as it was uploaded", dl.status === 200 && dl.cd.startsWith("attachment") && dl.head === "%PDF-", JSON.stringify(dl));

    await click("[role=tab]", "Builder");
    await click("main button[aria-pressed]", "A note from SPiRALNY");
    await click("aside button", "Attach a file");
    await click('[role="menuitem"]', "UI check agreement");
    check("the email carries it, and its card says so", await p.waitFor(`[...document.querySelectorAll("main button[aria-pressed]")].some((b) => b.innerText.includes("with a file"))`, 5000));
    check("the panel lists it as the lead will see it", await p.waitFor(`document.querySelector('aside[aria-label="The chosen step"]')?.innerText.includes("UI check agreement.pdf")`, 5000));
    // Where their replies go: only Spiral NY's own addresses (a reply can carry a W-9).
    const replyTo = 'aside[aria-label="The chosen step"] input[id^="reply-to-"]';
    await type(replyTo, "someone@gmail.com");
    check("replies can't go outside Spiral NY, said under the field", await p.waitFor(`document.querySelector('aside[aria-label="The chosen step"]').innerText.includes("Replies can only go to Spiral NY's own addresses (@spiralny.com), not someone@gmail.com.")`, 5000));
    await type(replyTo, "info@spiralny.com, support@spiralny.com");
    check("…and can go to two of its own", await p.waitFor(`!document.querySelector('aside[aria-label="The chosen step"]').innerText.includes("Replies can only go") && document.querySelector(${JSON.stringify(replyTo)}).getAttribute("aria-invalid") === null`, 5000));
    await click('[aria-label="Changes"] button', "Publish");
    check("it publishes with the file", await waitText("Published: version 1"));

    await click("[role=tab]", "Try it on a lead");
    await type("#try-search", filesLead);
    await p.waitFor(`[...document.querySelectorAll("main ul button")].some((b) => b.innerText.includes(${JSON.stringify(filesLead)}))`, 15000);
    await click("main ul button", filesLead);
    check("Try it lists the file with the email", await p.waitFor(`!!document.querySelector('main ul[aria-label="Attached files"]') && document.querySelector("main").innerText.includes("UI check agreement.pdf")`, 20000));
    check("…and says where their replies go", await p.eval(`document.querySelector("main").innerText.includes("their replies go to info@spiralny.com and support@spiralny.com")`));

    await click("[role=tab]", "Details");
    // The publish toast sits over the bottom right of the page until it goes.
    await p.waitFor(`!document.querySelector("[data-sonner-toast]")`, 15000);
    await click('section[aria-labelledby="files"] button', "Remove “UI check agreement”");
    check("removing a file an email carries asks first", await waitText("Take it off the email that carries it, and remove it?"));
    await click('[role="group"] button', "Remove");
    await click("[role=tab]", "Builder");
    check("…and takes it off the email", await p.waitFor(`![...document.querySelectorAll("main button[aria-pressed]")].some((b) => b.innerText.includes("with a file"))`, 5000));
    await click('[aria-label="Changes"] button', "Undo changes");

    for (const theme of ["light", "dark"]) {
      await p.colorScheme(theme);
      const failures = [];
      for (const width of WIDTHS) {
        await p.viewport(width);
        await open(filesPath);
        await click("[role=tab]", "Details");
        const o = await p.eval(OVERFLOW);
        if (o.sideways > 0 || o.bad.length) failures.push(`${width}: sideways ${o.sideways}px ${o.bad.join(",")}`);
        if (await p.eval(BROKEN)) failures.push(`${width}: broken values`);
      }
      check(`${theme}: an automation's files at every width, no sideways scroll`, failures.length === 0, failures.join(" | "));
    }
    await p.colorScheme("light");
    await p.viewport(1440, 1000);
    await open(filesPath);
    await click("[role=tab]", "Details");
    await click("button", "Archive…");
    await click('[role="group"] button', "Archive");
    await p.waitFor(`location.pathname === "/settings/automations"`, 15000);
    await open(`/leads/${filesLeadId}`);
    await click("button", "More actions");
    await click('[role="menuitem"]', "Remove from Leads");
    await p.waitFor(`location.pathname === "/leads"`, 15000);
  } else if (part(14)) {
    console.log("SKIP  Files on automation emails (it writes data): only runs against localhost");
  }

  // Cleanup: the test lead and the test template.
  if (LOCAL && convoId && (part(5) || part(6))) {
    await open(`/leads/${convoId}`);
    await click("button", "More actions");
    await click('[role="menuitem"]', "Remove from Leads");
    await p.waitFor(`location.pathname === "/leads"`, 15000);
  }
  if (LOCAL && part(4)) {
    await open("/settings/templates");
    if (await p.eval(`!!${find("button", templateName)}`)) {
      await click("button", templateName);
      await click("button", "Delete template");
      await click("button", "Delete");
      await p.waitFor(`!document.body.innerText.includes(${JSON.stringify(templateName)})`);
    }
    await open("/settings/fields");
    if (await p.eval(`!!${find("button", "Hide UI check field from leads")}`)) {
      await click("button", "Hide UI check field from leads");
      await waitText("is hidden");
    }
    await open("/settings/you");
    await p.eval(`(() => { const el = document.querySelector('#my-signature'); Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set.call(el, ""); el.dispatchEvent(new Event("input", { bubbles: true })); })()`);
    await sleep(200);
    if (await p.eval(`!!${find("button", "Save changes")}`)) await click("button", "Save changes");
  }

  const problems = p.problems.filter((x) => !/favicon/.test(x));
  check("no console errors, exceptions or failed requests", problems.length === 0, problems.slice(0, 5).join(" | "));
} catch (error) {
  check("the check ran to the end", false, error instanceof Error ? error.message : String(error));
} finally {
  // An automation the check switched to Test goes back to how it was, even after a failure.
  if (restoreMode) {
    try {
      await p.goto(`${BASE}/settings/automations/${restoreMode.key}`, 2000);
      await p.eval(`[...document.querySelectorAll('[role="radiogroup"][aria-label$="Off, Test or On"] [role="radio"]')].find((b) => b.innerText.trim() === ${JSON.stringify(restoreMode.mode === "on" ? "On" : restoreMode.mode === "test" ? "Test" : "Off")})?.click()`);
      await sleep(2000);
    } catch {}
  }
  await p.close();
}

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length} of ${results.length} checks passed.`);
process.exit(failed.length ? 1 : 0);
