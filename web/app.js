// Mirage Studio front end. No build step: plain ES modules.
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

const FORM_PRESETS = {
  Pets: { animal: { enum: ["dog", "cat", "bird", "none"] }, how_many: { type: "integer", minimum: 0, maximum: 6 }, blanket_color: { type: "string" } },
  Street: { sign: { enum: ["stop", "yield", "speed limit", "none"] }, vehicles: { type: "integer", minimum: 0, maximum: 10 }, weather: { enum: ["sunny", "cloudy", "rain", "snow"] } },
  Room: { room: { enum: ["living room", "bedroom", "kitchen", "office", "classroom"] }, lights: { enum: ["on", "off"] }, people: { type: "integer", minimum: 0, maximum: 20 } },
  Sport: { sport: { enum: ["baseball", "tennis", "skiing", "soccer", "none"] }, players: { type: "integer", minimum: 0, maximum: 12 } },
  "Desk check": { messiness: { enum: ["tidy", "somewhat messy", "very messy"] }, mugs: { type: "integer", minimum: 0, maximum: 5 }, laptop: { enum: ["open", "closed", "none"] } },
};

const state = {
  lens: "explore",
  source: "image",
  tab: "scene",
  blob: null,
  sample: null,
  resp: null,
  rtt: null,
  busy: false,
  hidden: new Set(),
  hot: null,
  minScore: 0.3,
  layers: { masks: true, boxes: true, labels: true, text: true, relations: true },
  classroomForm: null,
  live: { on: false, stream: null, inflight: false, ms: [], people: [], stab: [], stamps: [], lastNames: null },
};

const el = {
  stage: $("#stage"), media: $("#media"), still: $("#still"), video: $("#video"), canvas: $("#overlay"),
  dropHint: $("#dropHint"), busy: $("#busy"), hud: $("#hud"), error: $("#error"),
  tabBody: $("#tabBody"), filmstrip: $("#filmstrip"), liveStrip: $("#liveStrip"),
};

// ---------- colours ----------
function hue(id) { return (id * 137.508 + 155) % 360; }
function color(id, a = 1) { return `hsla(${hue(id)}, 85%, 62%, ${a})`; }

// ---------- result helpers ----------
// The server decides who counts as a person (one synonym list, in classroom.py).
const personSet = () => new Set(state.resp?.people?.indices || []);
const isPersonAt = (i) => personSet().has(i);

function visibleObjects(result) {
  return (result?.objects || []).map((o, i) => ({ ...o, _i: i })).filter((o) => (o.score ?? 1) >= state.minScore && !state.hidden.has(o.id));
}
function groups(result) {
  const map = new Map();
  for (const o of result?.objects || []) {
    if (!map.has(o.id)) map.set(o.id, []);
    map.get(o.id).push(o);
  }
  return map;
}
function pieces(mask) {
  if (!Array.isArray(mask) || !mask.length) return [];
  return Array.isArray(mask[0]) ? mask : [mask];
}
function entityName(result, id) {
  const o = (result?.objects || []).find((x) => x.id === id) || (result?.regions || []).find((x) => x.id === id);
  return o ? o.name : `#${id}`;
}

// ---------- layout ----------
function mediaSize() {
  if (state.source === "camera") return [el.video.videoWidth, el.video.videoHeight];
  return [el.still.naturalWidth, el.still.naturalHeight];
}
function fitMedia() {
  const [w, h] = mediaSize();
  if (!w || !h) return;
  const r = el.stage.getBoundingClientRect();
  const s = Math.min((r.width - 32) / w, (r.height - 32) / h, 2.2);
  el.media.style.width = `${Math.round(w * s)}px`;
  el.media.style.height = `${Math.round(h * s)}px`;
  const dpr = window.devicePixelRatio || 1;
  el.canvas.width = Math.round(w * s * dpr);
  el.canvas.height = Math.round(h * s * dpr);
  draw();
}
new ResizeObserver(fitMedia).observe(el.stage);

