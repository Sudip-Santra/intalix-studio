/* Intalix Studio landing page. No dependencies. */

/**
 * Where the Download buttons go. Paste the GitHub Releases address here when it exists, e.g.
 * "https://github.com/<owner>/<repo>/releases/latest". While it is empty, the buttons scroll
 * to the download section and a short note says the download is coming.
 */
const DOWNLOAD_URL = "";

const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/* ==========================================================================================
 * Product films
 *
 * Each film is a scripted demo played on a miniature app screen laid out at 1080 × 640 and
 * scaled to fit. A fake cursor moves, drags and clicks; elements switch on through classes.
 * Films play when they scroll into view, stop when they leave, and loop. With "reduce
 * motion" the script runs instantly and shows the finished state.
 * ======================================================================================== */

const W = 1080;
const STOP = Symbol("stop");

const MARK = `<svg viewBox="0 0 24 24"><rect width="24" height="24" fill="#ff6a14"/><rect x="6" y="12" width="3" height="6" fill="#160900"/><rect x="10.5" y="8" width="3" height="10" fill="#160900"/><rect x="15" y="5" width="3" height="13" fill="#160900"/></svg>`;
const ARROW = `<svg viewBox="0 0 18 22"><path d="M1.5 1.5v16.2l4.3-4 3 6.7 3.1-1.4-3-6.5h6.1z" fill="#fff" stroke="#0b0b0d" stroke-width="1.3" stroke-linejoin="round"/></svg>`;

const RESULT = [
  ["West", "431", "₹ 19,76,120.00"],
  ["North", "412", "₹ 18,42,300.00"],
  ["South", "356", "₹ 15,07,950.00"],
  ["East", "298", "₹ 12,68,400.00"],
];

/** Windows 11 caption buttons: minimize, restore, close. */
const CAPTION = [
  `<svg viewBox="0 0 10 10"><path d="M0 5.5h10" /></svg>`,
  `<svg viewBox="0 0 10 10"><path d="M2.5 2.5V.5h7v7h-2" /><path d="M.5 2.5h7v7h-7z" /></svg>`,
  `<svg viewBox="0 0 10 10"><path d="M.5.5l9 9M9.5.5l-9 9" /></svg>`,
]
  .map((svg) => `<i>${svg}</i>`)
  .join("");

const windowBar = () =>
  `<div class="wb"><span class="wb__t">${MARK} Intalix Studio</span><span class="wb__c">${CAPTION}</span></div>`;

const results = (cols) => `
  <div class="res" data-res>
    <div class="res__h"><span class="on">Result</span><span>SQL</span><span class="res__meta">4 rows · 41 ms</span></div>
    <div class="rr rr--h on"><span>#</span>${cols.map((c) => `<span>${c}</span>`).join("")}</div>
    ${RESULT.map((r, i) => `<div class="rr" data-row><span>${i + 1}</span>${r.map((c) => `<span>${c}</span>`).join("")}</div>`).join("")}
  </div>`;

const miniPage = (name) => `
  <div class="mini">
    <div class="mini__band"><b>${name}</b><span>Mar 2026</span></div>
    <div class="mini__t">
      <div class="mh"><span>Region</span><span>Orders</span><span>Revenue</span></div>
      ${RESULT.map((r) => `<div><span>${r[0]}</span><span>${r[1]}</span><span>${r[2]}</span></div>`).join("")}
      <div class="mt"><span>Total</span><span>1,497</span><span>₹ 65,94,770.00</span></div>
    </div>
    <div class="mini__f"><span>Your Company · Confidential</span><span>Page 1 of 1</span></div>
  </div>`;

