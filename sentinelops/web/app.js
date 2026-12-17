// Operator console. All server text goes in as text nodes, never as HTML.

const $ = (id) => document.getElementById(id);

function h(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, value);
  node.append(...children.flat().filter((c) => c !== null && c !== undefined));
  return node;
}

function svg(tag, attrs = {}, ...children) {
  const node = document.createElementNS("http://www.w3.org/2000/svg", tag);
  for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, value);
  node.append(...children);
  return node;
}

const table = (head, rows, rowClass = () => "") =>
  h("table", {},
    h("thead", {}, h("tr", {}, head.map((t) => h("th", { scope: "col" }, t)))),
    h("tbody", {}, rows.map((r, i) => h("tr", { class: rowClass(i) }, r.map((c) => h("td", {}, c))))));

const status = (level, text) => h("span", { class: `status ${level}` }, text);
const clock = (ts) => ts.slice(11, 19);
const time = (ts) => h("time", {}, clock(ts));
const badge = (kind, text) => h("span", { class: `badge ${kind}` }, text);
const fixed = (v, digits = 3) => (v === null || v === undefined ? "-" : Number(v).toFixed(digits));
const words = (text) => text.replaceAll("_", " ");
const sentence = (text) => words(text).replace(/^./, (c) => c.toUpperCase());
const profileName = (p) => (p === "hard" ? "noisy" : p);
const OPEN_RUNS = ["running", "pending_approval", "approved"];

const percent = (v) => `${(v * 100).toFixed(1)}%`;
const METRICS = {
  latency_p99_ms: { label: "p99 latency (ms)", show: (v) => `${Math.round(v)} ms` },
  error_rate: { label: "Error rate (%)", ratio: true, show: percent },
  thread_pool_utilization: { label: "Thread pool in use (%)", ratio: true, show: percent },
  heap_used_ratio: { label: "Heap used (%)", ratio: true, show: percent },
  request_rate_rps: { label: "Request rate (req/s)", show: (v) => `${Math.round(v)} req/s` },
};