// ---------- drawing ----------
function draw() {
  const ctx = el.canvas.getContext("2d");
  const dpr = window.devicePixelRatio || 1;
  const cw = el.canvas.width / dpr, ch = el.canvas.height / dpr;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, cw, ch);
  const result = state.resp?.result;
  if (!result) return;
  const sx = cw / 1000, sy = ch / 1000;
  const objs = visibleObjects(result);
  const classroom = state.lens === "classroom";
  const alphaFor = (o) => {
    if (state.hot != null) return o.id === state.hot ? 1 : 0.15;
    if (classroom) return isPersonAt(o._i) ? 1 : 0.12;
    return 1;
  };

  if (state.layers.masks) {
    for (const o of objs) {
      const a = alphaFor(o);
      for (const p of pieces(o.mask)) {
        if (p.length < 6) continue;
        ctx.beginPath();
        for (let i = 0; i < p.length; i += 2) ctx[i ? "lineTo" : "moveTo"](p[i] * sx, p[i + 1] * sy);
        ctx.closePath();
        ctx.fillStyle = color(o.id, 0.28 * a);
        ctx.fill();
        ctx.lineWidth = 1.5;
        ctx.strokeStyle = color(o.id, 0.85 * a);
        ctx.stroke();
      }
    }
  }
  if (state.layers.boxes) {
    for (const o of objs) {
      if (!o.bbox) continue;
      const [x1, y1, x2, y2] = o.bbox;
      ctx.lineWidth = state.hot === o.id ? 2.5 : 1.75;
      ctx.strokeStyle = color(o.id, alphaFor(o));
      roundRect(ctx, x1 * sx, y1 * sy, (x2 - x1) * sx, (y2 - y1) * sy, 4);
      ctx.stroke();
    }
  }
  if (state.layers.text) {
    ctx.setLineDash([5, 4]);
    for (const t of result.text || []) {
      if (!t.bbox) continue;
      const [x1, y1, x2, y2] = t.bbox;
      ctx.strokeStyle = "rgba(255,181,71,.95)";
      ctx.lineWidth = 1.5;
      ctx.strokeRect(x1 * sx, y1 * sy, (x2 - x1) * sx, (y2 - y1) * sy);
    }
    ctx.setLineDash([]);
    for (const t of result.text || []) {
      if (!t.bbox) continue;
      pill(ctx, `“${t.string}”`, t.bbox[0] * sx, t.bbox[3] * sy + 2, "rgba(255,181,71,.95)", "#1c1300", false);
    }
  }
  if (state.layers.relations && state.hot == null && !classroom) {
    const centers = new Map();
    for (const o of objs) {
      if (!o.bbox) continue;
      const c = centers.get(o.id) || { x: 0, y: 0, n: 0 };
      c.x += ((o.bbox[0] + o.bbox[2]) / 2) * sx; c.y += ((o.bbox[1] + o.bbox[3]) / 2) * sy; c.n++;
      centers.set(o.id, c);
    }
    for (const r of result.relations || []) {
      const a = centers.get(r.subject), b = centers.get(r.object);
      if (!a || !b || r.subject === r.object) continue;
      arrow(ctx, a.x / a.n, a.y / a.n, b.x / b.n, b.y / b.n, r.predicate);
    }
  }
  if (state.layers.labels) {
    let n = 0;
    for (const o of objs) {
      if (!o.bbox) continue;
      const a = alphaFor(o);
      if (a < 0.5) continue;
      const label = classroom && isPersonAt(o._i) ? `#${++n} ${o.name}` : o.name;
      const txt = o.score != null ? `${label} ${o.score.toFixed(2)}` : label;
      pill(ctx, txt, o.bbox[0] * sx, o.bbox[1] * sy, color(o.id, 1), "#0b0d12", true);
    }
  }
}
function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.roundRect ? ctx.roundRect(x, y, w, h, r) : ctx.rect(x, y, w, h);
}
function pill(ctx, text, x, y, bg, fg, above) {
  ctx.font = "600 11px 'Instrument Sans', system-ui, sans-serif";
  const w = ctx.measureText(text).width + 10, h = 17;
  const cw = el.canvas.width / (window.devicePixelRatio || 1);
  x = Math.max(0, Math.min(x, cw - w));
  y = above ? Math.max(0, y - h - 2) : y;
  ctx.fillStyle = bg;
  roundRect(ctx, x, y, w, h, 5);
  ctx.fill();
  ctx.fillStyle = fg;
  ctx.fillText(text, x + 5, y + 12.5);
}
function arrow(ctx, x1, y1, x2, y2, label) {
  const ang = Math.atan2(y2 - y1, x2 - x1);
  const pad = 10;
  x1 += Math.cos(ang) * pad; y1 += Math.sin(ang) * pad; x2 -= Math.cos(ang) * pad; y2 -= Math.sin(ang) * pad;
  ctx.strokeStyle = "rgba(255,255,255,.9)";
  ctx.fillStyle = "rgba(255,255,255,.9)";
  ctx.lineWidth = 1.5;
  ctx.setLineDash([3, 3]);
  ctx.beginPath(); ctx.moveTo(x1, y1); ctx.lineTo(x2, y2); ctx.stroke();
  ctx.setLineDash([]);
  ctx.beginPath();
  ctx.moveTo(x2, y2);
  ctx.lineTo(x2 - 8 * Math.cos(ang - 0.4), y2 - 8 * Math.sin(ang - 0.4));
  ctx.lineTo(x2 - 8 * Math.cos(ang + 0.4), y2 - 8 * Math.sin(ang + 0.4));
  ctx.closePath(); ctx.fill();
  ctx.beginPath(); ctx.arc(x1, y1, 3, 0, Math.PI * 2); ctx.fill();
  if (label) pill(ctx, label.replace(/_/g, " "), (x1 + x2) / 2 - 20, (y1 + y2) / 2 - 8, "rgba(124,240,197,.95)", "#062018", false);
}