const dialog = (name) => `
  <div class="dlg-wrap" data-dlg-wrap>
    <div class="dlg" data-dlg>
      <div class="dlg__h"><b>Generate Report</b><small>Runs the query again with all rows and saves it with a template.</small></div>
      <div class="dlg__b">
        <div class="dlg__form">
          <span class="lbl">Report name</span><span class="inp">${name}</span>
          <span class="lbl">Template</span>
          <div class="tpls">
            <span class="tpl on" data-tpl="#1e3a5f"><i class="thumb"></i><span>Corporate<small>Built-in · A4</small></span></span>
            <span class="tpl" data-tpl="#ea580c"><i class="thumb" style="--c:#ea580c"></i><span>Modern<small>Built-in · A4</small></span></span>
            <span class="tpl" data-tpl="#0f5132"><i class="thumb" style="--c:#0f5132"></i><span>Ledger<small>Built-in · A4</small></span></span>
            <span class="tpl" data-tpl="#111827"><i class="thumb" style="--c:#111827"></i><span>Minimal<small>Built-in · A4</small></span></span>
          </div>
          <span class="lbl">Orientation</span>
          <div class="seg"><span class="on" data-or="portrait">Portrait</span><span data-or="landscape">Landscape</span></div>
          <span class="lbl">Formats</span>
          <div class="fmts"><span class="fmt"><b class="box on"></b>PDF</span><span class="fmt"><b class="box on"></b>Excel</span></div>
        </div>
        <div class="dlg__prev">${miniPage(name)}</div>
      </div>
      <div class="dlg__f"><span class="b b--g">Cancel</span><span class="b">Preview</span><span class="b b--p" data-gen>Generate…</span></div>
      <div class="dlg__busy"><span class="spin"></span><b>Generating the report…</b><small>The query runs again with all rows.</small><div class="bar"><i></i></div></div>
      <div class="dlg__done">
        <div class="ok"><i></i>Report ready</div>
        <small>4 rows · 0.9 s</small>
        <div class="file"><b>PDF</b><span>${name}.pdf<br /><em>184 KB · 1 page</em></span><span class="b b--p">Open</span><span class="b">Show in folder</span></div>
        <div class="file"><b class="x">XLSX</b><span>${name}.xlsx<br /><em>9 KB</em></span><span class="b b--p">Open</span><span class="b">Show in folder</span></div>
        <small class="saved">Saved to Reports</small>
      </div>
    </div>
  </div>`;

/** March 2026 as the app's date picker shows it. The 1st is a Sunday. */
const calendar = () => {
  const days = [];
  for (let d = 1; d <= 31; d++) days.push(`<span class="d" data-d="${d}">${d}</span>`);
  for (let d = 1; d <= 4; d++) days.push(`<span class="d out">${d}</span>`);
  return `
    <div class="cal" data-cal>
      <div class="cal__h"><i class="cal__nav">‹</i><b>March 2026</b><i class="cal__nav">›</i></div>
      <div class="cal__w">${["Su", "Mo", "Tu", "We", "Th", "Fr", "Sa"].map((w) => `<span>${w}</span>`).join("")}</div>
      <div class="cal__g">${days.join("")}</div>
      <div class="cal__f"><span>Today</span><span>Clear</span></div>
    </div>`;
};

const overlay = () =>
  `<div class="toast" data-toast><i></i><span></span></div><div class="cur" data-cur>${ARROW}<span class="ghost"></span></div>`;

const topBar = (name, extra = "") =>
  `<div class="top"><b>${name}</b>${extra}<span class="b" data-btn="report">Report</span><span class="b">Save</span><span class="b b--p" data-btn="run"><i class="tri"></i><i class="spin"></i>Run</span></div>`;

/* ------------------------------------ Query Builder ------------------------------------ */

