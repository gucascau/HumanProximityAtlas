/* Human Proximity Atlas — gene network view (inline SVG + a small force layout, no libraries).
   Data: data/network.json  {genes, compartment, compartments, bait: [gene index], edges: [[bait, protein, fused x100,
   n comparisons, support code, high, core code, max log2FC x10]]}. Uses COMP_COL, esc, num, getJSON, $ from app.js. */
"use strict";

const NET_SUPPORT = { 1: "Known physical (non-PL)", 2: "Co-complex (CORUM)", 3: "Known by proximity labelling",
  4: "Human Cell Map, same raw data", 5: "Novel", 0: "–" };
const NET_CORE = { 1: "core", 2: "recurrent", 3: "context-specific", 0: "" };
let NET = null;

async function loadNetwork() {
  if (NET) return NET;
  const d = await getJSON("data/network.json");
  if (!d) return null;
  const gi = new Map(d.genes.map((g, i) => [g.toUpperCase(), i]));
  const adj = d.genes.map(() => []);
  d.edges.forEach((e, k) => { adj[e[0]].push(k); adj[e[1]].push(k); });
  NET = { ...d, gi, adj, isBait: new Set(d.bait) };
  return NET;
}

/* partner order: best fused score, then number of comparisons, then max log2FC */
const rank = (a, b) => (b[2] - a[2]) || (b[3] - a[3]) || (b[7] - a[7]);

/* ego network: centre + top-N partners (by best fused score) + edges among them */
function egoNetwork(N, centre, opts) {
  const best = new Map();                                   // partner -> edge index to centre (strongest)
  for (const k of N.adj[centre]) {
    const e = N.edges[k];
    const asBait = e[0] === centre, other = asBait ? e[1] : e[0];
    if (other === centre) continue;
    if (opts.dir === "bait" && !asBait) continue;
    if (opts.dir === "prey" && asBait) continue;
    if (opts.filter === "known" && !(e[4] >= 1 && e[4] <= 3)) continue;
    if (opts.filter === "high" && !e[5]) continue;
    if (!best.has(other) || rank(N.edges[best.get(other)], e) > 0) best.set(other, k);
  }
  const total = best.size;
  const partners = [...best.entries()].sort((a, b) => rank(N.edges[a[1]], N.edges[b[1]])).slice(0, opts.max);
  const ids = [centre, ...partners.map((p) => p[0])];
  const pos = new Map(ids.map((g, i) => [g, i]));
  const links = partners.map(([g, k]) => ({ s: 0, t: pos.get(g), k, ego: true }));
  if (opts.among) {
    const seen = new Set();
    for (const g of ids.slice(1)) for (const k of N.adj[g]) {
      const e = N.edges[k];
      if (seen.has(k) || e[0] === centre || e[1] === centre) continue;
      if (pos.has(e[0]) && pos.has(e[1]) && e[0] !== e[1]) { seen.add(k); links.push({ s: pos.get(e[0]), t: pos.get(e[1]), k, ego: false }); }
    }
  }
  return { ids, links, total };
}

function forceLayout(n, links, W, H) {
  // start on a circle ordered as given (partners pre-sorted by compartment), centre in the middle
  const P = Array.from({ length: n }, (_, i) => i === 0 ? { x: W / 2, y: H / 2 } :
    { x: W / 2 + 0.36 * W * Math.cos(2 * Math.PI * i / (n - 1)), y: H / 2 + 0.38 * H * Math.sin(2 * Math.PI * i / (n - 1)) });
  const deg = new Array(n).fill(0); links.forEach((l) => { deg[l.s]++; deg[l.t]++; });
  const L0 = Math.min(W, H) * (n > 60 ? 0.46 : n > 25 ? 0.40 : 0.32);
  let temp = 30;
  for (let it = 0; it < 320; it++) {
    const F = P.map(() => ({ x: 0, y: 0 }));
    for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) {
      let dx = P[i].x - P[j].x, dy = P[i].y - P[j].y, d2 = dx * dx + dy * dy + 0.01;
      const f = (n > 60 ? 3600 : 5200) / d2; const d = Math.sqrt(d2); dx /= d; dy /= d;
      F[i].x += f * dx * 30; F[i].y += f * dy * 30; F[j].x -= f * dx * 30; F[j].y -= f * dy * 30;
    }
    for (const l of links) {
      const a = P[l.s], b = P[l.t]; let dx = b.x - a.x, dy = b.y - a.y; const d = Math.sqrt(dx * dx + dy * dy) + 0.01;
      const L = l.ego ? L0 : L0 * 0.45, k = l.ego ? 0.02 : 0.05 / Math.max(1, Math.sqrt(Math.min(deg[l.s], deg[l.t])));
      const f = k * (d - L); dx /= d; dy /= d;
      F[l.s].x += f * dx * 30; F[l.s].y += f * dy * 30; F[l.t].x -= f * dx * 30; F[l.t].y -= f * dy * 30;
    }
    for (let i = 1; i < n; i++) {
      F[i].x += (W / 2 - P[i].x) * 0.004 * 30; F[i].y += (H / 2 - P[i].y) * 0.006 * 30;
      const m = Math.hypot(F[i].x, F[i].y) || 1, s = Math.min(m, temp) / m;
      P[i].x = Math.max(40, Math.min(W - 40, P[i].x + F[i].x * s)); P[i].y = Math.max(24, Math.min(H - 24, P[i].y + F[i].y * s));
    }
    temp = Math.max(1.5, temp * 0.985);
  }
  return P;
}