// ---------- inference ----------
function options() {
  const kw = $("#optKeywords").value.split(",").map((s) => s.trim()).filter(Boolean);
  const conf = $("#optConf").value;
  return {
    language: $("#optLanguage").value,
    mask_format: $("#optMask").value,
    max_objects: Number($("#optMaxObjects").value) || undefined,
    conf: conf === "" ? undefined : Number(conf),
    keywords: kw.length ? kw : undefined,
  };
}
function currentForm() {
  if (state.lens === "classroom") return state.classroomForm;
  if (state.lens === "forms") {
    try { return JSON.parse($("#formEditor").value); } catch { throw new Error("The form is not valid JSON."); }
  }
  return null;
}

async function infer(blob) {
  const fd = new FormData();
  fd.append("image", blob, "frame.jpg");
  fd.append("options", JSON.stringify(options()));
  const form = currentForm();
  if (form) fd.append("form", JSON.stringify(form));
  const t0 = performance.now();
  const res = await fetch(form ? "/api/extract" : "/api/describe", { method: "POST", body: fd });
  const rtt = performance.now() - t0;
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.detail || `HTTP ${res.status}`);
  return { body, rtt };
}

async function runStill() {
  if (!state.blob || state.source !== "image") return;
  setBusy(true);
  try {
    const { body, rtt } = await infer(state.blob);
    accept(body, rtt);
  } catch (e) {
    showError(e.message);
  } finally {
    setBusy(false);
  }
}

function accept(body, rtt) {
  state.resp = body;
  state.rtt = rtt;
  hideError();
  draw();
  renderHud();
  renderPanel();
}

function setBusy(on) { state.busy = on; el.busy.classList.toggle("on", on); const b = $("#runForm"); if (b) b.disabled = on; }
function showError(msg) { el.error.textContent = msg; el.error.hidden = false; }
function hideError() { el.error.hidden = true; }

// ---------- live camera ----------
async function startCamera() {
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ video: { width: { ideal: 1280 }, height: { ideal: 720 } }, audio: false });
    state.live.stream = stream;
    el.video.srcObject = stream;
    await el.video.play();
  } catch (e) {
    showError(`Camera unavailable: ${e.message}. Open the app in a normal browser tab at http://127.0.0.1:8765 and allow camera access.`);
    setSource("image");
    return;
  }
  Object.assign(state.live, { on: true, ms: [], people: [], stab: [], stamps: [], lastNames: null });
  el.still.hidden = true; el.video.hidden = false;
  el.media.classList.add("on"); el.dropHint.hidden = true;
  el.liveStrip.hidden = false; el.filmstrip.hidden = true;
  state.resp = null;
  fitMedia();
  liveLoop();
}
function stopCamera() {
  state.live.on = false;
  state.live.stream?.getTracks().forEach((t) => t.stop());
  state.live.stream = null;
  el.video.srcObject = null;
  el.video.hidden = true; el.still.hidden = false;
  el.liveStrip.hidden = true; el.filmstrip.hidden = false;
}