function renderBuilder() {
  const table = (name, cls, rows) => `
    <div class="tc ${cls}" data-card="${name}">
      <div class="tc__h">${name}</div>
      ${rows
        .map(
          ([col, type, extra = ""]) =>
            `<div class="tc__r ${extra}" data-c="${name}.${col}"><b class="box"></b>${col}<em>${type}</em></div>`,
        )
        .join("")}
    </div>`;
  return `
    ${windowBar()}
    <div class="ui ui--builder">
      <aside class="side">
        <div class="side__h">Query Builder <em>+</em></div>
        <div class="side__item is-sel"><span>Revenue by region<small>Not saved yet</small></span></div>
        <p class="side__sub">Tables: drag onto the canvas</p>
        ${["orders", "customers", "products", "order_items", "payments", "invoices"]
          .map((t) => `<div class="side__item" data-t="${t}"><i class="ti"></i>${t}<span class="done">✓</span></div>`)
          .join("")}
      </aside>
      <div class="center">
        ${topBar("Revenue by region")}
        <div class="canvas" data-canvas>
          <div class="canvas__hint"><b>Drag a table here to start</b><span>Tables are joined automatically where they are linked.</span></div>
          <svg class="join" data-join><path d="M258 101 C 310 101, 310 127, 362 127" /><rect x="255" y="98" width="6" height="6" /><rect x="359" y="124" width="6" height="6" /></svg>
          <span class="join__label">Matching</span>
          ${table("orders", "tc--a", [
            ["id", "bigint", "key"],
            ["customer_id", "bigint", "key"],
            ["order_date", "date"],
            ["status", "text"],
            ["total_amount", "numeric"],
            ["placed_at", "timestamp"],
          ])}
          ${table("customers", "tc--b", [
            ["id", "bigint", "key"],
            ["name", "text"],
            ["region", "text"],
            ["segment", "text"],
            ["city", "text"],
          ])}
        </div>
        ${results(["region", "count", "sum_total_amount"])}
      </div>
      <aside class="panel">
        <div class="tabs"><span class="on" data-tab="columns">Columns</span><span data-tab="filters">Filters</span><span>Sort</span><span>Joins</span></div>
        <div class="pane on" data-pane="columns">
          <p class="pane__empty" data-empty>Every column is shown. Tick columns on the tables to choose which ones.</p>
          <div class="pc" data-pc="region" hidden><b>customers.region</b><div class="row2"><span class="sel sel--sm">Each value</span><span class="inp muted">Heading</span></div></div>
          <div class="pc" data-pc="amount" hidden>
            <b data-amount-label>orders.total_amount</b>
            <div class="row2"><span class="sel sel--sm" data-agg>Each value</span><span class="inp muted">Heading</span></div>
            <div class="menu" data-menu><span>Each value</span><span data-opt>Sum</span><span>Average</span><span>Smallest</span><span>Largest</span><span>Count</span></div>
          </div>
          <div class="pc" data-pc="count" hidden><b>Number of rows</b><div class="row2"><span class="sel sel--sm">Count</span><span class="inp muted">Heading</span></div></div>
          <div class="row2"><span class="sel muted">Add a column…</span><span class="b" data-rowcount>+ Row count</span></div>
          <p class="note" data-note>One row for each <b>customers.region</b>, with the totals worked out for it.</p>
        </div>
        <div class="pane" data-pane="filters">
          <p class="pane__empty" data-fempty>No filters: every row is included.</p>
          <div class="pf" data-pf hidden>
            <div class="row2"><b class="box on"></b><span class="sel">orders.order_date</span></div>
            <span class="sel ind">is between</span>
            <div class="range ind">
              <span class="inp date" data-from><i class="cal-ico"></i><span class="val muted">From</span></span>
              <span class="dash">–</span>
              <span class="inp date" data-to><i class="cal-ico"></i><span class="val muted">To</span></span>
            </div>
            ${calendar()}
          </div>
          <span class="add" data-addf>+ Add filter</span>
        </div>
      </aside>
    </div>
    ${dialog("Revenue by region")}
    ${overlay()}`;
}