async function egoTab(gene, host) {
  const el = host;
  el.innerHTML = `<p class="muted">Loading network…</p>`;
  const N = await loadNetwork();
  const c = N && N.gi.get(gene.toUpperCase());
  if (c == null) { el.innerHTML = `<p class="muted">${esc(gene)} has no proximity partners in the atlas.</p>`; return; }
  const isBait = N.isBait.has(c);
  el.innerHTML = `<div class="toolbar">
      <label>Partners <select class="field" id="nMax"><option>15</option><option selected>30</option><option>50</option><option>100</option></select></label>
      <label>Show <select class="field" id="nFilter"><option value="all">all binding partners</option><option value="known">published support only</option><option value="high">high confidence only</option></select></label>
      <label>Role <select class="field" id="nDir"><option value="both">${esc(gene)} as bait and as binding protein</option><option value="bait"${isBait ? "" : " disabled"}>${esc(gene)} as bait</option><option value="prey">${esc(gene)} as binding protein</option></select></label>
      <label><input type="checkbox" id="nAmong" checked> links between partners</label>
      <span style="margin-left:auto"></span><button class="btn" id="nTsv">Edges (TSV)</button><button class="btn" id="nSvg">SVG</button></div>
    <div class="netwrap"><svg id="netsvg" viewBox="0 0 960 620" role="img" aria-label="Proximity network of ${esc(gene)}"></svg></div>
    <div class="netlegend small muted" id="nLegend"></div>`;
  const svg = $("#netsvg"), tip = $("#tooltip"), W = 960, H = 620;
  const col = (g) => { const k = N.compartment[g]; return k >= 0 ? COMP_COL[N.compartments[k]] : "#b4b2a9"; };
  const supCol = (e) => e[4] === 1 || e[4] === 2 ? "var(--ink2)" : e[4] === 3 ? "#2a78d6" : "var(--muted)";
  let cur = null;

  const draw = () => {
    const opts = { max: +$("#nMax").value, filter: $("#nFilter").value, dir: $("#nDir").value, among: $("#nAmong").checked };
    const net = egoNetwork(N, c, opts);
    // order partners by compartment so the initial circle groups colours
    const order = [0, ...net.ids.slice(1).map((g, i) => [g, i + 1]).sort((a, b) => (N.compartment[a[0]] - N.compartment[b[0]]) || (a[0] - b[0])).map((x) => x[1])];
    const remap = new Map(order.map((o, i) => [o, i]));
    const ids = order.map((o) => net.ids[o]);
    const links = net.links.map((l) => ({ ...l, s: remap.get(l.s), t: remap.get(l.t) }));
    const P = forceLayout(ids.length, links, W, H);
    cur = { ids, links, P };
    if (ids.length === 1) { svg.innerHTML = `<text x="${W / 2}" y="${H / 2}" text-anchor="middle" class="muted">No partners pass this filter.</text>`; }
    else render();
    $("#nLegend").innerHTML = `Showing ${num(ids.length - 1)} of ${num(net.total)} partners (ranked by best fused score, then number of comparisons, then log2FC) and ${num(links.filter((l) => !l.ego).length)} links between them.
      <br><b>Nodes</b>: colour = predicted compartment (grey = not on the map); square = bait in the atlas, circle = binding protein only. Click a node to open it; drag to move.
      <br><b>Lines</b>: dark = known physical or CORUM, blue = known by proximity labelling, grey dashed = novel; width = best fused score. Thin faint lines connect partners that bind each other.`;
  };

  const render = () => {
    const { ids, links, P } = cur;
    const R = (i) => i === 0 ? 15 : 7.5;
    let s = `<g class="links">`;
    links.forEach((l, li) => {
      const e = N.edges[l.k], w = l.ego ? 0.8 + 2.6 * Math.min(1, e[2] / 100) : 0.8;
      s += `<line data-l="${li}" x1="${P[l.s].x.toFixed(1)}" y1="${P[l.s].y.toFixed(1)}" x2="${P[l.t].x.toFixed(1)}" y2="${P[l.t].y.toFixed(1)}"
        stroke="${l.ego ? supCol(e) : "var(--muted)"}" stroke-width="${w.toFixed(2)}" stroke-opacity="${l.ego ? 0.8 : 0.28}"${l.ego && (e[4] === 5 || e[4] === 0) ? ` stroke-dasharray="4 3"` : ""}/>`;
    });
    s += `</g><g class="nodes">`;
    ids.forEach((g, i) => {
      const x = P[i].x, y = P[i].y, r = R(i), bait = N.isBait.has(g);
      const shape = bait ? `<rect x="${(x - r).toFixed(1)}" y="${(y - r).toFixed(1)}" width="${2 * r}" height="${2 * r}" rx="${i ? 2.5 : 5}"` : `<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="${r}"`;
      s += `<g class="node${i === 0 ? " centre" : ""}" data-i="${i}">${shape} fill="${col(g)}" stroke="${i === 0 ? "var(--ink)" : "var(--surface)"}" stroke-width="${i === 0 ? 2.5 : 1.5}"/>
        <text x="${x.toFixed(1)}" y="${(y + r + 11).toFixed(1)}" text-anchor="middle"${i === 0 ? ' class="cl"' : ""}>${esc(N.genes[g])}</text></g>`;
    });
    svg.innerHTML = s + `</g>`;
  };

  const edgeInfo = (i) => {
    const { ids, links } = cur, g = ids[i];
    const l = links.find((x) => x.ego && (x.t === i || x.s === i));
    let t = `<b>${esc(N.genes[g])}</b>${N.isBait.has(g) ? ` <span class="muted">(bait)</span>` : ""}<br><span class="muted">${esc(N.compartment[g] >= 0 ? N.compartments[N.compartment[g]] : "not on the map")}</span>`;
    if (l && i !== 0) {
      const e = N.edges[l.k];
      t += `<br>${esc(N.genes[e[0]])} → ${esc(N.genes[e[1]])}: best fused ${(e[2] / 100).toFixed(2)}, max log2FC ${(e[7] / 10).toFixed(1)}, ${e[3]} comparison${e[3] > 1 ? "s" : ""}${e[5] ? ", high confidence" : ""}
        <br>${esc(NET_SUPPORT[e[4]])}${NET_CORE[e[6]] ? ` · ${NET_CORE[e[6]]}` : ""}`;
    }
    const k = links.filter((x) => !x.ego && (x.s === i || x.t === i)).length;
    if (i !== 0 && k) t += `<br><span class="muted">${k} link${k > 1 ? "s" : ""} to other partners</span>`;
    return t;
  };

  // hover, click, drag
  let drag = null, moved = false;
  const pt = (ev) => { const r = svg.getBoundingClientRect(); return { x: (ev.clientX - r.left) * W / r.width, y: (ev.clientY - r.top) * H / r.height }; };
  const hilite = (i) => {
    svg.classList.toggle("focus", i != null);
    svg.querySelectorAll(".node").forEach((n) => n.classList.remove("hi"));
    svg.querySelectorAll("line").forEach((ln) => ln.classList.remove("hi"));
    if (i == null) return;
    const nb = new Set([i]);
    cur.links.forEach((l, li) => { if (l.s === i || l.t === i) { nb.add(l.s); nb.add(l.t); svg.querySelector(`line[data-l="${li}"]`).classList.add("hi"); } });
    nb.forEach((j) => svg.querySelector(`.node[data-i="${j}"]`).classList.add("hi"));
  };
  svg.addEventListener("pointerdown", (ev) => {
    const n = ev.target.closest(".node"); if (!n) return;
    drag = +n.dataset.i; moved = false; svg.setPointerCapture(ev.pointerId);
  });
  svg.addEventListener("pointermove", (ev) => {
    if (drag != null) {
      const p = pt(ev); cur.P[drag].x = Math.max(20, Math.min(W - 20, p.x)); cur.P[drag].y = Math.max(16, Math.min(H - 16, p.y));
      moved = true; render(); hilite(drag); tip.hidden = true; return;
    }
    const n = ev.target.closest(".node");
    if (!n) { hilite(null); tip.hidden = true; return; }
    const i = +n.dataset.i; hilite(i);
    tip.hidden = false; tip.innerHTML = edgeInfo(i);
    tip.style.left = ev.clientX + 14 + "px"; tip.style.top = ev.clientY + 10 + "px";
  });
  svg.addEventListener("pointerup", () => {
    const i = drag; drag = null;
    if (i != null && !moved && i !== 0) { tip.hidden = true; location.hash = `#/gene/${encodeURIComponent(N.genes[cur.ids[i]])}?tab=net`; }
  });
  svg.addEventListener("pointerleave", () => { if (drag == null) { hilite(null); tip.hidden = true; } });

  ["#nMax", "#nFilter", "#nDir", "#nAmong"].forEach((id) => $(id).addEventListener("change", draw));
  const save = (name, text, type) => { const a = document.createElement("a"); a.href = URL.createObjectURL(new Blob([text], { type })); a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000); };
  $("#nTsv").addEventListener("click", () => {
    const rows = ["bait\tbinding_protein\tbest_fused_score\tmax_log2FC\tn_comparisons\thigh_confidence\tsupport\tcore_class\tlink_type"];
    cur.links.forEach((l) => { const e = N.edges[l.k]; rows.push([N.genes[e[0]], N.genes[e[1]], (e[2] / 100).toFixed(2), (e[7] / 10).toFixed(1), e[3], e[5] ? "yes" : "no", NET_SUPPORT[e[4]], NET_CORE[e[6]], l.ego ? "to query" : "between partners"].join("\t")); });
    save(`${gene}_proximity_network.tsv`, rows.join("\n") + "\n", "text/tab-separated-values");
  });
  $("#nSvg").addEventListener("click", () => {
    const cs = getComputedStyle(document.documentElement);
    let x = svg.outerHTML.replace(/var\(--([a-z0-9]+)\)/g, (m, v) => cs.getPropertyValue(`--${v}`).trim() || "#888");
    x = x.replace("<svg ", `<svg xmlns="http://www.w3.org/2000/svg" font-family="Helvetica, Arial, sans-serif" font-size="10" `);
    save(`${gene}_proximity_network.svg`, x, "image/svg+xml");
  });
  draw();
}