const grab = document.createElement("canvas");
async function liveLoop() {
  const L = state.live;
  if (!L.on || L.inflight || !el.video.videoWidth) { if (L.on) requestAnimationFrame(liveLoop); return; }
  // Send only the newest frame, one request at a time: no backlog.
  const scale = Math.min(1, 640 / el.video.videoWidth);
  grab.width = Math.round(el.video.videoWidth * scale);
  grab.height = Math.round(el.video.videoHeight * scale);
  grab.getContext("2d").drawImage(el.video, 0, 0, grab.width, grab.height);
  const blob = await new Promise((r) => grab.toBlob(r, "image/jpeg", 0.82));
  L.inflight = true;
  try {
    const { body, rtt } = await infer(blob);
    if (!L.on) return;
    recordLive(body);
    accept(body, rtt);
  } catch (e) {
    showError(e.message);
    await new Promise((r) => setTimeout(r, 800));
  } finally {
    L.inflight = false;
    if (L.on) requestAnimationFrame(liveLoop);
  }
}
function recordLive(body) {
  const L = state.live, cap = 90;
  const names = new Set((body.result.objects || []).filter((o) => (o.score ?? 1) >= state.minScore).map((o) => o.name));
  let stab = null;
  if (L.lastNames) {
    const inter = [...names].filter((n) => L.lastNames.has(n)).length;
    const uni = new Set([...names, ...L.lastNames]).size;
    stab = uni ? inter / uni : 1;
  }
  L.lastNames = names;
  const push = (arr, v) => { arr.push(v); if (arr.length > cap) arr.shift(); };
  push(L.ms, body.infer_ms);
  const shownPeople = (body.people.indices || []).filter((i) => (body.result.objects[i].score ?? 1) >= state.minScore).length;
  push(L.people, shownPeople);
  if (stab != null) push(L.stab, stab);
  const now = performance.now();
  L.stamps.push(now);
  while (L.stamps.length && now - L.stamps[0] > 3000) L.stamps.shift();
  spark($("#sparkMs"), L.ms, "#7cf0c5");
  spark($("#sparkPeople"), L.people, "#8ab4ff", 0);
  spark($("#sparkStab"), L.stab, "#ffb547", 0, 1);
  $("#sparkMsVal").textContent = `${Math.round(avg(L.ms.slice(-10)))} ms`;
  $("#sparkPeopleVal").textContent = shownPeople;
  $("#stabilityVal").textContent = L.stab.length ? `${Math.round(avg(L.stab.slice(-15)) * 100)}%` : "–";
}
const avg = (a) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : 0);
function spark(canvas, data, stroke, min, max) {
  const dpr = window.devicePixelRatio || 1;
  const w = canvas.clientWidth, h = canvas.clientHeight;
  canvas.width = w * dpr; canvas.height = h * dpr;
  const ctx = canvas.getContext("2d");
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);
  if (data.length < 2) return;
  const lo = min ?? Math.min(...data), hi = max ?? Math.max(...data, lo + 1);
  const x = (i) => (i / (90 - 1)) * w, y = (v) => h - 3 - ((v - lo) / (hi - lo || 1)) * (h - 6);
  ctx.beginPath();
  data.forEach((v, i) => ctx[i ? "lineTo" : "moveTo"](x(i), y(v)));
  ctx.strokeStyle = stroke; ctx.lineWidth = 1.6; ctx.stroke();
  ctx.lineTo(x(data.length - 1), h); ctx.lineTo(0, h); ctx.closePath();
  ctx.fillStyle = stroke + "22"; ctx.fill();
}

// ---------- HUD ----------
function renderHud() {
  const r = state.resp;
  if (!r) { el.hud.innerHTML = ""; return; }
  const t = r.timings || {};
  const model = t.form_ms != null
    ? `describe <b>${Math.round(t.describe_ms)} ms</b> + form <b>${Math.round(t.form_ms)} ms</b>`
    : `model <b>${Math.round(r.infer_ms)} ms</b>`;
  const parts = [model, `round trip <b>${Math.round(state.rtt)} ms</b>`];
  if (state.live.on && state.live.stamps.length > 1) {
    const s = state.live.stamps;
    parts.push(`<b>${((s.length - 1) / ((s[s.length - 1] - s[0]) / 1000)).toFixed(1)}</b> fps`);
  }
  parts.push(`${r.width}×${r.height}`);
  parts.push(`<b>${(r.result.objects || []).length}</b> objects`);
  el.hud.innerHTML = parts.map((p) => `<span>${p}</span>`).join("");
}

// ---------- panels ----------
function renderPanel() {
  if (state.lens === "explore") renderExplore();
  else if (state.lens === "forms") renderForms();
  else renderClassroom();
}