async function playBuilder(f) {
  const { $, $$, wait, chapter, click, drag, type, toast, run, report } = f;
  await wait(700);

  chapter(0, 6200);
  await drag($('[data-t="orders"]'), $('[data-card="orders"] .tc__h'), "orders");
  $("[data-canvas]").classList.add("has");
  $('[data-card="orders"]').classList.add("on");
  $('[data-t="orders"]').classList.add("used");
  await wait(450);
  await drag($('[data-t="customers"]'), $('[data-card="customers"] .tc__h'), "customers");
  $('[data-card="customers"]').classList.add("on");
  $('[data-t="customers"]').classList.add("used");
  await wait(350);
  $("[data-join]").classList.add("on");
  for (const el of [$('[data-c="orders.customer_id"]'), $('[data-c="customers.id"]')]) el.classList.add("flash");
  toast("Joined automatically: orders.customer_id = customers.id");
  await wait(1600);

  chapter(1, 5600);
  for (const el of $$(".flash")) el.classList.remove("flash");
  await click($('[data-c="customers.region"] .box'));
  $('[data-c="customers.region"] .box').classList.add("on");
  $("[data-empty]").hidden = true;
  f.show($('[data-pc="region"]'));
  await wait(300);
  await click($('[data-c="orders.total_amount"] .box'));
  $('[data-c="orders.total_amount"] .box').classList.add("on");
  f.show($('[data-pc="amount"]'));
  await wait(350);
  await click($("[data-agg]"));
  $("[data-menu]").classList.add("on");
  await wait(350);
  const sum = $("[data-opt]");
  await f.move(sum);
  sum.classList.add("hl");
  await f.press();
  $("[data-menu]").classList.remove("on");
  $("[data-agg]").textContent = "Sum";
  $("[data-amount-label]").textContent = "Sum of orders.total_amount";
  await wait(250);
  await click($("[data-rowcount]"));
  f.show($('[data-pc="count"]'));
  $("[data-note]").classList.add("on");
  await wait(900);

  chapter(2, 6400);
  await click($('[data-tab="filters"]'));
  $('[data-tab="columns"]').classList.remove("on");
  $('[data-tab="filters"]').classList.add("on");
  $('[data-pane="columns"]').classList.remove("on");
  $('[data-pane="filters"]').classList.add("on");
  await wait(300);
  await click($("[data-addf]"));
  $("[data-fempty]").hidden = true;
  f.show($("[data-pf]"));
  await wait(400);

  // Pick the date range from the calendar popover.
  const cal = $("[data-cal]");
  const pick = async (field, day, text, between = false) => {
    await click(field);
    field.classList.add("hit");
    cal.style.top = `${field.offsetTop + field.offsetHeight + 4}px`;
    cal.classList.add("on");
    await wait(550);
    const cell = $(`[data-cal] [data-d="${day}"]`);
    await click(cell);
    cell.classList.add("sel");
    if (between) for (let d = 2; d < day; d++) $(`[data-cal] [data-d="${d}"]`).classList.add("in");
    await wait(between ? 650 : 300);
    cal.classList.remove("on");
    field.classList.remove("hit");
    const val = field.querySelector(".val");
    val.textContent = text;
    val.classList.remove("muted");
    await wait(350);
  };
  await pick($("[data-from]"), 1, "01 Mar 2026");
  await pick($("[data-to]"), 31, "31 Mar 2026", true);
  await wait(300);

  chapter(3, 2800);
  await run();
  await wait(1100);

  chapter(4, 6400);
  await report(async () => {
    const modern = $('[data-tpl="#ea580c"]');
    await click(modern);
    for (const t of $$("[data-tpl]")) t.classList.toggle("on", t === modern);
    $("[data-dlg]").style.setProperty("--band", "#ea580c");
    await wait(900);
  });
}

/* -------------------------------------- SQL Editor -------------------------------------- */

/** The query as it is typed: [class, text, hook?]. */
const QUERY = [
  ["k", "SELECT"],
  ["", " c.region,\n  "],
  ["f", "COUNT"],
  ["", "(*) "],
  ["k", "AS"],
  ["", " orders,\n  "],
  ["f", "SUM"],
  ["", "(o."],
  ["", "total_amount", "suggest"],
  ["", ") "],
  ["k", "AS"],
  ["", " revenue\n"],
  ["k", "FROM"],
  ["", " orders o\n"],
  ["k", "JOIN"],
  ["", " customers c "],
  ["k", "ON"],
  ["", " c.id = o.customer_id\n"],
  ["k", "WHERE"],
  ["", " o.order_date "],
  ["k", "BETWEEN"],
  ["", " "],
  ["v", "{{period.from}}", "variable"],
  ["", "\n  "],
  ["k", "AND"],
  ["", " "],
  ["v", "{{period.to}}"],
  ["", "\n"],
  ["k", "GROUP BY"],
  ["", " c.region\n"],
  ["k", "ORDER BY"],
  ["", " revenue "],
  ["k", "DESC"],
];

function renderSql() {
  return `
    ${windowBar()}
    <div class="ui ui--sql">
      <aside class="side">
        <div class="side__h">SQL Editor <em>+</em></div>
        <div class="side__item is-sel"><span>Revenue by region<small>Not saved yet</small></span></div>
        <div class="side__item"><span>Monthly orders<small>1 variable</small></span></div>
        <div class="side__item"><span>Top customers<small>2 variables</small></span></div>
        <div class="side__item"><span>Late payments<small>No variables</small></span></div>
      </aside>
      <div class="center">
        ${topBar("Revenue by region", `<span class="status" data-status>✓ Valid <small>· 3 columns</small></span>`)}
        <div class="editor" data-editor>
          <div class="gutter">${Array.from({ length: 12 }, (_, i) => i + 1).join("<br />")}</div>
          <pre class="code" data-code><span class="caret"></span></pre>
          <div class="ac" data-ac>
            <span class="hl"><i>c</i><b>tot</b>al_amount<em>numeric(14,2)</em></span>
            <span><i>c</i><b>t</b>ax_amount<em>numeric(14,2)</em></span>
            <span><i>ƒ</i><b>to</b>_char()<em>function</em></span>
          </div>
        </div>
        ${results(["region", "orders", "revenue"])}
      </div>
      <aside class="panel">
        <div class="vh">Variables <em data-vcount></em></div>
        <div class="pane on">
          <p class="pane__empty" data-vempty>Write <span class="code-inline">{{name}}</span> where a value belongs. It appears here as a filter.</p>
          <div class="var" data-var hidden>
            <div class="var__h">period <small>Date range</small></div>
            <div class="chk"><b class="box on"></b>Required</div>
            <span class="lbl">Value</span>
            <div class="range">
              <span class="inp date" data-from><i class="cal-ico"></i><span class="val muted">From</span></span>
              <span class="dash">–</span>
              <span class="inp date" data-to><i class="cal-ico"></i><span class="val muted">To</span></span>
            </div>
            ${calendar()}
          </div>
        </div>
      </aside>
    </div>
    ${dialog("Revenue by region")}
    ${overlay()}`;
}