/* ---------------------------------------------------------------------------------------------------------------
   Partner network of a bait, drawn as Fig. 6d of the paper: the bait's high-confidence partners (fused score >= 0.95,
   on the map) linked by atlas co-binding (cosine of map profiles over the other baits >= 0.5; solid blue, width =
   similarity) and STRING v12 (combined score >= 700; dashed grey). Fill = function class, ring = map compartment,
   size and bold label = atlas specificity (number of other baits calling the partner), * = known non-PL partner.
   Largest connected group by force layout, smaller groups at right, unlinked partners in a row below.
   Data: data/partnernet/<BAIT>.json (export_data.py partnernet). */
const FUNC_COL = { "Transcription regulator": "#1f3a5f", "Chromatin regulator": "#8e6bbf", "Ubiquitin system": "#c51b7d",
  "RNA processing": "#35978f", "Receptor/signaling": "#a6761d", "Membrane trafficking": "#e7a9c8", "Other/unclassified": "#bdbcb6" };
const SPEC = (n) => n <= 5 ? 0 : n <= 30 ? 1 : 2;           // specificity class: <= 5, 6-30, > 30 other baits
const SPEC_R = [8.5, 6.2, 4.4];

function components(n, adj) {
  const seen = new Array(n).fill(false), out = [];
  for (let i = 0; i < n; i++) {
    if (seen[i] || !adj[i].length) continue;
    const c = [], st = [i]; seen[i] = true;
    while (st.length) { const v = st.pop(); c.push(v); for (const w of adj[v]) if (!seen[w]) { seen[w] = true; st.push(w); } }
    out.push(c.sort((a, b) => a - b));
  }
  return out.sort((a, b) => (b.length - a.length) || (a[0] - b[0]));
}