function renderExplore() {
  const result = state.resp?.result;
  $("#cntObjects").textContent = result ? (result.objects || []).length : "";
  $("#cntText").textContent = result ? (result.text || []).length : "";
  $("#cntRel").textContent = result ? (result.relations || []).length + (result.events || []).length : "";
  if (!result) { el.tabBody.innerHTML = `<div class="empty">Run an image to see what Mirage finds.</div>`; return; }
  const tab = state.tab;
  if (tab === "scene") el.tabBody.innerHTML = sceneHtml(result);
  if (tab === "objects") el.tabBody.innerHTML = objectsHtml(result);
  if (tab === "text") el.tabBody.innerHTML = textHtml(result);
  if (tab === "graph") el.tabBody.innerHTML = graphHtml(result);
  if (tab === "reasoning") el.tabBody.innerHTML = reasoningHtml(result);
  if (tab === "json") el.tabBody.innerHTML = `<button class="copy" id="copyJson">Copy</button><pre class="json">${highlight(result)}</pre>`;
}

function sceneHtml(r) {
  const scene = r.scene || {};
  const g = groups(r);
  const kv = Object.entries(scene).map(([k, v]) => `<div><dt>${esc(k.replace(/_/g, " "))}</dt><dd>${esc(v)}</dd></div>`).join("");
  const counts = [
    ["Instances", (r.objects || []).length], ["Entities", g.size], ["Text lines", (r.text || []).length],
    ["Relations", (r.relations || []).length], ["Events", (r.events || []).length], ["People", state.resp.people.count],
  ].map(([k, v]) => `<div><dt>${k}</dt><dd>${v}</dd></div>`).join("");
  const regions = (r.regions || []).map((x) => `<span class="chip">${esc(x.name)}${x.position ? ` · ${esc(x.position)}` : ""}</span>`).join(" ");
  return `<div class="section-title">Scene</div><dl class="kv">${kv || "<div><dd>No scene fields</dd></div>"}</dl>
    <div class="section-title">At a glance</div><dl class="kv">${counts}</dl>
    ${regions ? `<div class="section-title">Regions (no box)</div><div class="meta">${regions}</div>` : ""}`;
}

function objectsHtml(r) {
  const g = groups(r);
  if (!g.size) return `<div class="empty">No objects above the engine threshold.</div>`;
  let html = `<p class="hint" style="margin-bottom:10px">Hover to highlight. Click to hide. Instances of one entity share an id and a colour.</p>`;
  for (const [id, list] of g) {
    const names = [...new Set(list.map((o) => o.name))].join(" / ");
    const scores = list.map((o) => o.score).filter((s) => s != null);
    const best = scores.length ? Math.max(...scores) : null;
    const desc = Object.assign({}, ...list.map((o) => o.description || {}));
    const chips = Object.entries(desc).map(([k, v]) => `<span class="chip" title="${esc(k)}">${esc(v)}</span>`).join("");
    const pos = list[0].position ? `<span class="chip pos">${esc(list[0].position)}</span>` : "";
    html += `<div class="entity ${state.hidden.has(id) ? "off" : ""}" data-id="${id}">
      <span class="swatch" style="background:${color(id)}"></span>
      <span class="name">${esc(names)}<small>id ${id}${list.length > 1 ? ` · ×${list.length}` : ""}</small></span>
      <span class="score">${best != null ? `<span class="bar"><i style="width:${best * 100}%"></i></span>${best.toFixed(2)}` : ""}</span>
      <div class="meta">${chips}${pos}</div></div>`;
  }
  return html;
}

function textHtml(r) {
  const t = r.text || [];
  if (!t.length) return `<div class="empty">No text found. The reader covers Latin script only.</div>`;
  return t.map((x) => `<div class="ocr"><code>${esc(x.string)}</code><span class="score"><span class="bar"><i style="width:${(x.score ?? 0) * 100}%"></i></span>${(x.score ?? 0).toFixed(2)}</span></div>`).join("");
}