async function playSql(f) {
  const { $, wait, chapter, click, type, toast, run, report } = f;
  await wait(600);

  chapter(0, 9800);
  await click($("[data-editor]"), { x: 0.3, y: 0.15 });
  const code = $("[data-code]");
  const caret = code.querySelector(".caret");
  for (const [cls, text, hook] of QUERY) {
    const span = document.createElement("span");
    if (cls) span.className = cls;
    code.insertBefore(span, caret);
    if (hook === "suggest") {
      // Three letters, then the suggestion list, then Enter completes the column.
      await type(span, text.slice(0, 3), 26);
      const ac = $("[data-ac]");
      ac.style.left = `${caret.offsetLeft - 24}px`;
      ac.style.top = `${caret.offsetTop + 22}px`;
      ac.classList.add("on");
      await wait(1000);
      ac.classList.remove("on");
      span.textContent = text;
      await wait(150);
      continue;
    }
    await type(span, text, cls ? 22 : 30);
    if (hook === "variable") {
      $("[data-vempty]").hidden = true;
      f.show($("[data-var]"));
      $("[data-vcount]").textContent = "1";
      toast("New filter: period (date range)");
    }
  }
  await wait(400);
  $("[data-status]").classList.add("on");
  await wait(900);

  chapter(1, 4800);
  // From: open the calendar, pick the 1st.
  const cal = $("[data-cal]");
  const pick = async (field, day, text, between = false) => {
    await click(field);
    field.classList.add("hit");
    cal.style.top = `${field.offsetTop + field.offsetHeight + 4}px`;
    cal.classList.add("on");
    await wait(550);
    const cell = $(`[data-cal] [data-d="${day}"]`);
    await click(cell);
    cell.classList.add("sel");
    if (between) for (let d = 2; d < day; d++) $(`[data-cal] [data-d="${d}"]`).classList.add("in");
    await wait(between ? 650 : 300);
    cal.classList.remove("on");
    field.classList.remove("hit");
    const val = field.querySelector(".val");
    val.textContent = text;
    val.classList.remove("muted");
    await wait(350);
  };
  await pick($("[data-from]"), 1, "01 Mar 2026");
  // To: the 1st stays marked, the 31st completes the range.
  await pick($("[data-to]"), 31, "31 Mar 2026", true);
  await wait(300);

  chapter(2, 2800);
  await run();
  await wait(1100);

  chapter(3, 3000);
  await report(async () => {
    const landscape = $('[data-or="landscape"]');
    await click(landscape);
    $('[data-or="portrait"]').classList.remove("on");
    landscape.classList.add("on");
    $("[data-dlg]").classList.add("land");
    await wait(1300);
    chapter(4, 4200);
  });
}

/* ---------------------------------------- engine ---------------------------------------- */

class Film {
  constructor(root, render, script) {
    this.root = root;
    this.stage = root.querySelector(".stage");
    this.chapters = [...root.querySelectorAll(".chapters li")];
    this.render = render;
    this.script = script;
    this.token = 0;
    this.playing = false;
    this.screen = document.createElement("div");
    this.screen.className = "screen";
    this.stage.append(this.screen);
    const fit = () => this.stage.style.setProperty("--s", String(this.stage.clientWidth / W));
    fit();
    new ResizeObserver(fit).observe(this.stage);
    root.querySelector("[data-replay]")?.addEventListener("click", () => this.start(reducedMotion));
  }