/* layout of one connected group inside the box [x0, x1] x [y0, y1]: stress majorization on graph distances
   (the Kamada-Kawai idea used for Fig. 6d), deterministic start, then a pass that pushes overlapping nodes apart */
function groupLayout(ids, links, box) {
  const n = ids.length, W = box.x1 - box.x0, H = box.y1 - box.y0, cx = box.x0 + W / 2, cy = box.y0 + H / 2;
  if (n === 1) return [{ x: cx, y: cy }];
  if (n === 2) return [{ x: cx - Math.min(40, W / 4), y: cy }, { x: cx + Math.min(40, W / 4), y: cy }];
  const adj = ids.map(() => []); links.forEach((l) => { adj[l.s].push(l.t); adj[l.t].push(l.s); });
  const D = ids.map((_, a) => {                                   // BFS hop distances
    const d = new Array(n).fill(Infinity); d[a] = 0; const q = [a];
    for (let h = 0; h < q.length; h++) for (const w of adj[q[h]]) if (d[w] === Infinity) { d[w] = d[q[h]] + 1; q.push(w); }
    return d;
  });
  const dmax = Math.max(...D.flat().filter(Number.isFinite));
  let X = ids.map((_, i) => [Math.cos(2 * Math.PI * i / n) * dmax / 2, Math.sin(2 * Math.PI * i / n) * dmax / 2]);
  for (let it = 0; it < 300; it++) {                              // SMACOF (Guttman transform), weights 1/d^2
    const Y = X.map(() => [0, 0]);
    for (let i = 0; i < n; i++) {
      let ws = 0;
      for (let j = 0; j < n; j++) {
        if (i === j) continue;
        const dij = D[i][j], w = 1 / (dij * dij);
        const dx = X[i][0] - X[j][0], dy = X[i][1] - X[j][1], e = Math.hypot(dx, dy) || 1e-6;
        Y[i][0] += w * (X[j][0] + dij * dx / e); Y[i][1] += w * (X[j][1] + dij * dy / e); ws += w;
      }
      Y[i][0] /= ws; Y[i][1] /= ws;
    }
    X = Y;
  }
  const xs = X.map((p) => p[0]), ys = X.map((p) => p[1]);
  const mx = Math.min(...xs), Mx = Math.max(...xs), my = Math.min(...ys), My = Math.max(...ys);
  // fill the box (as Fig. 6d), but stretch one axis at most 1.8-fold relative to the other
  let sx = W / Math.max(Mx - mx, 1e-6), sy = H / Math.max(My - my, 1e-6);
  if (sx > 1.8 * sy) sx = 1.8 * sy; else if (sy > 1.8 * sx) sy = 1.8 * sx;
  const ox = box.x0 + (W - (Mx - mx) * sx) / 2, oy = box.y0 + (H - (My - my) * sy) / 2;
  const P = X.map((p) => ({ x: ox + (p[0] - mx) * sx, y: oy + (p[1] - my) * sy }));
  for (let it = 0; it < 120; it++) {                              // de-overlap (labels need ~ 46 x 26 px)
    let movedAny = false;
    for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) {
      const dx = (P[j].x - P[i].x) / 46, dy = (P[j].y - P[i].y) / 26, d = Math.hypot(dx, dy);
      if (d >= 1) continue;
      movedAny = true;
      const f = (1 - d) / 2, ux = d ? dx / d : 1, uy = d ? dy / d : 0;
      P[i].x -= ux * f * 46; P[i].y -= uy * f * 26; P[j].x += ux * f * 46; P[j].y += uy * f * 26;
    }
    P.forEach((p) => { p.x = Math.max(box.x0, Math.min(box.x1, p.x)); p.y = Math.max(box.y0, Math.min(box.y1, p.y)); });
    if (!movedAny) break;
  }
  return P;
}