function entTag(r, id) { return `<span class="ent-tag"><span class="swatch" style="background:${color(id)}"></span>${esc(entityName(r, id))}</span>`; }
function graphHtml(r) {
  const rel = r.relations || [], ev = r.events || [];
  let html = `<div class="section-title">Relations</div>`;
  html += rel.length ? rel.map((x) => `<div class="rel">${entTag(r, x.subject)}<span class="pred">${esc((x.predicate || "").replace(/_/g, " "))}</span>${entTag(r, x.object)}</div>`).join("") : `<div class="empty">No relations in this frame.</div>`;
  html += `<div class="section-title">Events</div>`;
  html += ev.length ? ev.map((e) => `<div class="rel">${Object.entries(e).map(([k, v]) => (typeof v === "number" && ["subject", "object", "agent", "target", "actor", "id"].includes(k) ? `<span class="chip">${esc(k)}</span>${entTag(r, v)}` : `<span class="chip">${esc(k)}</span><b>${esc(typeof v === "object" ? JSON.stringify(v) : v)}</b>`)).join(" ")}</div>`).join("") : `<div class="empty">No events in this frame.</div>`;
  return html;
}

function reasoningHtml(r) {
  if (!r.reasoning) return `<div class="empty">No reasoning trace.</div>`;
  const steps = r.reasoning.split(" | ");
  return `<p class="hint" style="margin-bottom:12px">A short generated trace. It can contain details the model made up, so treat it as commentary, not evidence.</p>
    <ol class="steps">${steps.map((s) => `<li class="${s.startsWith("lang:") ? "lang" : ""}">${esc(s)}</li>`).join("")}</ol>`;
}

function highlight(obj) {
  const json = JSON.stringify(obj, (k, v) => (k === "mask" && Array.isArray(v) ? `[${pieces(v).reduce((n, p) => n + p.length / 2, 0)} polygon points]` : v), 2);
  return esc(json).replace(/(&quot;[^&]*?&quot;)(\s*:)?|(-?\b\d+(?:\.\d+)?\b)/g, (m, str, colon, num) => {
    if (str) return colon ? `<span class="k">${str}</span>${colon}` : `<span class="s">${str}</span>`;
    return `<span class="n">${num}</span>`;
  });
}

function fieldHtml(name, f) {
  const blank = f.value == null || f.value === "-";
  const answer = blank ? "blank" : esc(f.value);
  let body = "";
  if (f.probabilities) {
    const entries = Object.entries(f.probabilities);
    const numeric = entries.length > 6 && entries.every(([k]) => k === "-" || /^-?\d+$/.test(k));
    if (numeric) {
      const maxP = Math.max(...entries.map(([, p]) => p));
      body = `<div class="hist">${entries.map(([k, p]) => `<div class="${String(f.value) === k ? "win" : ""}" title="${k}: ${(p * 100).toFixed(1)}%"><i style="height:${(p / maxP) * 100}%"></i><span>${k === "-" ? "∅" : k}</span></div>`).join("")}</div>`;
    } else {
      body = entries.sort((a, b) => b[1] - a[1]).map(([k, p]) => `<div class="prob ${String(f.value) === k ? "win" : ""} ${k === "-" ? "blank" : ""}"><span class="lbl">${k === "-" ? "blank" : esc(k)}</span><span class="track"><i style="width:${p * 100}%"></i></span><span class="pct">${(p * 100).toFixed(0)}%</span></div>`).join("");
    }
  } else if (f.probability != null) {
    body = `<div class="prob win"><span class="lbl">confidence</span><span class="track"><i style="width:${f.probability * 100}%"></i></span><span class="pct">${(f.probability * 100).toFixed(0)}%</span></div>`;
  }
  return `<div class="field"><div class="field-head"><b>${esc(name)}</b><span class="answer ${blank ? "blank" : ""}">${answer}</span></div>${body}</div>`;
}

function renderForms() {
  const form = state.resp?.result?.form;
  $("#formResults").innerHTML = form ? Object.entries(form).map(([k, f]) => fieldHtml(k, f)).join("") : "";
}