  start(instant = false) {
    const token = ++this.token;
    this.screen.innerHTML = this.render();
    for (const c of this.chapters) c.classList.remove("is-on", "is-done");
    this.play(token, instant);
  }

  stop() {
    this.token++;
  }

  async play(token, instant) {
    const f = this.context(token, instant);
    try {
      await this.script(f);
      for (const c of this.chapters) {
        c.classList.remove("is-on");
        c.classList.add("is-done");
      }
      if (!instant) {
        await f.wait(1600);
        this.start();
      }
    } catch (e) {
      if (e !== STOP) throw e;
    }
  }

  context(token, instant) {
    const film = this;
    const screen = this.screen;
    const $ = (s) => screen.querySelector(s);
    const $$ = (s) => [...screen.querySelectorAll(s)];
    const alive = () => {
      if (film.token !== token) throw STOP;
    };
    const wait = (ms) => (instant ? Promise.resolve().then(alive) : new Promise((r) => setTimeout(r, ms)).then(alive));
    const cursor = $("[data-cur]");
    let at = { x: 560, y: 720 };

    /** The point at (ax, ay) of an element, in screen coordinates. */
    const point = (el, ax = 0.5, ay = 0.5) => {
      const r = el.getBoundingClientRect();
      const s = screen.getBoundingClientRect();
      const k = s.width / W || 1;
      return { x: (r.left - s.left + r.width * ax) / k, y: (r.top - s.top + r.height * ay) / k };
    };
    const move = async (el, anchor = {}, ms) => {
      const p = point(el, anchor.x ?? 0.5, anchor.y ?? 0.5);
      const d = Math.hypot(p.x - at.x, p.y - at.y);
      const dur = ms ?? Math.round(Math.min(950, 280 + d * 0.85));
      cursor.style.transitionDuration = instant ? "0ms" : `${dur}ms`;
      cursor.style.transform = `translate(${p.x}px, ${p.y}px)`;
      at = p;
      await wait(dur + 40);
    };
    const press = async () => {
      cursor.classList.add("press");
      if (!instant) {
        const ring = document.createElement("span");
        ring.className = "ripple";
        ring.style.left = `${at.x}px`;
        ring.style.top = `${at.y}px`;
        screen.append(ring);
        setTimeout(() => ring.remove(), 600);
      }
      await wait(150);
      cursor.classList.remove("press");
      await wait(110);
    };
    const click = async (el, anchor) => {
      await move(el, anchor);
      el.classList.add("hit");
      await press();
      setTimeout(() => el.classList.remove("hit"), 260);
    };
    const drag = async (from, to, label) => {
      await move(from);
      from.classList.add("grab");
      cursor.classList.add("press");
      cursor.querySelector(".ghost").textContent = label;
      cursor.classList.add("drag");
      await wait(200);
      await move(to, { x: 0.3, y: 0.5 }, 1000);
      cursor.classList.remove("drag", "press");
      from.classList.remove("grab");
      await wait(120);
    };
    const type = async (el, text, cps = 30) => {
      if (instant) {
        el.textContent += text;
        return alive();
      }
      for (const ch of text) {
        el.textContent += ch;
        await wait((1000 / cps) * (0.6 + Math.random() * 0.8));
      }
    };
    const show = (el) => {
      el.hidden = false;
      void el.offsetWidth;
      el.classList.add("on");
    };
    const toast = (text) => {
      const t = $("[data-toast]");
      t.querySelector("span").textContent = text;
      t.classList.add("on");
      setTimeout(() => film.token === token && t.classList.remove("on"), instant ? 0 : 2400);
    };
    const chapter = (i, ms) => {
      film.chapters.forEach((c, j) => {
        c.classList.remove("is-on");
        c.classList.toggle("is-done", j < i);
      });
      const c = film.chapters[i];
      if (!c) return;
      c.style.setProperty("--dur", `${ms}ms`);
      void c.offsetWidth;
      c.classList.add("is-on");
    };
    /** Run: busy button, then the result slides up row by row. */
    const run = async () => {
      const button = $('[data-btn="run"]');
      await click(button);
      button.classList.add("busy");
      await wait(750);
      button.classList.remove("busy");
      $("[data-res]").classList.add("open");
      await wait(250);
      for (const row of $$("[data-row]")) {
        row.classList.add("on");
        await wait(110);
      }
    };
    /** Report: open the dialog, let the film adjust it, generate, show the files. */
    const report = async (adjust) => {
      await click($('[data-btn="report"]'));
      $("[data-dlg-wrap]").classList.add("on");
      await wait(700);
      await adjust();
      await click($("[data-gen]"));
      $("[data-dlg]").classList.add("busy");
      await wait(1700);
      $("[data-dlg]").classList.remove("busy");
      $("[data-dlg]").classList.add("done");
      await wait(500);
      toast("Saved to Reports, with its query and filters");
      await move($("[data-dlg] .file .b--p"));
      await wait(1100);
      $("[data-dlg-wrap]").classList.remove("on");
      await wait(600);
    };

    return { $, $$, wait, move, press, click, drag, type, show, toast, chapter, run, report };
  }
}