/* Fig. 6d-style network. mode "partner": the bait's high-confidence partners (data/partnernet); mode "neighbour": the
   protein (node 0, outlined) and its co-binding neighbours (data/neighbournet). */
async function figNetTab(gene, host, D, mode) {
  const nb = mode === "neighbour", qm = mode === "query", opts = nb ? [10, 20, 30] : [20, 40, 60, 80];
  const nAll = D.nodes.length - (nb ? 1 : 0), def = nb ? 30 : Math.min(80, Math.max(20, Math.ceil(D.shown / 20) * 20));
  host.innerHTML = `<div class="toolbar">
      <label>${nb ? "Neighbours" : "Partners"} <select class="field" id="pMax">${opts.map((v) => `<option${v === def ? " selected" : ""}>${v}</option>`).join("")}</select></label>
      <label><input type="checkbox" id="pCo" checked> co-binding links</label>
      <label><input type="checkbox" id="pStr" checked> STRING links</label>
      <span style="margin-left:auto"></span><button class="btn" id="pTsv">${nb ? "Neighbours" : "Partners"} (TSV)</button><button class="btn" id="pSvg">SVG</button></div>
    <div class="netwrap"><svg id="psvg" viewBox="0 0 960 640" role="img" aria-label="${nb ? "Co-binding neighbours" : "Partner network"} of ${esc(gene)}"></svg></div>
    <div class="netlegend small muted" id="pLegend"></div>`;
  const svg = $("#psvg"), tip = $("#tooltip"), W = 960;
  let H = 640;
  const ring = (c) => c >= 0 ? (COMP_COL[D.comp[c]] || "#b4b2a9") : "#b4b2a9";
  const specN = (x) => x[3];                                  // partner: other baits calling; neighbour: baits calling
  let cur = null;

  const build = () => {
    const nmax = +$("#pMax").value, co = $("#pCo").checked, stg = $("#pStr").checked;
    const nodes = D.nodes.slice(0, nmax + (nb ? 1 : 0)), n = nodes.length;
    const links = D.edges.filter((e) => e[0] < n && e[1] < n && ((co && e[2] > 0) || (stg && e[3] > 0)))
      .map((e) => ({ s: e[0], t: e[1], co: co && e[2] > 0 ? e[2] / 100 : 0, st: stg && e[3] > 0 ? e[3] : 0 }));
    const adj = nodes.map(() => []); links.forEach((l) => { adj[l.s].push(l.t); adj[l.t].push(l.s); });
    const comps = components(n, adj), linked = new Set(comps.flat());
    const iso = nodes.map((_, i) => i).filter((i) => !linked.has(i))
      .sort((a, b) => (nb && (a === 0) !== (b === 0) ? (a === 0 ? -1 : 1) : 0) || (nodes[a][1] - nodes[b][1]) || nodes[a][0].localeCompare(nodes[b][0]));
    const isoRows = Math.ceil(iso.length / 10);
    H = comps.length ? 640 : Math.max(150, 90 + 26 * isoRows);          // shrink the canvas when nothing is linked
    svg.setAttribute("viewBox", `0 0 ${W} ${H}`);
    const yIso = comps.length ? H - 22 - 26 * Math.max(0, isoRows - 1) : 70;
    const P = new Array(n);
    const mainBox = { x0: 50, x1: comps.length > 1 ? 690 : 900, y0: 30, y1: (iso.length ? yIso - 50 : H - 30) };
    comps.forEach((c, ci) => {
      const loc = new Map(c.map((g, i) => [g, i]));
      const ll = links.filter((l) => loc.has(l.s) && loc.has(l.t)).map((l) => ({ s: loc.get(l.s), t: loc.get(l.t), w: l.co ? 1 + l.co : 0.8 }));
      let box = mainBox;
      if (ci > 0) {                                          // smaller groups stacked in the right column
        const h = c.length > 2 ? 90 : 34, y0 = 40 + comps.slice(1, ci).reduce((a, cc) => a + (cc.length > 2 ? 90 : 34) + 26, 0);
        box = { x0: 760, x1: 910, y0, y1: y0 + h };
        if (box.y1 > mainBox.y1) box = { x0: 760, x1: 910, y0: mainBox.y1 - h, y1: mainBox.y1 };
      }
      groupLayout(c, ll, box).forEach((p, i) => { P[c[i]] = p; });
    });
    iso.forEach((g, i) => { const r = Math.floor(i / 10), j = i % 10, m = Math.min(10, iso.length - r * 10);
      P[g] = { x: W / 2 + (j - (m - 1) / 2) * 86, y: yIso + 26 * r }; });
    cur = { nodes, links, P, iso, yIso, comps };
    render();
    const ncb = links.filter((l) => l.co).length, nst = links.filter((l) => l.st).length;
    const head = qm
      ? `Your top ${num(n)} hits on the map (of ${num(D.total)}; ranked by ${esc(D.query.score)}), with ${num(ncb)} co-binding links (cosine similarity of their atlas binding profiles ≥ 0.5) and ${num(nst)} STRING links. Drawn as Fig. 6d of the paper.`
      : nb
      ? `${esc(gene)} (outlined) and its ${num(n - 1)} closest co-binding neighbours: the proteins called by the most similar set of baits (cosine similarity of atlas binding profiles ≥ 0.3), with ${num(ncb)} co-binding links (each protein's 3 strongest, cosine ≥ 0.5) and ${num(nst)} STRING links. Drawn as Fig. 6d of the paper.`
      : `${esc(gene)}: ${num(n)} of ${num(D.total)} high-confidence partners shown (fused score ≥ 0.95, on the map; ranked by fused score), ${num(ncb)} co-binding and ${num(nst)} STRING links. Built as Fig. 6d of the paper.`;
    $("#pLegend").innerHTML = `${head} Click a protein to open it; drag to move.
      <div class="leg">${Object.entries(FUNC_COL).filter(([f]) => nodes.some((x) => D.func[x[1]] === f)).map(([f, c]) => `<span><i class="sw" style="background:${c}"></i>${esc(f)}</span>`).join("")}<span class="muted">(fill = function)</span></div>
      <div class="leg">${[...new Set(nodes.map((x) => x[2]))].sort((a, b) => a - b).map((c) => `<span><i class="sw ring" style="border-color:${ring(c)}"></i>${esc(c >= 0 ? D.comp[c] : "not on the map")}</span>`).join("")}<span class="muted">(ring = compartment in the map)</span></div>
      <div class="leg"><span><i class="sw dot" style="width:15px;height:15px"></i>≤ 5 ${nb ? "" : "other "}baits calling (bold)</span><span><i class="sw dot" style="width:11px;height:11px"></i>6–30</span><span><i class="sw dot" style="width:8px;height:8px"></i>> 30</span>
      <span><i class="ln co"></i>co-bound in the atlas (cosine ≥ 0.5; width = similarity)</span><span><i class="ln st"></i>STRING (combined score ≥ 700)</span>${nb ? "" : `<span>* known non-proximity interactor of ${esc(gene)}</span>`}</div>`;
  };

  const render = () => {
    const { nodes, links, P, iso, yIso } = cur;
    let s = `<g class="links">`;
    links.forEach((l, li) => {
      const a = P[l.s], b = P[l.t];
      if (l.st) s += `<line data-l="${li}" x1="${a.x.toFixed(1)}" y1="${a.y.toFixed(1)}" x2="${b.x.toFixed(1)}" y2="${b.y.toFixed(1)}" stroke="#a9a7a0" stroke-width="1" stroke-dasharray="4 3" stroke-opacity="0.9"/>`;
      if (l.co) s += `<line data-l="${li}" x1="${a.x.toFixed(1)}" y1="${a.y.toFixed(1)}" x2="${b.x.toFixed(1)}" y2="${b.y.toFixed(1)}" stroke="#4f6f9f" stroke-width="${(0.8 + 4 * (l.co - 0.5)).toFixed(2)}" stroke-opacity="0.75"/>`;
    });
    s += `</g>`;
    if (iso.length) s += `<text x="${W / 2}" y="${(yIso - 26).toFixed(0)}" text-anchor="middle" class="sub">${cur.comps.length ? `${nb ? "proteins" : "partners"} without a co-binding or STRING link` : `no co-binding or STRING links among these ${nb ? "proteins" : "partners"}`}</text>`;
    s += `<g class="nodes">`;
    nodes.forEach((x, i) => {
      const p = P[i], q = nb && i === 0, r = q ? 10 : SPEC_R[SPEC(specN(x))], bold = q || specN(x) <= 5;
      const lab = `${esc(x[0])}${!nb && x[4] ? "*" : ""}`;
      s += `<g class="node${q ? " centre" : ""}" data-i="${i}">${q ? `<circle cx="${p.x.toFixed(1)}" cy="${p.y.toFixed(1)}" r="${r + 4.5}" fill="none" stroke="var(--ink)" stroke-width="2"/>` : ""}<circle cx="${p.x.toFixed(1)}" cy="${p.y.toFixed(1)}" r="${r}" fill="${FUNC_COL[D.func[x[1]]] || "#bdbcb6"}" stroke="${ring(x[2])}" stroke-width="2.6"/>
        <text x="${p.x.toFixed(1)}" y="${(p.y - r - (q ? 8 : 4)).toFixed(1)}" text-anchor="middle" class="halo${bold ? " b" : ""}${q ? " cl" : ""}">${lab}</text>
        <text x="${p.x.toFixed(1)}" y="${(p.y - r - (q ? 8 : 4)).toFixed(1)}" text-anchor="middle" class="${bold ? "b" : ""}${q ? " cl" : ""}">${lab}</text></g>`;
    });
    svg.innerHTML = s + `</g>`;
  };

  const info = (i) => {
    const x = cur.nodes[i], k = cur.links.filter((l) => l.s === i || l.t === i);
    const ks = k.filter((l) => l.st).length;
    return `<b>${esc(x[0])}</b>${!nb && x[4] ? ` <span class="muted">(known non-proximity interactor)</span>` : ""}<br>${esc(D.func[x[1]])} · <span class="muted">${esc(x[2] >= 0 ? D.comp[x[2]] : "not on the map")}</span>
      <br>${qm ? `your ${esc(D.query.score)} ${(x[5] / 100).toFixed(2)}; called by ${num(x[3])} atlas bait${x[3] === 1 ? "" : "s"}` : nb ? (i === 0 ? "query protein" : `co-binding similarity to ${esc(gene)} ${(x[5] / 100).toFixed(2)}`) : `best fused score ${(x[5] / 100).toFixed(2)}`}${qm ? "" : `; called by ${num(x[3])} ${nb ? "" : "other "}bait${x[3] === 1 ? "" : "s"}`}
      <br>${k.filter((l) => l.co).length} co-binding, ${ks} STRING link${ks === 1 ? "" : "s"}`;
  };
  let drag = null, moved = false;
  const pt = (ev) => { const r = svg.getBoundingClientRect(); return { x: (ev.clientX - r.left) * W / r.width, y: (ev.clientY - r.top) * H / r.height }; };
  const hilite = (i) => {
    svg.classList.toggle("focus", i != null);
    svg.querySelectorAll(".node.hi, line.hi").forEach((e) => e.classList.remove("hi"));
    if (i == null) return;
    const nbs = new Set([i]);
    cur.links.forEach((l, li) => { if (l.s === i || l.t === i) { nbs.add(l.s); nbs.add(l.t); svg.querySelectorAll(`line[data-l="${li}"]`).forEach((e) => e.classList.add("hi")); } });
    nbs.forEach((j) => svg.querySelector(`.node[data-i="${j}"]`).classList.add("hi"));
  };
  svg.addEventListener("pointerdown", (ev) => { const n = ev.target.closest(".node"); if (!n) return; drag = +n.dataset.i; moved = false; svg.setPointerCapture(ev.pointerId); });
  svg.addEventListener("pointermove", (ev) => {
    if (drag != null) { const p = pt(ev); cur.P[drag] = { x: Math.max(15, Math.min(W - 15, p.x)), y: Math.max(15, Math.min(H - 10, p.y)) }; moved = true; render(); hilite(drag); tip.hidden = true; return; }
    const n = ev.target.closest(".node"); if (!n) { hilite(null); tip.hidden = true; return; }
    const i = +n.dataset.i; hilite(i); tip.hidden = false; tip.innerHTML = info(i);
    tip.style.left = ev.clientX + 14 + "px"; tip.style.top = ev.clientY + 10 + "px";
  });
  svg.addEventListener("pointerup", () => { const i = drag; drag = null; if (i != null && !moved && !(nb && i === 0)) { tip.hidden = true; location.hash = `#/gene/${encodeURIComponent(cur.nodes[i][0])}?tab=net`; } });
  svg.addEventListener("pointerleave", () => { if (drag == null) { hilite(null); tip.hidden = true; } });
  ["#pMax", "#pCo", "#pStr"].forEach((id) => $(id).addEventListener("change", build));
  const save = (name, text, type) => { const a = document.createElement("a"); a.href = URL.createObjectURL(new Blob([text], { type })); a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000); };
  $("#pTsv").addEventListener("click", () => {
    const rows = [`protein\tfunction_class\tcompartment\t${nb ? "baits_calling\tsimilarity_to_query" : "other_baits_calling\tknown_non_PL_interactor\tbest_fused_score"}\tlinked_to\tlink_type`];
    cur.nodes.forEach((x, i) => {
      const ls = cur.links.filter((l) => l.s === i || l.t === i);
      const to = ls.map((l) => cur.nodes[l.s === i ? l.t : l.s][0]).join(";"), ty = ls.map((l) => [l.co ? `co-binding ${l.co.toFixed(2)}` : "", l.st ? `STRING ${l.st}` : ""].filter(Boolean).join("+")).join(";");
      rows.push([x[0], D.func[x[1]], x[2] >= 0 ? D.comp[x[2]] : "", x[3], nb ? (x[5] / 100).toFixed(2) : (x[4] ? "yes" : "no"), ...(nb ? [] : [(x[5] / 100).toFixed(2)]), to, ty].join("\t"));
    });
    save(`${gene}_${nb ? "cobinding_neighbours" : "partner_network"}.tsv`, rows.join("\n") + "\n", "text/tab-separated-values");
  });
  $("#pSvg").addEventListener("click", () => {
    const cs = getComputedStyle(document.documentElement);
    let x = svg.outerHTML.replace(/var\(--([a-z0-9]+)\)/g, (m, v) => cs.getPropertyValue(`--${v}`).trim() || "#888");
    x = x.replace("<svg ", `<svg xmlns="http://www.w3.org/2000/svg" font-family="Helvetica, Arial, sans-serif" font-size="10" `);
    save(`${gene}_${nb ? "cobinding_neighbours" : "partner_network"}.svg`, x, "image/svg+xml");
  });
  build();
}