function renderClassroom() {
  const r = state.resp?.result;
  const box = $("#classResults");
  if (!r) { box.innerHTML = `<div class="empty">Run an image or start the camera.</div>`; return; }
  // Count exactly the person boxes drawn on screen (min-score slider and hidden entities apply).
  const people = visibleObjects(r).filter((o) => isPersonAt(o._i));
  const scores = people.map((o) => o.score).filter((s) => s != null);
  const p = { count: people.length, mean_score: scores.length ? avg(scores) : null, low_confidence: scores.filter((s) => s < 0.5).length, names: {} };
  for (const o of people) p.names[o.name] = (p.names[o.name] || 0) + 1;
  const form = r.form || {};
  const est = form.people_count;
  const estVal = est && est.value != null && est.value !== "-" ? Number(est.value) : null;
  const estP = est && estVal != null && est.probabilities ? est.probabilities[String(estVal)] : null;
  let agree = "";
  if (estVal != null) {
    const d = Math.abs(estVal - p.count);
    agree = d <= 1
      ? `<div class="agree ok">Detector and form agree (${p.count} vs ${estVal}).</div>`
      : `<div class="agree warn">Detector says ${p.count}, form says ${estVal}. A gap like this is worth a human look.</div>`;
  }
  const names = Object.entries(p.names).map(([n, c]) => `<span class="chip">${esc(n)} ×${c}</span>`).join(" ");
  const rest = Object.entries(form).filter(([k]) => k !== "people_count").map(([k, f]) => fieldHtml(k, f)).join("");
  box.innerHTML = `
    <div class="big-stats">
      <div class="stat"><div class="v">${p.count}</div><div class="l">People detected</div><div class="s">${p.mean_score != null ? `mean score ${p.mean_score.toFixed(2)} · ${p.low_confidence} below 0.5` : "no person boxes"}</div></div>
      <div class="stat"><div class="v">${estVal ?? "–"}</div><div class="l">Form estimate</div><div class="s">${estP != null ? `p = ${estP.toFixed(2)}` : "left blank"}</div></div>
    </div>
    ${agree}
    ${names ? `<div class="section-title">Named as</div><div class="meta">${names}</div>` : ""}
    <div class="section-title">Room</div>${rest}
    ${people.length ? `<div class="section-title">Person boxes</div>${people.map((o, i) => `<div class="entity" data-id="${o.id}"><span class="swatch" style="background:${color(o.id)}"></span><span class="name">#${i + 1} ${esc(o.name)}<small>${esc(o.position || "")}</small></span><span class="score"><span class="bar"><i style="width:${(o.score ?? 0) * 100}%"></i></span>${(o.score ?? 0).toFixed(2)}</span></div>`).join("")}` : ""}`;
}

// ---------- events ----------
function setLens(lens) {
  state.lens = lens;
  state.hot = null;
  $$(".lens-switch button").forEach((b) => b.classList.toggle("active", b.dataset.lens === lens));
  $$(".lens-pane").forEach((p) => (p.hidden = p.dataset.pane !== lens));
  if (state.source === "image") runStill(); else { state.resp = null; draw(); renderPanel(); }
}
function setSource(src) {
  $$(".source-switch button").forEach((b) => b.classList.toggle("active", b.dataset.source === src));
  if (src === state.source) return;
  state.source = src;
  state.resp = null; draw(); renderHud(); renderPanel();
  if (src === "camera") startCamera();
  else {
    stopCamera();
    if (state.blob) { el.media.classList.add("on"); el.dropHint.hidden = true; fitMedia(); runStill(); }
    else { el.media.classList.remove("on"); el.dropHint.hidden = false; }
  }
}

async function loadBlob(blob, sample = null) {
  if (state.source !== "image") setSource("image");
  state.blob = blob;
  state.sample = sample;
  state.hidden.clear();
  state.resp = null;
  $$(".filmstrip button").forEach((b) => b.classList.toggle("active", b.dataset.name === sample));
  const url = URL.createObjectURL(blob);
  await new Promise((res, rej) => { el.still.onload = res; el.still.onerror = () => rej(new Error("Could not display that image.")); el.still.src = url; }).catch((e) => showError(e.message));
  el.still.hidden = false; el.video.hidden = true;
  el.media.classList.add("on");
  el.dropHint.hidden = true;
  fitMedia();
  draw();
  runStill();
}

$$(".lens-switch button").forEach((b) => b.addEventListener("click", () => setLens(b.dataset.lens)));
$$(".source-switch button").forEach((b) => b.addEventListener("click", () => setSource(b.dataset.source)));
$$(".tabs button").forEach((b) => b.addEventListener("click", () => {
  state.tab = b.dataset.tab;
  $$(".tabs button").forEach((x) => x.classList.toggle("active", x === b));
  renderExplore();
}));
$$("#layers input").forEach((i) => i.addEventListener("change", () => { state.layers[i.dataset.layer] = i.checked; draw(); }));
$("#minScore").addEventListener("input", (e) => {
  state.minScore = Number(e.target.value);
  $("#minScoreOut").textContent = state.minScore.toFixed(2);
  draw();
  if (state.lens === "classroom") renderClassroom();
});
$("#fileInput").addEventListener("change", (e) => { const f = e.target.files[0]; if (f) loadBlob(f); e.target.value = ""; });
["optLanguage", "optMask", "optMaxObjects", "optConf", "optKeywords"].forEach((id) => $("#" + id).addEventListener("change", () => runStill()));
$("#runForm").addEventListener("click", () => { if (state.source === "image") { if (state.blob) runStill(); else showError("Pick an image first."); } });