const films = [];
for (const root of document.querySelectorAll(".film")) {
  const kind = root.querySelector(".stage")?.dataset.film;
  if (kind === "builder") films.push(new Film(root, renderBuilder, playBuilder));
  if (kind === "sql") films.push(new Film(root, renderSql, playSql));
}

if (reducedMotion || !("IntersectionObserver" in window)) {
  for (const film of films) film.start(true);
} else {
  // Start once at least half the film is on screen (or it fills most of a short screen),
  // keep playing while any of it shows, and start again from the top when scrolled back to.
  const watcher = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        const film = films.find((x) => x.root === entry.target);
        if (!film) continue;
        const seen = entry.intersectionRatio >= 0.5 || entry.intersectionRect.height >= window.innerHeight * 0.6;
        if (seen && !film.playing) {
          film.playing = true;
          film.start();
        } else if (!entry.isIntersecting && film.playing) {
          film.playing = false;
          film.stop();
        }
      }
    },
    { threshold: [0, 0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.8, 1] },
  );
  for (const film of films) {
    // A still frame until the film plays.
    film.screen.innerHTML = film.render();
    watcher.observe(film.root);
  }
  document.addEventListener("visibilitychange", () => {
    for (const film of films) {
      if (document.hidden) film.stop();
      else if (film.playing) film.start();
    }
  });
}

/* ==========================================================================================
 * Page
 * ======================================================================================== */

for (const link of document.querySelectorAll("[data-download]")) {
  if (DOWNLOAD_URL) {
    link.href = DOWNLOAD_URL;
    link.rel = "noopener";
  } else {
    link.addEventListener("click", () => {
      const note = document.getElementById("download-note");
      if (note) note.hidden = false;
    });
  }
}

const nav = document.getElementById("nav");
const onScroll = () => nav.classList.toggle("is-stuck", window.scrollY > 8);
onScroll();
window.addEventListener("scroll", onScroll, { passive: true });

/* Mobile menu: a panel that slides in from the right over a dimmed page. */
const toggle = document.getElementById("nav-toggle");
const links = document.getElementById("nav-links");
const mobileMenu = window.matchMedia("(max-width: 720px)");

function setMenu(open) {
  links.classList.toggle("is-open", open);
  nav.classList.toggle("is-menu-open", open);
  document.documentElement.classList.toggle("menu-open", open);
  toggle.setAttribute("aria-expanded", String(open));
  if (open) links.querySelector("[data-menu-close]")?.focus();
}
toggle.addEventListener("click", () => setMenu(!links.classList.contains("is-open")));
for (const el of document.querySelectorAll("[data-menu-close]")) {
  el.addEventListener("click", () => {
    setMenu(false);
    toggle.focus();
  });
}
links.addEventListener("click", (e) => {
  if (e.target.closest("a")) setMenu(false);
});
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && links.classList.contains("is-open")) {
    setMenu(false);
    toggle.focus();
  }
});
// Leaving the mobile layout (rotating, resizing) closes the panel.
mobileMenu.addEventListener("change", (e) => {
  if (!e.matches) setMenu(false);
});

/* Highlights the nav link of the section on screen. */
const sectionLinks = new Map(
  [...links.querySelectorAll(':scope > a[href^="#"]')].map((a) => [a.getAttribute("href").slice(1), a]),
);
const spy = new IntersectionObserver(
  (entries) => {
    for (const entry of entries) {
      if (!entry.isIntersecting) continue;
      for (const a of sectionLinks.values()) a.classList.remove("is-active");
      sectionLinks.get(entry.target.id)?.classList.add("is-active");
    }
  },
  { rootMargin: "-45% 0px -50% 0px" },
);
for (const id of sectionLinks.keys()) {
  const section = document.getElementById(id);
  if (section) spy.observe(section);
}