/* Network tab. Views: "Partners as bait" (baits with >= 2 high-confidence partners; Fig. 6d), "Co-binding
   neighbours" (every binding protein; Fig. 6d style) and "Bait–partner links" (the original star view). */
async function networkTab(gene) {
  const el = $("#tab");
  el.innerHTML = `<p class="muted">Loading network…</p>`;
  const entry = (typeof GENESET !== "undefined" && GENESET) ? GENESET.get(gene.toUpperCase()) : null;
  const isBait = !entry || entry[1], isProt = !entry || entry[2];
  const [P, Nb] = await Promise.all([isBait ? getJSON(`data/partnernet/${safe(gene)}.json`) : null,
                                     isProt ? getJSON(`data/neighbournet/${safe(gene)}.json`) : null]);
  const views = [];
  if (P && P.shown >= 2) views.push(["p", "Partners as bait (as Fig. 6d)"]);
  if (Nb && Nb.nodes.length >= 2) views.push(["n", "Co-binding neighbours"]);
  views.push(["e", "Bait–partner links"]);
  el.innerHTML = `<div class="tabs sub">${views.map(([v, l]) => `<button data-v="${v}">${l}</button>`).join("")}</div><div id="netview"></div>`;
  const view = $("#netview");
  const show = (v) => {
    el.querySelectorAll(".tabs.sub button").forEach((b) => b.classList.toggle("on", b.dataset.v === v));
    if (v === "p") figNetTab(gene, view, P, "partner"); else if (v === "n") figNetTab(gene, view, Nb, "neighbour"); else egoTab(gene, view);
  };
  el.querySelectorAll(".tabs.sub button").forEach((b) => b.addEventListener("click", () => show(b.dataset.v)));
  show(views[0][0]);
}