el.tabBody.addEventListener("mouseover", (e) => { const ent = e.target.closest(".entity"); const id = ent ? Number(ent.dataset.id) : null; if (id !== state.hot) { state.hot = id; draw(); } });
el.tabBody.addEventListener("mouseleave", () => { state.hot = null; draw(); });
el.tabBody.addEventListener("click", (e) => {
  if (e.target.id === "copyJson") { navigator.clipboard?.writeText(JSON.stringify(state.resp.result, null, 2)); e.target.textContent = "Copied"; return; }
  const ent = e.target.closest(".entity"); if (!ent) return;
  const id = Number(ent.dataset.id);
  state.hidden.has(id) ? state.hidden.delete(id) : state.hidden.add(id);
  ent.classList.toggle("off");
  draw();
});
$("#classResults").addEventListener("mouseover", (e) => { const ent = e.target.closest(".entity"); const id = ent ? Number(ent.dataset.id) : null; if (id !== state.hot) { state.hot = id; draw(); } });
$("#classResults").addEventListener("mouseleave", () => { state.hot = null; draw(); });

el.stage.addEventListener("dragover", (e) => { e.preventDefault(); el.stage.classList.add("dragging"); });
el.stage.addEventListener("dragleave", () => el.stage.classList.remove("dragging"));
el.stage.addEventListener("drop", (e) => {
  e.preventDefault(); el.stage.classList.remove("dragging");
  const f = [...e.dataTransfer.files].find((x) => x.type.startsWith("image/"));
  if (f) loadBlob(f);
});
window.addEventListener("paste", (e) => {
  const item = [...(e.clipboardData?.items || [])].find((i) => i.type.startsWith("image/"));
  if (item) loadBlob(item.getAsFile());
});

// ---------- boot ----------
function initForms() {
  const box = $("#formPresets");
  const pick = (name) => {
    $("#formEditor").value = JSON.stringify(FORM_PRESETS[name], null, 2);
    $$("button", box).forEach((b) => b.classList.toggle("active", b.textContent === name));
  };
  for (const name of Object.keys(FORM_PRESETS)) {
    const b = document.createElement("button");
    b.textContent = name;
    b.addEventListener("click", () => { pick(name); if (state.blob && state.source === "image") runStill(); });
    box.appendChild(b);
  }
  pick("Pets");
  $("#formHint").textContent = "enum · integer with minimum/maximum · string";
}

async function boot() {
  initForms();
  try {
    const info = await (await fetch("/api/info")).json();
    state.classroomForm = info.classroom_form;
    const sel = $("#optLanguage");
    for (const [code, name] of Object.entries(info.languages)) sel.add(new Option(`${name} (${code})`, code));
    const mb = info.weights_bytes ? `${(info.weights_bytes / 1e6).toFixed(1)} MB` : "";
    $("#runtimeText").textContent = [info.runtime, mb, "on-device"].filter(Boolean).join(" · ");
    $("#runtime").classList.add("ready");
  } catch {
    $("#runtimeText").textContent = "server not reachable";
  }
  try {
    const names = await (await fetch("/api/samples")).json();
    if (!names.length) el.filmstrip.innerHTML = `<span class="note">No samples yet. Run <code>python scripts/fetch_samples.py</code>.</span>`;
    for (const name of names) {
      const b = document.createElement("button");
      b.dataset.name = name;
      b.title = name.replace(/\.\w+$/, "").replace(/-/g, " ");
      b.innerHTML = `<img src="/samples/${encodeURIComponent(name)}" alt="${esc(b.title)}" loading="lazy">`;
      b.addEventListener("click", async () => loadBlob(await (await fetch(`/samples/${encodeURIComponent(name)}`)).blob(), name));
      el.filmstrip.appendChild(b);
    }
    if (names.length) el.filmstrip.querySelector("button").click();
  } catch { /* samples are optional */ }
}
boot();