/* Items that share a parent come in one after another. */
for (const parent of document.querySelectorAll(".specs")) {
  [...parent.children].forEach((child, i) => child.style.setProperty("--d", String(i)));
}

const number = new Intl.NumberFormat("en-US");
/** Counts a number up to its `data-count` value. The final text is already in the HTML. */
function countUp(el) {
  const target = Number(el.dataset.count);
  if (reducedMotion || !Number.isFinite(target)) return;
  const start = performance.now();
  const tick = (now) => {
    const t = Math.min(1, (now - start) / 1400);
    el.textContent = number.format(Math.round(target * (1 - Math.pow(1 - t, 4))));
    if (t < 1) requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}

const revealer = new IntersectionObserver(
  (entries) => {
    for (const entry of entries) {
      if (!entry.isIntersecting) continue;
      entry.target.classList.add("is-in");
      entry.target.querySelectorAll("[data-count]").forEach(countUp);
      revealer.unobserve(entry.target);
    }
  },
  { threshold: 0.12, rootMargin: "0px 0px -6% 0px" },
);

// The hero comes in as the page loads; everything else as it scrolls into view.
for (const el of document.querySelectorAll(".reveal")) {
  if (el.closest(".hero")) requestAnimationFrame(() => el.classList.add("is-in"));
  else revealer.observe(el);
}

/*
 * FAQ: answers slide open and closed (the browser's <details> only snaps), and opening one
 * closes the one that was open. Without animation support the plain <details> behaviour stays.
 */
const faqs = [...document.querySelectorAll(".faq details")];
const sliding = new WeakMap();

/** Animates an answer open or closed from wherever it is now, even mid-animation. */
function slide(item, open) {
  const summary = item.querySelector("summary");
  const from = item.getBoundingClientRect().height;
  sliding.get(item)?.cancel();
  item.classList.toggle("is-closing", !open);
  if (open) item.open = true;
  const border = item.offsetHeight - item.clientHeight;
  const to = open ? item.offsetHeight : summary.offsetHeight + border;
  item.style.overflow = "hidden";
  const animation = item.animate(
    { height: [`${from}px`, `${to}px`] },
    { duration: open ? 420 : 340, easing: "cubic-bezier(0.22, 1, 0.36, 1)" },
  );
  sliding.set(item, animation);
  animation.onfinish = () => {
    sliding.delete(item);
    item.style.overflow = "";
    if (!open) {
      item.open = false;
      item.classList.remove("is-closing");
    }
  };
}

if (!reducedMotion && "animate" in Element.prototype) {
  for (const item of faqs) {
    item.querySelector("summary").addEventListener("click", (e) => {
      e.preventDefault();
      const opening = !item.open || item.classList.contains("is-closing");
      if (opening) {
        for (const other of faqs) {
          if (other !== item && other.open && !other.classList.contains("is-closing")) slide(other, false);
        }
      }
      slide(item, opening);
    });
  }
} else {
  for (const item of faqs) {
    item.addEventListener("toggle", () => {
      if (item.open) for (const other of faqs) if (other !== item) other.open = false;
    });
  }
}

/* Legal pages: the contents list marks the section being read. */
const tocLinks = [...document.querySelectorAll(".legal__toc a")];
if (tocLinks.length) {
  const byId = new Map(tocLinks.map((a) => [a.getAttribute("href").slice(1), a]));
  const reading = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        for (const a of tocLinks) a.classList.remove("is-current");
        byId.get(entry.target.id)?.classList.add("is-current");
      }
    },
    { rootMargin: "-20% 0px -70% 0px" },
  );
  for (const id of byId.keys()) {
    const section = document.getElementById(id);
    if (section) reading.observe(section);
  }
  // Short last sections never reach the reading line: at the end of the page, mark the last.
  window.addEventListener(
    "scroll",
    () => {
      if (window.innerHeight + window.scrollY < document.documentElement.scrollHeight - 4) return;
      for (const a of tocLinks) a.classList.remove("is-current");
      tocLinks[tocLinks.length - 1].classList.add("is-current");
    },
    { passive: true },
  );
}

for (const el of document.querySelectorAll("[data-year]")) el.textContent = String(new Date().getFullYear());