async function api(path, body) {
  const response = await fetch(path, body === undefined ? {} : {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: body === null ? undefined : JSON.stringify(body),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const detail = typeof data.detail === "string" ? data.detail : response.statusText;
    throw new Error(`${response.status}: ${detail}`);
  }
  return data;
}

function say(text, failed = false) {
  $("message").textContent = text;
  $("message").className = failed ? "status fail" : "";
}
const report = (promise) => promise.catch((error) => say(error.message, true));

// --- state of the selected incident ---

let current = null; // { incident, metrics, logs, anomalies }
let shown = { run: "", audit: -1 };
let timer = null;

// --- telemetry strips, one shared time axis ---

const L = 48, R = 8; // same gutters on every strip, so one x means one instant
let strips = []; // { line, out, values, show }
let width = 320;
let cursor = null;

const x = (i) => L + (i / Math.max(current.anomalies.times.length - 1, 1)) * (width - L - R);
const indexAt = (ts) => current.anomalies.times.findIndex((t) => t >= ts);

function niceCeil(value) {
  const unit = 10 ** Math.floor(Math.log10(value || 1));
  return [1, 2, 2.5, 5, 10].map((m) => m * unit).find((top) => top >= value);
}

function strip({ label, values, show, height, ticks, scale, upto, implicated, threshold }) {
  const T = 6, B = 4;
  const y = (v) => T + (1 - scale(v)) * (height - T - B);
  const root = svg("svg", { viewBox: `0 0 ${width} ${height}`, role: "img", "aria-label": `${label} over time` });
  const { windows } = current.anomalies;
  for (const w of windows) {
    const from = indexAt(w.start);
    if (from < 0 || from >= upto) continue;
    const to = Math.min(indexAt(w.end), upto - 1);
    root.append(svg("rect", { class: "window", x: x(from), y: T, width: Math.max(x(to) - x(from), 2), height: height - T - B }));
  }
  for (const [value, text] of ticks) {
    const tick = svg("text", { x: L - 6, y: y(value) + 4, "text-anchor": "end" });
    tick.textContent = text;
    root.append(svg("line", { class: "grid", x1: L, x2: width - R, y1: y(value), y2: y(value) }), tick);
  }
  if (threshold) {
    const note = svg("text", { x: L + 4, y: y(threshold) - 4 });
    note.textContent = "threshold";
    root.append(svg("line", { class: "threshold", x1: L, x2: width - R, y1: y(threshold), y2: y(threshold) }), note);
  }
  // Where the detector first fired. This is not the simulator's true onset, which stays hidden.
  const onset = windows.length ? indexAt(windows[0].start) : -1;
  if (onset >= 0 && onset < upto) {
    root.append(svg("line", { class: "onset", x1: x(onset), x2: x(onset), y1: T, y2: height - B }));
    if (threshold) {
      const note = svg("text", { class: "onset-label", x: x(onset) - 4, y: T + 8, "text-anchor": "end" });
      note.textContent = `detected ${clock(windows[0].start)}`;
      root.append(note);
    }
  }
  // Filled line; from the first detection on it turns to the state colour. Same source and limit as the shading.
  const trace = (from, to, hot) => {
    const points = values.slice(from, to + 1).map((v, i) => `${x(from + i)},${y(v)}`).join(" ");
    root.append(svg("polygon", { class: `area${hot}`, points: `${x(from)},${height - B} ${points} ${x(to)},${height - B}` }),
      svg("polyline", { class: `series${hot}`, points, pathLength: 1 }));
  };
  const turn = implicated !== false && onset >= 0 && onset < upto ? onset : upto - 1;
  trace(0, turn, "");
  if (turn < upto - 1) trace(turn, upto - 1, " hot");
  const dot = svg("circle", { r: 3.5 });
  const out = h("output", {}, show(values[upto - 1]));
  const place = (i) => {
    out.classList.toggle("hot", turn < upto - 1 && i >= turn);
    dot.setAttribute("cx", x(i));
    dot.setAttribute("cy", y(values[i]));
    dot.setAttribute("class", turn < upto - 1 && i >= turn ? "dot hot" : "dot");
  };
  place(upto - 1);
  root.append(dot);
  const line = svg("line", { class: "cross", y1: T, y2: height - B, visibility: "hidden" });
  root.append(line);
  strips.push({ line, out, values, show, place });
  return h("figure", { class: implicated ? "strip implicated" : "strip" },
    h("figcaption", {}, h("span", {}, label), out), root);
}

function series() {
  const byName = {};
  for (const m of current.metrics) (byName[m.name] ??= []).push(m.value);
  return byName;
}

function setCursor(i) {
  const upto = +$("scrub").value;
  cursor = i === null ? null : Math.max(0, Math.min(upto - 1, i));
  const at = cursor ?? upto - 1;
  for (const s of strips) {
    s.line.setAttribute("x1", x(at));
    s.line.setAttribute("x2", x(at));
    s.line.setAttribute("visibility", cursor === null ? "hidden" : "visible");
    s.out.textContent = s.show(s.values[at]);
    s.place(at);
  }
  $("clock").textContent = `${clock(current.anomalies.times[at])} UTC`;
  markLogs(current.anomalies.times[at]);
}

/** Keep the log stream on the instant the cursor points at; with no cursor, on the newest line. */
function markLogs(ts) {
  // Leaving the charts keeps the moment, so the operator can go and read it.
  if (cursor === null) return;
  let hit = null;
  for (const row of $("logs").children) {
    row.classList.toggle("at", row.dataset.ts === ts);
    if (row.dataset.ts <= ts) hit = row;
  }
  $("logs").scrollTop = hit ? hit.offsetTop - $("logs").clientHeight / 2 : $("logs").scrollHeight;
}

function timeAxis(times) {
  const root = svg("svg", { viewBox: `0 0 ${width} 16`, "aria-hidden": "true" });
  times.forEach((ts, i) => {
    if (ts.slice(17, 19) !== "00" || +ts.slice(14, 16) % 5) return;
    const tick = svg("text", { x: x(i), y: 12, "text-anchor": i ? "middle" : "start" });
    tick.textContent = ts.slice(11, 16);
    root.append(tick);
  });
  return root;
}

function drawTelemetry() {
  const { anomalies, logs } = current;
  const { times, scores, windows } = anomalies;
  const upto = +$("scrub").value;
  const now = times[upto - 1];
  width = Math.max(280, $("strips").clientWidth);
  strips = [];

  // Log scale: the peak is hundreds of times the threshold, and the baseline must stay readable.
  const floor = 0.1;
  const decades = Math.max(1, Math.ceil(Math.log10(Math.max(...scores, 1))));
  $("score-chart").replaceChildren(strip({
    label: "Anomaly score (x threshold, log scale)", values: scores, show: (v) => `${fixed(v, 1)}x`,
    height: 184, upto, threshold: 1,
    ticks: Array.from({ length: decades + 2 }, (_, i) => [10 ** (i - 1), `${10 ** (i - 1)}x`]),
    scale: (v) => Math.log10(Math.max(v, floor) / floor) / (decades + 1),
  }));

  // Signals the detector named come first, in its order.
  const all = series();
  const named = (windows[0]?.signals ?? []).filter((name) => name in all);
  const order = [...named, ...Object.keys(all).filter((name) => !named.includes(name))];
  $("charts").replaceChildren(...order.map((name) => {
    const meta = METRICS[name] ?? { label: name, show: fixed };
    const values = all[name];
    const peak = niceCeil(Math.max(...values) || 1);
    const top = meta.ratio ? Math.min(1, peak) : peak;
    const tick = (v) => [v, meta.ratio ? `${+(v * 100).toPrecision(2)}%` : `${+v.toPrecision(3)}`];
    // Not before the detector has said so, or a replay would give it away.
    const implicated = named.includes(name) && windows[0].start <= now;
    // Signals the detector did not name stay small, so the eye goes to the ones it did.
    const quiet = named.length > 0 && !named.includes(name);
    return strip({
      label: meta.label, values, show: meta.show, height: quiet ? 48 : 80, upto, implicated,
      ticks: (quiet ? [0, top] : [0, top / 2, top]).map(tick), scale: (v) => Math.min(v, top) / top,
    });
  }));
  $("axis").replaceChildren(timeAxis(times));
  setCursor(null);

  const seen = windows.filter((w) => w.start <= now);
  $("windows").textContent = seen.length
    ? seen.map((w) => `Detected ${clock(w.start)}, last flagged ${clock(w.end)}, peak ${fixed(w.score, 1)}x threshold`).join(" | ")
    : "No anomaly window yet";
  const flagged = new Set(seen.flatMap((w) => w.signals));
  const bad = logs.filter((l) => l.ts <= now && l.level !== "INFO").length;
  $("stats").replaceChildren(...[
    ["Detected at", seen.length ? clock(seen[0].start) : "Not yet"],
    ["Peak score", seen.length ? `${fixed(Math.max(...seen.map((w) => w.score)), 1)}x` : "-"],
    ["Signals implicated", String(flagged.size)],
    ["Warnings and errors", String(bad)],
  ].map(([name, value], i) => h("div", i < 2 && seen.length ? { class: "flag" } : {}, h("dt", {}, name), h("dd", {}, value))));
  const visible = logs.filter((l) => l.ts <= now && (!$("problems").checked || l.level !== "INFO"));
  $("logs").replaceChildren(...visible.map((l) =>
    h("div", { class: l.level, "data-ts": l.ts }, time(l.ts), h("b", {}, l.level), h("span", {}, l.message))));
  $("logs").scrollTop = $("logs").scrollHeight;
}

function drawMetricTable() {
  const columns = Object.entries(series());
  $("metric-table").replaceChildren(table(
    ["time", ...columns.map(([name]) => METRICS[name]?.label ?? name)],
    current.anomalies.times.map((t, i) => [time(t), ...columns.map(([name, values]) => (METRICS[name]?.show ?? fixed)(values[i]))])));
}

function stopReplay() {
  clearInterval(timer);
  timer = null;
  $("play").textContent = "Replay";
}

$("play").addEventListener("click", () => {
  if (timer) return stopReplay();
  const scrub = $("scrub");
  if (scrub.value === scrub.max) scrub.value = 1;
  $("play").textContent = "Pause";
  timer = setInterval(() => {
    scrub.value = +scrub.value + 1;
    drawTelemetry();
    if (scrub.value === scrub.max) stopReplay();
  }, 150);
});
$("scrub").addEventListener("input", () => { stopReplay(); drawTelemetry(); });
$("problems").addEventListener("change", drawTelemetry);
window.addEventListener("resize", () => { if (current) drawTelemetry(); });

$("strips").addEventListener("pointermove", (event) => {
  const box = $("strips").getBoundingClientRect();
  const px = ((event.clientX - box.left) / box.width) * width;
  setCursor(Math.round(((px - L) / (width - L - R)) * (current.anomalies.times.length - 1)));
});
$("strips").addEventListener("pointerleave", () => setCursor(null));
$("strips").addEventListener("blur", () => setCursor(null));
$("strips").addEventListener("keydown", (event) => {
  const step = { ArrowLeft: -1, ArrowRight: 1 }[event.key];
  if (!step) return;
  event.preventDefault();
  setCursor((cursor ?? +$("scrub").value - 1) + step);
});

// --- decision column ---

/** The plan seal: where this plan is in its life, stamped with the start of its hash. */
function seal(run) {
  if (!run.approval) return null;
  const path = {
    pending_approval: ["pending"],
    approved: ["pending", "approved"],
    executed: ["pending", "approved", "executed"],
    rejected: ["pending", "rejected"],
    failed: ["pending", "approved", "failed"],
  }[run.status] ?? ["pending"];
  const ahead = { pending_approval: ["approved", "executed"], approved: ["executed"] }[run.status] ?? [];
  return h("ol", { class: "seal", "aria-label": "Plan state" },
    path.map((s, i) => h("li", i === path.length - 1
      ? { class: `current ${s}`, "aria-current": "step" }
      : { class: `done ${s}` }, s)),
    ahead.map((s) => h("li", { class: s }, s)),
    h("li", { class: "stamp", title: "First 8 characters of the plan hash" }, run.approval.plan_hash.slice(0, 8)));
}

const args = (values) => Object.entries(values).map(([k, v]) => `${k}=${v}`).join(" ");

/** What the detector saw, as numbers rather than the sentence the reasoner builds from them. */
function evidence(run) {
  if (!run.signals.length) return [];
  const show = (name) => METRICS[name]?.show ?? ((v) => `${v} ${v === 1 ? "line" : "lines"}`);
  return [h("h3", {}, "Evidence"),
    table(["signal", "typical", "peak"], run.signals.map((s) => [
      METRICS[s.signal]?.label.replace(/ \(.*\)/, "") ?? sentence(s.signal),
      h("span", { class: "mono" }, show(s.signal)(s.typical)),
      h("span", { class: "mono" }, show(s.signal)(s.peak))]))];
}

/** The run as the audit log tells it: graph nodes, each with the tools it called. */
function rail(run, audit) {
  const calls = [...run.tool_calls]; // same order as their audit rows
  const items = [];
  let node = null;
  for (const t of audit.filter((a) => a.details.run_id === run.id)) {
    if (t.action.startsWith("node:")) {
      node = h("ul", {});
      items.push(h("li", { class: "node" }, h("div", {}, h("b", {}, t.action.slice(5)), time(t.ts)), node));
    } else if (t.action.startsWith("tool:")) {
      const c = calls.shift();
      if (!c) continue;
      const line = h("li", { class: `call ${c.permission}` },
        h("span", { class: "chip" }, c.permission), ` ${words(c.tool)} `,
        h("span", { class: "muted" }, `${args(c.arguments)} ${c.outcome} ${c.detail}`.trim()));
      if (c.permission === "write") items.push(h("ul", {}, line));
      else node?.append(line);
    } else {
      const person = t.actor.startsWith("human:");
      items.push(h("li", { class: person ? "event person" : "event" },
        h("div", {}, h("span", {}, `${person ? t.actor.slice(6) : ""} ${words(t.action.replace(":", " "))}`.trim()), time(t.ts))));
    }
  }
  return h("ol", { class: "rail" }, items);
}

const meter = (ratio, kind = "") => svg("svg", { class: `meter ${kind}`, viewBox: "0 0 100 4", preserveAspectRatio: "none", "aria-hidden": "true" },
  svg("rect", { width: 100, height: 4 }), svg("rect", { class: "fill", width: Math.max(0, Math.min(1, ratio || 0)) * 100, height: 4 }));

/** Why, in one line, above the plan: nobody should approve without having read it. */
function why(run) {
  if (!run.finding) return null;
  const { root_cause: claim, confidence, reasoner } = run.finding;
  // shortcut: cut at the first " (", which fits the rules reasoner; the full claim is under "Full claim".
  const cut = claim.indexOf(" (");
  return h("div", { class: "why" },
    h("p", { class: "claim" }, cut > 0 ? claim.slice(0, cut) : claim),
    meter(confidence),
    h("p", { class: "muted" }, `Confidence ${fixed(confidence, 2)}, by ${reasoner}`));
}

const ICONS = {
  pending_approval: "M12 7v5l3 2", approved: "M7 12l3 3 7-7", executed: "M7 12l3 3 7-7",
  rejected: "M8 8l8 8M16 8l-8 8", failed: "M12 7v6M12 17v.01",
};
const icon = (state) => svg("svg", { class: "state-icon", viewBox: "0 0 24 24", "aria-hidden": "true" },
  svg("circle", { cx: 12, cy: 12, r: 10 }), svg("path", { d: ICONS[state] ?? "M12 11v6M12 7v.01" }));

function drawTrace(run, audit) {
  const out = evidence(run);
  if (run.finding) {
    out.push(h("details", {}, h("summary", {}, "Full claim"),
      h("p", { class: "mono" }, run.finding.root_cause), h("p", { class: "muted mono" }, run.id)));
  }
  if (run.plan) {
    out.push(h("details", {}, h("summary", {}, "Runbook steps"),
      h("ol", {}, run.plan.runbook_steps.map((s, i) => h("li", {}, `${i + 1}. ${s}`)))));
  }
  if (run.candidates.length) {
    out.push(h("details", {}, h("summary", {}, `Matched runbooks: ${run.candidates.length}`),
      table(["runbook", "score", "signals"],
        run.candidates.map((m) => [m.title, fixed(m.score), m.matched_signals.map(words).join(", ")]))));
  }
  // Open where there is a column for it; on narrow screens it would bury the telemetry.
  out.push(h("details", matchMedia("(min-width: 960px)").matches ? { open: "" } : {},
    h("summary", {}, `Agent trace: ${run.steps_taken} graph steps, ${run.tool_calls.length} tool calls`),
    rail(run, audit)));
  return out;
}

function drawRun(run, audit) {
  const card = $("detail").querySelector(".decision");
  const next = run?.status ?? "none";
  // Entrance only when the state really changed, never on a repeat redraw.
  card.classList.toggle("enter", card.dataset.state !== next);
  card.dataset.state = next;
  $("gate").hidden = run?.status !== "pending_approval";
  $("resume").hidden = run?.status !== "approved";
  $("reveal").hidden = !run || OPEN_RUNS.includes(run.status);
  const blocked = current.incident.status !== "open" || OPEN_RUNS.includes(run?.status);
  $("triage").disabled = $("triage").hidden = blocked;
  $("gate-hash").textContent = run?.approval?.plan_hash ?? "";
  if (!run) {
    $("trace").replaceChildren();
    return $("run").replaceChildren(h("p", { class: "muted" },
      "No triage run yet. Triage only reads; nothing changes until you approve a plan."));
  }

  const out = [
    seal(run),
    h("div", { class: "verdict" }, icon(run.status),
      h("p", {}, h("b", {}, sentence(run.status)), run.reason ? `: ${run.reason}` : "")),
    why(run),
  ];
  if (run.plan) {
    out.push(h("h3", {}, "Plan (simulated actions)"),
      h("ol", { class: "actions-list" }, run.plan.actions.map((a) =>
        h("li", {}, `${words(a.tool)} on ${a.service}${a.replicas ? ` (+${a.replicas} replicas)` : ""}`))),
      );
    // While a decision is pending the hash sits beside the buttons instead.
    if (run.status !== "pending_approval") {
      out.push(h("h3", {}, "Plan hash"), h("span", { class: "hash" }, run.approval.plan_hash));
    }
    if (run.approval.approver) {
      out.push(h("p", {}, `${sentence(run.approval.status)} by ${run.approval.approver}`,
        run.approval.comment ? `: ${run.approval.comment}` : ""));
    }
  }
  $("run").replaceChildren(...out.filter(Boolean));
  $("trace").replaceChildren(...drawTrace(run, audit));
}

function auditRow(t) {
  const { run_id: runId, plan_hash: hash, ...rest } = t.details;
  const detail = Object.entries(rest).filter(([, v]) => v !== "").map(([k, v]) => `${k}=${v}`).join(" ");
  // Only the decision row records a plan hash, so only it carries the seal.
  const chip = hash ? h("span", { class: `chip ${rest.decision}`, title: hash }, `${rest.decision} ${String(hash).slice(0, 8)}`) : "";
  return [time(t.ts), t.actor, t.action, chip,
    h("span", { title: runId ? `run ${runId}` : "" }, detail)];
}

async function refresh() {
  if (!current) return;
  const { id, correlation_id: cid } = current.incident;
  const [incident, runs, audit] = await Promise.all([
    api(`/incidents/${id}`),
    api(`/triage?correlation_id=${cid}`),
    api(`/audit?correlation_id=${cid}&limit=10000`),
  ]);
  if (current?.incident.id !== id) return; // the operator moved on
  const statusChanged = incident.status !== current.incident.status;
  current.incident = incident;
  const run = runs.filter((r) => r.incident_id === id).at(-1);
  current.run = run;
  $("subtitle").replaceChildren(
    badge(incident.severity, incident.severity.toUpperCase()), badge(incident.status, incident.status), h("span", {}, incident.service),
    h("span", {}, `${profileName(current.anomalies.profile)} telemetry`), h("span", { class: "mono" }, incident.id));
  // Redraw only on change, so polling does not steal focus or close open details.
  const signature = JSON.stringify([run ?? null, incident.status]);
  if (signature !== shown.run) drawRun(run, audit);
  if (audit.length !== shown.audit) {
    const newest = [...audit].reverse();
    $("audit").replaceChildren(table(["time", "actor", "action", "plan", "details"], newest.map(auditRow),
      (i) => (newest[i].actor.startsWith("human:") ? "person" : "")));
  }
  shown = { run: signature, audit: audit.length };
  if (statusChanged) await listIncidents();
}

async function select(incident) {
  stopReplay();
  const cid = incident.correlation_id;
  const [metrics, logs, anomalies] = await Promise.all([
    api(`/metrics?correlation_id=${cid}&limit=10000`),
    api(`/logs?correlation_id=${cid}&limit=10000`),
    api(`/incidents/${incident.id}/anomalies`),
  ]);
  current = { incident, metrics, logs, anomalies };
  shown = { run: "", audit: -1 };
  $("title").textContent = incident.title;
  $("scrub").max = anomalies.times.length;
  $("scrub").value = anomalies.times.length;
  $("answer").replaceChildren();
  $("comment").value = "";
  $("detail").hidden = false;
  $("empty").hidden = true;
  drawTelemetry();
  $("strips").classList.add("draw");
  setTimeout(() => $("strips").classList.remove("draw"), 800);
  drawMetricTable();
  await refresh();
  await listIncidents();
}

async function listIncidents() {
  const [incidents, runs] = await Promise.all([api("/incidents"), api("/triage?limit=10000")]);
  const open = new Map(runs.filter((r) => OPEN_RUNS.includes(r.status)).map((r) => [r.incident_id, r.status]));
  const rank = (i) => (open.has(i.id) ? 0 : i.status === "open" ? 1 : 2);
  const queue = [...incidents].sort((a, b) => rank(a) - rank(b) || a.severity.localeCompare(b.severity));
  const state = (i) => ({ pending_approval: "Awaiting decision", approved: "Approved, not run" }[open.get(i.id)] ?? sentence(i.status));
  $("incidents").replaceChildren(...queue.map((i) => {
    const button = h("button", { type: "button", "aria-pressed": String(i.id === current?.incident.id) },
      h("span", { class: "meta" }, h("b", {}, i.service), badge(i.severity, i.severity.toUpperCase())),
      h("span", { class: "name" }, i.title),
      h("span", { class: "meta" }, h("span", { class: open.has(i.id) ? "waiting" : "" }, state(i)), h("span", { class: "mono" }, i.id.slice(4, 12))));
    button.addEventListener("click", () => { say(""); report(select(i)); });
    return h("li", {}, button);
  }));
  if (!queue.length) $("incidents").replaceChildren(h("li", { class: "muted" }, "Nothing yet"));
  $("waiting").textContent = open.size ? `${open.size} awaiting you` : "";
  return queue;
}

/** Run one operator action with every action button locked, then show the new state. */
async function act(work) {
  const buttons = document.querySelectorAll("#detail .decision button");
  buttons.forEach((b) => { b.disabled = true; });
  try {
    say(await work());
  } catch (error) {
    say(error.message, true);
  } finally {
    buttons.forEach((b) => { b.disabled = false; });
    shown.run = "";
    await report(refresh().then(listIncidents));
  }
}

/** A picture of each fault's shape. Decoration only: it is not the incident's data. */
function glyph(id) {
  const shape = {
    latency_saturation: "0,40 34,39 46,37 56,12 66,20 78,8 100,11",
    upstream_cascade: "0,42 42,41 54,34 66,18 80,10 100,8",
    memory_leak: "0,42 22,36 44,27 66,17 84,6 86,42 100,39",
  }[id] ?? "0,30 100,30";
  return svg("svg", { class: "glyph", viewBox: "0 0 100 48", preserveAspectRatio: "none", "aria-hidden": "true" },
    svg("line", { x1: 0, x2: 100, y1: 46, y2: 46, "vector-effect": "non-scaling-stroke" }),
    svg("polyline", { points: shape, "vector-effect": "non-scaling-stroke" }));
}

async function simulate(scenario) {
  const query = new URLSearchParams({ seed: $("seed").value, profile: $("profile").value });
  const incident = await api(`/simulate/${scenario}?${query}`, null);
  await select(incident);
  say("Incident ready. The same scenario, telemetry and seed give the same incident");
}

$("simulate").addEventListener("submit", (event) => {
  event.preventDefault();
  report(simulate($("scenario").value));
});

$("triage").addEventListener("click", () => act(async () => {
  const run = await api(`/incidents/${current.incident.id}/triage`, null);
  return `Triage finished: ${words(run.status)}`;
}));

// Deciding takes a click on a button. Enter in a text field does nothing.
$("gate").addEventListener("submit", (event) => event.preventDefault());

function decide(decision) {
  if (!$("gate").reportValidity()) return;
  const run = current.run;
  act(async () => {
    // The hash is the one on screen, so a plan that changed since is refused.
    await api(`/triage/${run.id}/decision`, {
      decision, approver: $("approver").value, comment: $("comment").value,
      plan_hash: run.approval.plan_hash,
    });
    if (decision === "rejected") return "Plan rejected. Nothing was executed";
    const done = await api(`/triage/${run.id}/resume`, null);
    return `Plan ${done.status}`;
  });
}

$("approve").addEventListener("click", () => decide("approved"));
$("reject").addEventListener("click", () => decide("rejected"));

$("resume").addEventListener("click", () => act(async () => {
  const done = await api(`/triage/${current.run.id}/resume`, null);
  return `Plan ${done.status}`;
}));

$("reveal").addEventListener("click", () => report((async () => {
  const answer = await api(`/incidents/${current.incident.id}/reveal`);
  const truth = answer.ground_truth;
  $("answer").replaceChildren(
    h("h3", {}, "Simulator answer"),
    h("p", {}, `${sentence(truth.scenario)}: ${truth.root_cause}`),
    h("p", { class: "muted" }, `True fault ${clock(truth.fault_start)} to ${clock(truth.fault_end)}, expected ${truth.runbook_id}`),
    h("ul", {}, answer.runs.map((r) => h("li", {}, h("span", { class: "mono" }, r.id), ` ${words(r.status)} `,
      r.runbook_correct ? status("ok", "right runbook") : status("fail", "no correct runbook")))));
})()));

// --- scorecard ---

async function drawGuards(target) {
  const checks = await api("/guardrails");
  target.replaceChildren(h("ul", { class: "checks" }, checks.map((c) =>
    h("li", { class: c.status }, status(c.status, c.status), h("b", {}, c.name), h("span", { class: "muted" }, c.detail)))));
}

function drawScores(card) {
  const rate = (hit, total) => `${hit}/${total} (${Math.round((100 * hit) / total)}%)`;
  const profiles = Object.entries(card.profiles);
  const outcome = (name, t, bad) => [name,
    status(t.right_action === t.fault_runs ? "ok" : "fail", rate(t.right_action, t.fault_runs)),
    status(t.healthy_plans ? bad : "ok", rate(t.healthy_plans, t.healthy_runs))];
  const tile = (label, t, bad) => h("div", {}, h("p", {}, label),
    h("b", {}, `${t.right_action}/${t.fault_runs}`), meter(t.right_action / t.fault_runs, t.right_action === t.fault_runs ? "good" : "bad"), h("p", {}, "faulty runs given the right first action"),
    status(t.healthy_plans ? bad : "ok", `${t.healthy_plans}/${t.healthy_runs} healthy runs given a plan`));
  const block = (title, body, extra = {}) => h("div", extra, h("h3", {}, title), body);
  $("results").replaceChildren(
    h("p", { class: "muted" }, `Seeds ${card.seeds[0]} to ${card.seeds[1] - 1}`),
    h("div", { class: "tiles" },
      profiles.map(([p, r]) => tile(`${sentence(profileName(p))}, matched baseline`, r.triage, "fail")),
      tile("Noisy, clean baseline (mismatch)", card.mismatched_baseline, "warn")),
    h("div", { class: "report" },
      block("Triage outcomes", table(["telemetry and baseline", "right first action on faulty runs", "healthy runs given a plan"], [
        ...profiles.map(([p, r]) => outcome(`${profileName(p)}, matched baseline`, r.triage, "fail")),
        outcome("noisy, clean baseline (mismatch)", card.mismatched_baseline, "warn"),
      ])),
      block("Runbook retrieval", table(["telemetry", "scenario", "top 1", "top 3", "top 1 without logs"],
        profiles.flatMap(([p, r]) => Object.entries(r.retrieval).map(([name, v]) => [profileName(p), words(name),
          fixed(v.top1, 2), fixed(v.top3, 2), fixed(v.top1_no_logs, 2)])))),
      block("Detection", table(["telemetry", "detector", "precision", "recall", "F1", "time to detect (s)", "missed", "false windows per healthy run"],
        profiles.flatMap(([p, r]) => Object.entries(r.detection).map(([name, d]) => [profileName(p), name,
          fixed(d.precision), fixed(d.recall), fixed(d.f1), fixed(d.mean_ttd_s, 1), d.missed_runs,
          fixed(d.false_windows_per_healthy_run, 2)]))), { class: "full" })));
}

$("evaluate").addEventListener("submit", (event) => {
  event.preventDefault();
  const button = $("evaluate").querySelector("button");
  button.disabled = true;
  $("results").textContent = "Running...";
  report(api(`/evaluation?seeds=${$("seeds").value}`)
    .then(drawScores)
    .catch((error) => { $("results").textContent = ""; throw error; })
    .finally(() => { button.disabled = false; }));
});

for (const [tab, view] of [["tab-console", "console"], ["tab-score", "score"]]) {
  $(tab).addEventListener("click", () => {
    for (const [t, v] of [["tab-console", "console"], ["tab-score", "score"]]) {
      $(t).setAttribute("aria-pressed", String(t === tab));
      $(v).hidden = v !== view;
    }
    say("");
    if (view === "score") report(drawGuards($("guards")));
    else if (current) drawTelemetry(); // widths are zero while hidden
  });
}

report((async () => {
  const options = await api("/scenarios");
  $("scenario").replaceChildren(...options.scenarios.map((s) => h("option", { value: s.id }, sentence(s.id))));
  $("profile").replaceChildren(...options.profiles.map((p) => h("option", { value: p }, profileName(p))));
  $("presets").replaceChildren(...options.scenarios.map((s) => {
    const button = h("button", { type: "button" }, glyph(s.id), h("b", {}, sentence(s.id)),
      h("span", { class: "muted mono" }, s.service), h("span", { class: "go" }, "Simulate this fault"));
    button.addEventListener("click", () => report(simulate(s.id)));
    return button;
  }));
  const [first] = await listIncidents();
  if (first) return select(first);
  await drawGuards($("empty-guards"));
})());

setInterval(() => report(refresh()), 3000);
