/* "Query your data": project a new proximity-labelling experiment into the atlas, entirely in the browser.
   Port of Scripts/BaitInteractomes/atlas_query.py (same rules; parity checked by tests/query_parity.js).
   Data: data/query/atlas_map.json (export_data.py query). Nothing the user loads leaves the browser. */
"use strict";

/* ====================================================================== engine (no DOM; also runs in Node) */
const QE = (() => {
  const BACKGROUND = new Set(["PC", "PCCA", "PCCB", "MCCC1", "MCCC2", "ACACA", "ACACB"]);
  const EPS = 0.01, MIN_MAPPED = 20, EDGE = 0.5, NET_TOP = 60;
  const NO_PRED = "No prediction";
  // [format, gene columns, score column, score kind, adj. P column, call rule]
  const FORMATS = [
    ["ProxLabToolkit", ["prey", "Protein", "Gene"], "max_logFC", "logfc", "FinaladjP_FisherCorrected", "toolkit"],
    ["SAINTexpress", ["PreyGene", "Prey"], "AvgP", "other", "BFDR", "p"],
    ["limma", ["gene", "Gene", "genes", "ID", "Protein"], "logFC", "logfc", "adj.P.Val", "p_lfc"],
    ["MSstats", ["Protein", "gene"], "log2FC", "logfc", "adj.pvalue", "p_lfc"],
    ["proDA", ["name", "gene", "Protein"], "diff", "logfc", "adj_pval", "p_lfc"]];
  const GENE_FALLBACK = ["gene", "Gene", "gene_symbol", "Gene names", "Gene.names", "GeneName", "symbol", "Symbol", "prey",
    "Prey", "PreyGene", "protein", "Protein", "Protein IDs", "Majority protein IDs", "Accession", "uniprot"];
  const CMP_COLS = ["comparison_id", "comparison", "Bait", "contrast", "Label"];
  const ACC_RX = /^(?:[OPQ][0-9][A-Z0-9]{3}[0-9]|[A-NR-Z][0-9](?:[A-Z][A-Z0-9]{2}[0-9]){1,2})(?:-\d+)?$/;

  /* ---------- parsing ---------- */
  function parseText(text) {
    const lines = text.replace(/\r\n?/g, "\n").split("\n").filter((l) => l.trim().length);
    if (!lines.length) return { header: [], rows: [] };
    const first = lines[0];
    const delim = first.includes("\t") ? "\t" : (first.split(",").length > 1 ? "," : (first.split(";").length > 1 ? ";" : null));
    if (!delim) {                                            // one column: a gene list (header kept only if it looks like one)
      const vals = lines.flatMap((l) => l.trim().split(/[\s,;]+/)).filter(Boolean);
      const hdr = /^(gene|genes|symbol|protein|proteins|prey|id|accession)s?$/i.test(vals[0]) ? vals.shift() : "gene";
      return { header: [hdr], rows: vals.map((v) => [v]) };
    }
    const split = (l) => {
      if (delim !== "," || !l.includes('"')) return l.split(delim);
      const out = []; let cur = "", q = false;
      for (let i = 0; i < l.length; i++) {
        const c = l[i];
        if (q) { if (c === '"') { if (l[i + 1] === '"') { cur += '"'; i++; } else q = false; } else cur += c; }
        else if (c === '"') q = true; else if (c === ",") { out.push(cur); cur = ""; } else cur += c;
      }
      out.push(cur); return out;
    };
    const header = split(first).map((h) => h.trim().replace(/^"|"$/g, ""));
    const rows = lines.slice(1).map((l) => split(l).map((x) => x.trim().replace(/^"|"$/g, "")));
    return { header, rows };
  }

  /* default options for a table: detected format and columns */
  function detect(header, rows) {
    const has = (c) => header.includes(c);
    const o = { format: "custom", gene: null, score: null, p: null, called: null, kind: null, rule: null,
                fdr: 0.05, minScore: null, comparisonCol: null, comparison: null, bait: "" };
    for (const [name, gcols, sc, kind, pc, rule] of FORMATS) {
      if (has(sc) && has(pc)) { Object.assign(o, { format: name, score: sc, kind, p: pc, rule }); o.gene = gcols.find(has) || null; break; }
    }
    o.gene = o.gene || GENE_FALLBACK.find(has) || header[0];
    if (!o.kind) o.kind = o.score && /log|fc|diff/i.test(o.score) ? "logfc" : "other";
    const cc = CMP_COLS.find(has);
    if (cc) {
      const i = header.indexOf(cc), vals = [...new Set(rows.map((r) => r[i]))];
      if (vals.length > 1) { o.comparisonCol = cc; o.comparison = vals[0]; }
    }
    for (const bc of ["bait_gene", "Bait"]) {
      if (has(bc)) { const i = header.indexOf(bc), v = [...new Set(rows.map((r) => r[i]))]; if (v.length === 1) o.bait = v[0]; }
    }
    return o;
  }

  const numv = (x) => { if (x == null || x === "" || /^(na|nan|null|none)$/i.test(x)) return NaN; const v = Number(x); return Number.isFinite(v) ? v : NaN; };
  const firstId = (x) => {
    if (x == null) return null;
    let s = String(x).trim().split(/[;,\s]/)[0];
    if (s.includes("|")) { const p = s.split("|"); s = p.length > 1 ? p[1] : p[0]; }
    return s || null;
  };

  /* -> {t: [{input_id, gene, score, adjP, called}], info} (as atlas_query.read_table) */
  function standardise(header, rows, o, A) {
    const col = (c) => (c ? header.indexOf(c) : -1);
    let R = rows;
    const drop = { rows_in_file: rows.length };
    if (o.comparisonCol && o.comparison != null) { const i = col(o.comparisonCol); R = R.filter((r) => r[i] === o.comparison); drop.other_comparisons = rows.length - R.length; }
    const gi = col(o.gene), si = col(o.score), pi = col(o.p), ci = col(o.called), ni = col("n_methods_hit");
    const info = { format: o.format, gene_col: o.gene, score_col: o.score || "", score_kind: o.kind, p_col: o.p || "" };
    const ms = o.minScore;
    let t = R.map((r) => ({ input_id: String(r[gi] ?? ""), score: si >= 0 ? numv(r[si]) : NaN, adjP: pi >= 0 ? numv(r[pi]) : NaN }));
    if (ci >= 0) {
      t.forEach((x, k) => { x.called = ["true", "1", "yes", "y", "+"].includes(String(R[k][ci]).toLowerCase()); });
      info.call_rule = `column ${o.called}`;
    } else if (o.rule === "toolkit" && pi >= 0 && si >= 0) {
      const m = ms == null ? 0.25 : ms;
      t.forEach((x, k) => { const nm = ni >= 0 ? numv(R[k][ni]) : 3; x.called = x.adjP <= o.fdr && x.score > m && nm >= 3; });
      info.call_rule = `adj. P <= ${o.fdr}, log2FC > ${m}, >= 3 tests`;
    } else if (pi >= 0) {
      const m = ms == null ? (o.kind === "logfc" ? 0.25 : null) : ms;
      t.forEach((x) => { x.called = x.adjP <= o.fdr && (si >= 0 && m != null ? x.score > m : true); });
      info.call_rule = `${o.p} <= ${o.fdr}` + (si >= 0 && m != null ? `, ${o.score} > ${m}` : "");
    } else if (si >= 0 && ms != null) {
      t.forEach((x) => { x.called = x.score > ms; });
      info.call_rule = `${o.score} > ${ms}`;
    } else {
      t.forEach((x) => { x.called = true; });
      info.call_rule = "all rows are calls";
    }
    const ids = t.map((x) => firstId(x.input_id));
    const fracAcc = ids.filter((x) => x && ACC_RX.test(x)).length / Math.max(1, ids.length);
    info.identifiers = fracAcc > 0.5 ? "UniProt accession" : "gene symbol";
    let unm = 0;
    t.forEach((x, k) => {
      // accessions the atlas does not know are kept under their accession (not on the map), not dropped
      if (fracAcc > 0.5) { const a = ids[k] ? ids[k].replace(/-\d+$/, "") : null, g = a ? A.acc[a] : null; x.gene = g || a; if (a && !g) unm++; }
      else x.gene = ids[k];
    });
    if (fracAcc > 0.5) info.accessions_unmapped = unm;
    const bait = (o.bait || "").trim();
    const n0 = t.length;
    drop.no_identifier = t.filter((x) => !x.gene).length;
    drop.bait = t.filter((x) => x.gene && x.gene === bait).length;
    drop.biotin_carboxylases = t.filter((x) => x.gene && BACKGROUND.has(x.gene)).length;
    t = t.filter((x) => x.gene && !BACKGROUND.has(x.gene) && x.gene !== bait);
    // one row per gene: called first, then highest score (stable, NaN last)
    t.sort((a, b) => (b.called - a.called) || cmpDesc(a.score, b.score));
    const seen = new Set();
    const n1 = t.length;
    t = t.filter((x) => (seen.has(x.gene) ? false : (seen.add(x.gene), true)));
    drop.duplicates = n1 - t.length;
    drop.used = t.length;
    info.rows_dropped = drop;
    info.has_background = t.some((x) => !x.called);
    return { t, info };
  }
  const cmpDesc = (a, b) => (isNaN(a) ? (isNaN(b) ? 0 : 1) : isNaN(b) ? -1 : b - a);

  /* ---------- statistics ---------- */
  const LF = [0];
  const lfact = (n) => { for (let i = LF.length; i <= n; i++) LF[i] = LF[i - 1] + Math.log(i); return LF[n]; };
  function fisher(a, b, c, d) {                              // two-sided, as scipy.stats.fisher_exact
    const n = a + b + c + d, r1 = a + b, c1 = a + c;
    const lp = (x) => lfact(r1) + lfact(n - r1) + lfact(c1) + lfact(n - c1) - lfact(n) - lfact(x) - lfact(r1 - x) - lfact(c1 - x) - lfact(n - r1 - c1 + x);
    const lo = Math.max(0, c1 - (n - r1)), hi = Math.min(r1, c1), p0 = lp(a);
    let p = 0;
    for (let x = lo; x <= hi; x++) { const q = lp(x); if (q <= p0 + 1e-7) p += Math.exp(q); }
    const or = b * c === 0 ? (a * d === 0 ? NaN : Infinity) : (a * d) / (b * c);
    return [or, Math.min(1, p)];
  }
  function bh(p) {
    const n = p.length, o = p.map((v, i) => [v, i]).sort((x, y) => x[0] - y[0]), q = new Array(n);
    let m = 1;
    for (let k = n - 1; k >= 0; k--) { m = Math.min(m, (o[k][0] * n) / (k + 1)); q[o[k][1]] = m; }
    return q;
  }
  function pct(x) {                                           // percentile rank in (0, 1], 1 = highest (average ties)
    const n = x.length, idx = x.map((v, i) => [v, i]).sort((a, b) => b[0] - a[0]), r = new Array(n);
    for (let i = 0; i < n;) { let j = i; while (j + 1 < n && idx[j + 1][0] === idx[i][0]) j++; const av = (i + j) / 2 + 1; for (let k = i; k <= j; k++) r[idx[k][1]] = av; i = j + 1; }
    return r.map((v) => (n - v + 1) / n);
  }
  function quantile(x, q) {                                  // numpy linear
    const a = [...x].sort((u, v) => u - v), h = (a.length - 1) * q, lo = Math.floor(h);
    return lo + 1 < a.length ? a[lo] + (h - lo) * (a[lo + 1] - a[lo]) : a[lo];
  }
  function solve(M, v) {                                     // small dense linear system (Gaussian elimination, pivoting)
    const n = v.length, A = M.map((r, i) => [...r, v[i]]);
    for (let c = 0; c < n; c++) {
      let p = c; for (let r = c + 1; r < n; r++) if (Math.abs(A[r][c]) > Math.abs(A[p][c])) p = r;
      [A[c], A[p]] = [A[p], A[c]];
      const d = A[c][c] || 1e-300;
      for (let r = 0; r < n; r++) if (r !== c) { const f = A[r][c] / d; for (let k = c; k <= n; k++) A[r][k] -= f * A[c][k]; }
    }
    return A.map((r, i) => r[n] / (r[i] || 1e-300));
  }
  function nnls(AtA, Atb) {                                  // Lawson-Hanson on the normal equations
    const K = Atb.length, x = new Array(K).fill(0), P = new Array(K).fill(false);
    const tol = 1e-10 * Math.max(1, ...Atb.map(Math.abs));
    const grad = () => Atb.map((b, i) => b - AtA[i].reduce((s, a, j) => s + a * x[j], 0));
    for (let it = 0; it < 3 * K; it++) {
      const w = grad();
      let j = -1, best = tol;
      for (let i = 0; i < K; i++) if (!P[i] && w[i] > best) { best = w[i]; j = i; }
      if (j < 0) break;
      P[j] = true;
      for (let inner = 0; inner < 3 * K; inner++) {
        const idx = [...Array(K).keys()].filter((i) => P[i]);
        const zP = solve(idx.map((i) => idx.map((k) => AtA[i][k])), idx.map((i) => Atb[i]));
        const z = new Array(K).fill(0); idx.forEach((i, k) => { z[i] = zP[k]; });
        if (idx.every((i) => z[i] > 0)) { for (let i = 0; i < K; i++) x[i] = z[i]; break; }
        let alpha = Infinity;
        idx.forEach((i) => { if (z[i] <= 0) alpha = Math.min(alpha, x[i] / (x[i] - z[i])); });
        for (let i = 0; i < K; i++) x[i] += alpha * (z[i] - x[i]);
        idx.forEach((i) => { if (Math.abs(x[i]) < 1e-12) { P[i] = false; x[i] = 0; } });
      }
    }
    return x;
  }

  /* ---------- the atlas ---------- */
  function prepare(J) {
    const K = J.K, n = J.genes.length, nb = J.baits.length;
    const W = J.W, H = J.H;
    const gi = new Map(J.genes.map((g, i) => [g, i])), pi = new Map(J.pool.map((g, i) => [g, i]));
    const share = new Float64Array(n * K), assign = new Int32Array(n);
    for (let i = 0; i < n; i++) {
      let s = 0, best = 0; for (let k = 0; k < K; k++) s += W[i * K + k];
      for (let k = 0; k < K; k++) { share[i * K + k] = s > 0 ? W[i * K + k] / s : 0; if (share[i * K + k] > share[i * K + best]) best = k; }
      assign[i] = J.assign ? J.assign[i] : best;                // exported from unrounded weights
    }
    const AtA = [...Array(K)].map(() => new Array(K).fill(0));
    for (let i = 0; i < n; i++) for (let a = 0; a < K; a++) { const v = W[i * K + a]; if (v) for (let b = 0; b < K; b++) AtA[a][b] += v * W[i * K + b]; }
    const hnorm = new Float64Array(nb);
    for (let j = 0; j < nb; j++) { let s = 0; for (let k = 0; k < K; k++) s += H[k * nb + j] ** 2; hnorm[j] = Math.sqrt(s); }
    const partners = J.partners.map((ix) => new Set(ix.map((i) => J.pool[i])));
    const string = new Map();
    for (let k = 0; k < J.string.length; k += 3) string.set(J.string[k] * 100000 + J.string[k + 1], J.string[k + 2]);
    return { ...J, n, nb, gi, pi, share, assign, AtA, hnorm, partnerSets: partners, stringMap: string,
             nbOf: (g) => (gi.has(g) ? J.comps[assign[gi.get(g)]] : null) };
  }

  function query(t, A, info, opt = {}) {
    const K = A.K, res = {}, warn = [];
    info = { ...info };
    t = t.map((x) => { const c = A.nbOf(x.gene); return { ...x, mapped: !!c, component: c ? c[0] : null, neighbourhood: c ? c[1] : null, compartment: c ? c[2] : null }; });
    const calls = t.filter((x) => x.called);
    let bg, bgMode;
    if (info.has_background) { bg = t.filter((x) => x.mapped); bgMode = "tested proteins in the experiment"; }
    else {
      const cs = new Map(calls.map((x) => [x.gene, x]));
      bg = A.genes.map((g) => { const c = A.nbOf(g), x = cs.get(g); return { gene: g, called: !!x, score: x ? x.score : NaN, mapped: true, component: c[0], neighbourhood: c[1], compartment: c[2] }; });
      bgMode = "all atlas map proteins (no tested background given)";
      warn.push("No non-called rows: enrichment uses the whole map as background, which favours abundant, commonly detected proteins. Include all tested proteins for a proper background.");
    }
    const bge = bg.filter((x) => x.compartment && !x.compartment.startsWith(NO_PRED));
    const nMap = calls.filter((x) => x.mapped).length;
    if (nMap < MIN_MAPPED) warn.push(`Only ${nMap} calls are on the atlas map (fewer than ${MIN_MAPPED}); placement and nearest baits are unreliable.`);

    // 1 neighbourhood enrichment
    const nc = bge.filter((x) => x.called).length, nn = bge.length - nc, grp = new Map();
    bge.forEach((x) => { if (!grp.has(x.neighbourhood)) grp.set(x.neighbourhood, { c: 0, t: 0, comp: x.compartment, id: x.component }); const g = grp.get(x.neighbourhood); g.t++; if (x.called) g.c++; });
    let enr = [...grp.entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1)).map(([nbh, g]) => {
      const [or, p] = fisher(g.c, g.t - g.c, nc - g.c, nn - (g.t - g.c));
      return { component: g.id, neighbourhood: nbh, compartment: g.comp, called: g.c, tested: g.t, frac_called: g.c / Math.max(1, nc), frac_tested: g.t / bge.length, odds_ratio: or, P: p };
    });
    const q = bh(enr.map((e) => e.P));
    enr.forEach((e, i) => { e.FDR = q[i]; e.fold = e.frac_called / e.frac_tested; });
    enr.sort((a, b) => b.fold - a.fold);
    res.enrichment = enr;

    // 2 placement (NNLS of the call profile on the protein weights)
    const cm = calls.filter((x) => x.mapped);
    const allScore = cm.length && cm.every((x) => !isNaN(x.score));
    let s;
    if (info.score_kind === "logfc" && allScore) { const q95 = quantile(cm.map((x) => x.score), 0.95); s = cm.map((x) => Math.min(1, Math.max(0, x.score / q95))); }
    else if (allScore) s = pct(cm.map((x) => x.score));
    else s = cm.map(() => 1);
    const Atb = new Array(K).fill(0);
    cm.forEach((x, k) => { const i = A.gi.get(x.gene); for (let c = 0; c < K; c++) Atb[c] += A.W[i * K + c] * s[k]; });
    const coef = nnls(A.AtA, Atb), tot = coef.reduce((u, v) => u + v, 0);
    const pl = A.comps.map((c, k) => ({ component: c[0], neighbourhood: c[1], compartment: c[2], weight: coef[k], share: tot > 0 ? coef[k] / tot : 0 }))
      .sort((a, b) => b.share - a.share);
    res.placement = pl;
    const top = pl.find((x) => !x.compartment.startsWith(NO_PRED));
    info.placement_top_neighbourhood = top && tot > 0 ? top.neighbourhood : null;
    info.placement_top_compartment = top && tot > 0 ? top.compartment : null;

    // 3 nearest baits
    const Q = new Set(calls.map((x) => x.gene)), cn = Math.sqrt(coef.reduce((u, v) => u + v * v, 0));
    let near = A.baits.map((b, j) => {
      const P = A.partnerSets[j]; let sh = 0; for (const g of Q) if (P.has(g)) sh++;
      let dot = 0; for (let k = 0; k < K; k++) dot += coef[k] * A.H[k * A.nb + j];
      return { bait: b, n_partners: P.size, shared: sh, overlap: sh / Math.sqrt(Math.max(1, P.size) * Math.max(1, Q.size)), profile_cosine: dot / (cn * A.hnorm[j] + 1e-12) };
    });
    const rankMin = (key) => { const v = near.map((x) => x[key]).sort((a, b) => b - a); near.forEach((x) => { let lo = 0, hi = v.length; while (lo < hi) { const m = (lo + hi) >> 1; if (v[m] > x[key]) lo = m + 1; else hi = m; } x[`rank_${key === "overlap" ? "overlap" : "cosine"}`] = lo + 1; }); };
    rankMin("overlap"); rankMin("profile_cosine");
    near.sort((a, b) => b.overlap - a.overlap);
    res.nearest = near;

    // 4 candidate ranking
    if (calls.some((x) => !isNaN(x.score))) {
      const m = bg.length, isc = bg.map((x) => (x.called ? 1 : 0)), sc = new Array(K).fill(0), st = new Array(K).fill(0);
      let ncall = 0;
      const rowsS = bg.map((x) => { const i = A.gi.get(x.gene); return A.share.subarray(i * K, i * K + K); });
      rowsS.forEach((r, k) => { for (let c = 0; c < K; c++) { st[c] += r[c]; if (isc[k]) sc[c] += r[c]; } ncall += isc[k]; });
      const atlas = new Map();
      rowsS.forEach((r, k) => {
        let v = 0;
        for (let c = 0; c < K; c++) {
          const mc = (sc[c] - r[c] * isc[k]) / Math.max(1, ncall - isc[k]), mt = (st[c] - r[c]) / (m - 1);
          v += Math.max(0, Math.log2((mc + EPS) / (mt + EPS))) * r[c];
        }
        atlas.set(bg[k].gene, v);
      });
      res.profile = A.comps.map((c, k) => ({ component: c[0], neighbourhood: c[1], log2_enrichment: Math.max(0, Math.log2((sc[k] / ncall + EPS) / (st[k] / m + EPS))) }))
        .sort((a, b) => b.log2_enrichment - a.log2_enrichment);
      const r = calls.map((x) => {
        const p = A.pi.get(x.gene), ncl = p != null ? A.n_call[p] : 0, nq = p != null ? A.n_quant[p] : 0;
        return { gene: x.gene, score: x.score, adjP: x.adjP, mapped: x.mapped, component: x.component, neighbourhood: x.neighbourhood, compartment: x.compartment,
                 n_bait_calls: ncl, n_bait_quantified: nq, frac_other_baits: nq ? ncl / nq : NaN, atlas_score: atlas.has(x.gene) ? atlas.get(x.gene) : NaN,
                 fcls: p != null ? A.fcls[p] : -1 };
      });
      const byScore = r.map((x, i) => [x.score, i]).sort((a, b) => cmpDesc(a[0], b[0]));
      byScore.forEach(([, i], k) => { r[i].rank_A_score = k + 1; });
      const byRare = r.map((x, i) => i).sort((a, b) => {
        const fa = r[a].frac_other_baits, fb = r[b].frac_other_baits;
        if (isNaN(fa) !== isNaN(fb)) return isNaN(fa) ? 1 : -1;
        return (isNaN(fa) ? 0 : fa - fb) || cmpDesc(r[a].score, r[b].score);
      });
      byRare.forEach((i, k) => { r[i].rank_B_rarity = k + 1; });
      const mp = r.filter((x) => !isNaN(x.atlas_score));
      const p1 = pct(mp.map((x) => x.score)), p2 = pct(mp.map((x) => x.atlas_score));
      mp.forEach((x, k) => { x.combined = (p1[k] + p2[k]) / 2; });
      mp.map((x, i) => [x.combined, i]).sort((a, b) => b[0] - a[0]).forEach(([, i], k) => { mp[i].rank_C_atlas = k + 1; });
      r.forEach((x) => { x.unmapped = isNaN(x.atlas_score); });
      r.sort((a, b) => (a.unmapped - b.unmapped) || ((a.rank_C_atlas ?? 1e9) - (b.rank_C_atlas ?? 1e9)) || (a.rank_A_score - b.rank_A_score));
      res.ranking = r;
    }

    // 5 co-binding network of the top calls (the query bait's own atlas column left out)
    const topCalls = (allScore ? [...cm].sort((a, b) => cmpDesc(a.score, b.score)) : cm).slice(0, opt.netTop || NET_TOP);
    const bcol = A.baits.indexOf((opt.bait || "").trim());
    const vecs = topCalls.map((x) => {
      const b = A.bind[A.gi.get(x.gene)], v = new Map();
      for (let k = 0; k < b.length; k += 2) if (b[k] !== bcol) v.set(b[k], b[k + 1] / 1000);
      let nrm = 0; v.forEach((y) => { nrm += y * y; }); return { v, nrm: Math.sqrt(nrm) || 1 };
    });
    const edges = [];
    for (let i = 0; i < topCalls.length; i++) for (let j = i + 1; j < topCalls.length; j++) {
      let d = 0; const [a, b] = vecs[i].v.size < vecs[j].v.size ? [vecs[i], vecs[j]] : [vecs[j], vecs[i]];
      a.v.forEach((y, k) => { const z = b.v.get(k); if (z) d += y * z; });
      const cos = d / (vecs[i].nrm * vecs[j].nrm);
      const gi1 = A.gi.get(topCalls[i].gene), gi2 = A.gi.get(topCalls[j].gene);
      const sg = A.stringMap.get(Math.min(gi1, gi2) * 100000 + Math.max(gi1, gi2)) || 0;
      if (cos >= EDGE || sg) edges.push([i, j, cos >= EDGE ? Math.round(cos * 100) : 0, sg]);
    }
    res.network = { nodes: topCalls, edges };

    info.rows = t.length; info.called = calls.length; info.mapped_calls = nMap;
    info.mapped_calls_with_prediction = nc; info.background = bgMode; info.background_size = bge.length;
    info.warnings = warn;
    res.info = info; res.table = t;
    return res;
  }

  return { parseText, detect, standardise, prepare, query, fisher, bh, pct, nnls, FORMATS, MIN_MAPPED };
})();
if (typeof module !== "undefined") module.exports = QE;

/* ====================================================================== page (#/query) */
/* reliability notes and the benchmark panel: project hold-out benchmark (atlas_query_benchmark.py; each published
   comparison projected onto a map refitted without its own project). Numbers: data/query/benchmark.json
   (export_data.py querybench, from the source data of the supplementary figure). */
let QBENCH = null;
const BENCH_ROWS = [
  ["ProxLabToolkit default", "ProxLabToolkit (default call)"], ["ProxLabToolkit (matched)", "ProxLabToolkit*"],
  ["SAINTexpress-int (matched)", "SAINTexpress (intensity)*"], ["SAINTexpress-spc (matched)", "SAINTexpress (spectral counts)*"],
  ["Limma (matched)", "limma*"], ["proDA (matched)", "proDA*"]];
const FORMAT_ROW = { ProxLabToolkit: "ProxLabToolkit default", SAINTexpress: "SAINTexpress-int (matched)", limma: "Limma (matched)", proDA: "proDA (matched)" };
const pc = (x) => (x == null ? "–" : `${Math.round(x * 100)}%`);
const bget = (tab, inp, key) => (QBENCH ? QBENCH[tab].find((r) => r[0] === inp && r[1] === key) : null);

function qReliability(I) {
  if (!QBENCH) return "";
  const n = I.mapped_calls, ds = QBENCH.downsampling.filter((r) => r[1] === "correct_uniprot");
  const near = ds.reduce((b, r) => (Math.abs(Math.log(r[0] / Math.max(n, 1))) < Math.abs(Math.log(b[0] / Math.max(n, 1))) ? r : b), ds[0]);
  const row = FORMAT_ROW[I.format];
  const acc = bget("placement", row || "ProxLabToolkit default", "UniProt, all baits");
  const sim = bget("similar", row || "ProxLabToolkit default", "Known interactor of the bait");
  const src = row ? ` with ${BENCH_ROWS.find((b) => b[0] === row)[1].replace("*", "")} input` : "";
  return `<b>How reliable is this?</b> In a hold-out test (${num(QBENCH.comparisons)} published experiments from ${QBENCH.projects} studies, each projected
    onto an atlas rebuilt without its own study), the placement${src} matched the bait's UniProt location for ${pc(acc[2])} of experiments
    (chance ${pc(acc[5])}), including baits never profiled before; with about ${near[0]} hits on the map it was ${pc(near[2])}.
    Among the 10 most similar atlas baits, ${pc(sim[2])} were known physical interactors of the bait (chance ${pc(sim[3])}).
    <a href="" onclick="const d=document.getElementById('qBench'); d.open=true; d.scrollIntoView({block:'start'}); return false;">Details</a>`;
}

function qRankingNote(I) {
  const base = `Score rank, rarity among atlas baits, and an atlas context score (how well a hit's neighbourhood profile matches the neighbourhoods
    enriched among your other hits). Atlas context adds information alongside your own statistics; it is not a better ranking of true interactors.`;
  if (!QBENCH) return base;
  const f = (inp, lab) => bget("ranking", inp, lab);
  if (I.format === "SAINTexpress") {
    const k = f("SAINTexpress-int (matched)", "Known non-proximity interactor"), r = f("SAINTexpress-int (matched)", "Called for the same bait in another project");
    return `${base} <b>With SAINTexpress input in particular</b>, adding atlas context lowered the ranks of known interactors in the hold-out test
      (average precision ${fmt(k[7])} → ${fmt(k[8])}) and did not reliably help with partners replicated in other studies (${fmt(r[7])} → ${fmt(r[8])}): rank by your SAINT score.`;
  }
  const row = FORMAT_ROW[I.format] || "ProxLabToolkit default";
  const r = f(row, "Called for the same bait in another project"), k = f(row, "Known non-proximity interactor");
  return `${base} In the hold-out test${FORMAT_ROW[I.format] ? "" : " (ProxLabToolkit input)"}, adding context raised the ranks of partners replicated in other studies
    (average precision ${fmt(r[7])} → ${fmt(r[8])}) but slightly lowered those of known non-proximity interactors (${fmt(k[7])} → ${fmt(k[8])}).`;
}

function qBenchPanel() {
  const el = document.getElementById("qBenchBody");
  if (!el || !QBENCH) return;
  const P = (inp, m) => bget("placement", inp, m), S = (inp) => bget("similar", inp, "Known interactor of the bait");
  const R = (inp, lab) => bget("ranking", inp, lab);
  const d = (x) => (x == null ? "–" : `${x[2] > 0 ? "+" : x[2] < 0 ? "−" : ""}${Math.abs(x[2]).toFixed(3)}`);
  const ch = P("ProxLabToolkit default", "UniProt, all baits"), chH = P("ProxLabToolkit default", "HPA, all baits"), chS = S("ProxLabToolkit default");
  el.innerHTML = `<p class="small">Each of ${num(QBENCH.comparisons)} published comparisons (${QBENCH.projects} studies) was projected onto an atlas rebuilt
    without its own study, exactly as your data are projected here. Placement is correct when the top neighbourhood's compartment is among the bait's
    UniProt or Human Protein Atlas locations.</p>
    <div class="tablewrap"><table><thead><tr><th>Hits from</th><th class="num">Placement, UniProt</th><th class="num">new baits</th><th class="num">HPA</th>
      <th class="num">Similar baits that are known interactors</th><th class="num">Atlas context: replicated partners (Δ AP)</th><th class="num">Atlas context: known interactors (Δ AP)</th></tr></thead><tbody>
    ${BENCH_ROWS.map(([k, lab]) => `<tr><td>${k === "ProxLabToolkit default" ? `<b>${esc(lab)}</b>` : esc(lab)}</td>
      <td class="num">${pc(P(k, "UniProt, all baits")[2])}</td><td class="num">${pc(P(k, "UniProt, new baits")[2])}</td><td class="num">${pc(P(k, "HPA, all baits")[2])}</td>
      <td class="num">${pc(S(k)[2])}</td><td class="num">${d(R(k, "Called for the same bait in another project"))}</td><td class="num">${d(R(k, "Known non-proximity interactor"))}</td></tr>`).join("")}
    <tr class="muted"><td>chance</td><td class="num">${pc(ch[5])}</td><td class="num"></td><td class="num">${pc(chH[5])}</td><td class="num">${pc(chS[3])}</td><td class="num">0</td><td class="num">0</td></tr>
    </tbody></table></div>
    <p class="small muted" style="margin-top:8px">ProxLabToolkit (default call): adjusted P ≤ 0.05, log2 fold change &gt; 0.25 and at least three tests agreeing,
    as used to build the atlas. *: score cut-off set so that each method makes 5 false calls per control-vs-control comparison, i.e. equally stringent
    methods, read as a generic scored table. New baits: baits not profiled anywhere else in the atlas. Δ AP: change in average precision when atlas context is
    added to the score, for partners called for the same bait in another study and for known non-proximity interactors (BioGRID, BioPlex, HuRI, CORUM).
    With fewer hits, placement accuracy drops slowly: ${QBENCH.downsampling.filter((r) => r[1] === "correct_uniprot").map((r) => `${pc(r[2])} with ${r[0]}`).join(", ")} hits.</p>`;
}

let QATLAS = null;
const QSTATE = { header: null, rows: null, opts: null, source: "" };

async function loadQueryAtlas() {
  if (!QBENCH) QBENCH = await getJSON("data/query/benchmark.json");
  if (!QATLAS) { const J = await getJSON("data/query/atlas_map.json"); if (J) QATLAS = QE.prepare(J); }
  return QATLAS;
}

function queryPage(query) {
  $("#app").innerHTML = `<h1 style="margin-top:22px">Query your data</h1>
    <p class="lead">Project your own proximity-labelling experiment into the atlas: where does your bait sit, which
    neighbourhoods are enriched among your hits, which published baits look most similar, and which of your candidates the
    atlas places in the same context.</p>
    <div class="note" style="margin:10px 0 16px"><b>Your data stay on your computer.</b> The analysis runs in your browser; nothing you load is uploaded or stored.</div>
    <div class="grid2">
      <div class="card"><h3>1 · Your results</h3>
        <p class="small muted">Any table with one row per protein: ProxLabToolkit output is read as is; SAINTexpress, limma, MSstats and
        proDA tables are recognised by their column names; any other table works once you pick the columns. A plain list of
        gene symbols or UniProt accessions also works. Include <i>all tested proteins</i>, not only the hits, for a proper background.</p>
        <textarea id="qText" class="field mono" rows="8" style="width:100%" placeholder="Paste a table (tab, comma or semicolon separated) or a list of genes"></textarea>
        <div class="toolbar" style="margin-top:8px"><button class="btn primary" id="qRunBtn">▶ Run</button>
          <label class="btn">Open file… <input type="file" id="qFile" accept=".tsv,.txt,.csv,.tab,.tsv.txt,text/plain,text/csv,text/tab-separated-values" hidden></label>
          <button class="btn" id="qEx">Load WT1 example</button></div>
        <p class="small" id="qSrc" style="margin:6px 0 0" aria-live="polite"><span class="muted">Paste a table above (it runs when pasted, or press Run), open a text file, or load the example.</span></p></div>
      <div class="card"><h3>2 · How to read it</h3><div id="qOpts"><p class="small muted">Load a table to see the columns that were recognised.</p></div></div>
    </div>
    <details class="card" id="qBench" style="margin-top:14px"><summary><b>How well does this work?</b> <span class="muted small">Hold-out benchmark on published experiments</span></summary><div id="qBenchBody"><p class="muted small">Loading…</p></div></details>
    <div id="qOut"></div>`;
  const drop = $("#qText");
  drop.addEventListener("dragover", (e) => { e.preventDefault(); drop.classList.add("drag"); });
  drop.addEventListener("dragleave", () => drop.classList.remove("drag"));
  drop.addEventListener("drop", (e) => { e.preventDefault(); drop.classList.remove("drag"); const f = e.dataTransfer.files[0]; if (f) f.text().then((x) => qLoad(x, f.name)); });
  $("#qFile").addEventListener("change", (e) => { const f = e.target.files[0]; if (f) f.text().then((x) => qLoad(x, f.name)); e.target.value = ""; });
  $("#qRunBtn").addEventListener("click", () => {
    const txt = $("#qText").value;
    if (txt.trim()) qLoad(txt, "pasted text");
    else if (QSTATE.header) qRun(true);
    else qStatus("Nothing to run yet: paste a table into the box, open a file, or load the WT1 example.", true);
  });
  drop.addEventListener("paste", () => setTimeout(() => { if (drop.value.trim()) qLoad(drop.value, "pasted text"); }, 0));
  $("#qEx").addEventListener("click", async () => {
    const r = await fetch("data/query/example_WT1.tsv"); qLoad(await r.text(), "example: WT1 (-KTS) miniTurbo vs mock, ProxLabToolkit output", "WT1");
  });
  loadQueryAtlas().then(qBenchPanel);
  if (query && query.get("example") === "WT1") $("#qEx").click();                  // shareable demo: #/query?example=WT1
  else if (QSTATE.header) { $("#qSrc").textContent = QSTATE.source; qOptions(); qRun(); }
}

function qStatus(msg, warn) {
  const el = $("#qSrc"); if (el) el.innerHTML = warn ? `<span style="color:var(--warn, #b45309)">${msg}</span>` : msg;
}

function qLoad(text, source, bait) {
  try {
    if (text.startsWith("PK\u0003\u0004") || text.includes("\u0000")) {          // .xlsx / binary read as text
      qStatus(`${esc(source)} looks like an Excel or other binary file. Save it as tab- or comma-separated text (.tsv / .csv) and open that, or copy the cells and paste them.`, true);
      $("#qOut").innerHTML = ""; return;
    }
    const { header, rows } = QE.parseText(text);
    if (!rows.length) { qStatus(`No rows found in ${esc(source)}. The first line should be the column names, then one protein per line.`, true); $("#qOut").innerHTML = ""; return; }
    Object.assign(QSTATE, { header, rows, source, opts: QE.detect(header, rows) });
    if (bait) QSTATE.opts.bait = bait;
    qStatus(`Read <b>${esc(source)}</b>: ${num(rows.length)} rows, ${header.length} column${header.length > 1 ? "s" : ""}. Projecting…`);
    qOptions(); qRun(true);
  } catch (e) { qError(e); }
}

function qError(e) {
  console.error(e);
  qStatus("Something went wrong while reading or projecting this table.", true);
  const out = $("#qOut"); if (out) out.innerHTML = `<p class="note">The query stopped with an error: <span class="mono">${esc(e && e.message ? e.message : e)}</span>.
    Check that the first line holds the column names and that the protein column contains gene symbols or UniProt accessions; if it still fails,
    please report it on <a href="${GITHUB}/issues" target="_blank" rel="noopener">GitHub</a> with the first few lines of your table.</p>`;
}

function qOptions() {
  const o = QSTATE.opts, H = QSTATE.header;
  const sel = (id, v, allowNone = true) => `<select class="field" id="${id}">${allowNone ? `<option value="">(none)</option>` : ""}${H.map((h) => `<option${h === v ? " selected" : ""}>${esc(h)}</option>`).join("")}</select>`;
  const cmpVals = o.comparisonCol ? [...new Set(QSTATE.rows.map((r) => r[H.indexOf(o.comparisonCol)]))] : [];
  $("#qOpts").innerHTML = `<p class="small">Recognised as: <b>${esc(o.format)}</b></p>
    <dl class="kv small">
      <dt>Protein / gene</dt><dd>${sel("oGene", o.gene, false)}</dd>
      <dt>Score</dt><dd>${sel("oScore", o.score)} <select class="field" id="oKind"><option value="logfc"${o.kind === "logfc" ? " selected" : ""}>log fold change</option><option value="other"${o.kind === "other" ? " selected" : ""}>other score (ranked)</option></select></dd>
      <dt>Adjusted P / FDR</dt><dd>${sel("oP", o.p)} ≤ <input class="field" id="oFdr" type="number" step="0.01" min="0" max="1" value="${o.fdr}" style="width:70px"></dd>
      <dt>Minimum score</dt><dd><input class="field" id="oMin" type="number" step="0.05" value="${o.minScore ?? ""}" placeholder="${o.kind === "logfc" ? "0.25" : "none"}" style="width:90px"></dd>
      <dt>Hit column</dt><dd>${sel("oCalled", o.called)} <span class="muted">(overrides the rule above)</span></dd>
      ${cmpVals.length ? `<dt>Comparison</dt><dd><select class="field" id="oCmp">${cmpVals.map((v) => `<option${v === o.comparison ? " selected" : ""}>${esc(v)}</option>`).join("")}</select></dd>` : ""}
      <dt>Bait gene</dt><dd><input class="field" id="oBait" value="${esc(o.bait)}" placeholder="e.g. WT1" style="width:110px"> <span class="muted">(left out of the hits)</span></dd>
    </dl><p class="small muted" id="oRule"></p>`;
  const upd = () => {
    o.gene = $("#oGene").value; o.score = $("#oScore").value || null; o.kind = $("#oKind").value; o.p = $("#oP").value || null;
    o.fdr = +$("#oFdr").value || 0.05; o.minScore = $("#oMin").value === "" ? null : +$("#oMin").value;
    o.called = $("#oCalled").value || null; o.bait = $("#oBait").value.trim();
    if ($("#oCmp")) o.comparison = $("#oCmp").value;
    if (o.format !== "custom" && o.rule === "toolkit" && (o.score !== "max_logFC" || o.p !== "FinaladjP_FisherCorrected")) o.rule = o.p ? "p_lfc" : null;
    if (!o.rule && o.p) o.rule = "p_lfc";
    qRun();
  };
  $("#qOpts").querySelectorAll("select, input").forEach((e) => e.addEventListener("change", upd));
}

async function qRun(scroll) {
  const out = $("#qOut");
  try {
    out.innerHTML = `<p class="muted">Projecting… (the atlas map, about 1.5 MB, loads the first time)</p>`;
    const A = await loadQueryAtlas();
    if (!A) { qStatus("Could not load the atlas map (data/query/atlas_map.json).", true); out.innerHTML = ""; return; }
    const { t, info } = QE.standardise(QSTATE.header, QSTATE.rows, QSTATE.opts, A);
    if ($("#oRule")) $("#oRule").textContent = `Hit rule: ${info.call_rule}. Identifiers read as ${info.identifiers}${info.accessions_unmapped ? ` (${info.accessions_unmapped} accessions not in the atlas)` : ""}.`;
    if (!t.length) { qStatus(`None of the ${num(QSTATE.rows.length)} rows has a usable protein identifier in column “${esc(QSTATE.opts.gene)}”. Pick the protein / gene column under “How to read it”.`, true); out.innerHTML = ""; return; }
    if (!t.some((x) => x.called)) { qStatus(`No hits under the rule “${esc(info.call_rule)}”. Check the columns and thresholds under “How to read it”.`, true); out.innerHTML = ""; return; }
    const R = QE.query(t, A, info, { bait: QSTATE.opts.bait });
    qRender(R, A);
    qStatus(`Read <b>${esc(QSTATE.source)}</b>: ${num(info.rows_dropped.rows_in_file)} rows → ${num(t.length)} proteins used, ${num(R.info.called)} hits, ${num(R.info.mapped_calls)} of them on the atlas map. Results below ↓`);
    if (scroll && out.scrollIntoView) out.scrollIntoView({ behavior: "smooth", block: "start" });
  } catch (e) { qError(e); }
}

function qRowsNote(I) {
  const d = I.rows_dropped || {}, parts = [];
  if (d.other_comparisons) parts.push(`${num(d.other_comparisons)} from other comparisons in the file`);
  if (d.no_identifier) parts.push(`${num(d.no_identifier)} without a protein identifier`);
  if (d.bait) parts.push(`the bait itself`);
  if (d.biotin_carboxylases) parts.push(`${num(d.biotin_carboxylases)} endogenously biotinylated carboxylase${d.biotin_carboxylases > 1 ? "s" : ""} (PC, PCCA, PCCB, MCCC1, MCCC2, ACACA, ACACB)`);
  if (d.duplicates) parts.push(`${num(d.duplicates)} repeated gene${d.duplicates > 1 ? "s" : ""} (the best row kept)`);
  return `${num(d.rows_in_file)} rows read, ${num(d.used)} proteins used${parts.length ? `; removed: ${parts.join(", ")}` : ""}.
    ${I.accessions_unmapped ? `${num(I.accessions_unmapped)} UniProt accessions are not in the atlas and are kept as proteins not on the map.` : ""}`;
}

function qRender(R, A) {
  const I = R.info, bait = QSTATE.opts.bait, out = $("#qOut");
  const top = R.placement.filter((x) => x.share > 0).slice(0, 8);
  const selfRow = bait ? R.nearest.find((x) => x.bait.toUpperCase() === bait.toUpperCase()) : null;
  out.innerHTML = `
    <div class="tiles" style="margin-top:20px">
      <div class="tile"><div class="v">${num(I.rows)}</div><div class="l">proteins used<br><span class="muted">of ${num(I.rows_dropped.rows_in_file)} rows</span></div></div>
      <div class="tile"><div class="v">${num(I.called)}</div><div class="l">hits</div></div>
      <div class="tile"><div class="v">${num(I.mapped_calls)}</div><div class="l">hits on the atlas map</div></div>
      <div class="tile"><div class="v">${num(I.background_size)}</div><div class="l">background proteins</div></div>
      <div class="tile"><div class="v small" style="font-size:15px">${esc(I.placement_top_compartment || "–")}</div><div class="l">placement</div></div></div>
    ${I.warnings.map((w) => `<p class="note">${esc(w)}</p>`).join("")}
    <p class="small muted">${qRowsNote(I)} Background: ${esc(I.background)}.</p>
    ${QBENCH ? `<p class="note small">${qReliability(I)}</p>` : ""}
    <div class="grid2" style="margin-top:12px">
      <div class="card"><h3>Where your bait sits</h3><p class="small muted">Your hits (weighted by score) decomposed on the atlas neighbourhoods (non-negative least squares).</p>
        <div id="qBars"></div><div id="qCell" style="margin-top:8px"></div></div>
      <div class="card"><h3>Your hits on the map</h3><p class="small muted">${num(I.mapped_calls)} hits highlighted on the proximity map.</p>
        <canvas id="qMap" style="width:100%;height:330px"></canvas></div></div>
    <h2>Enriched neighbourhoods</h2><p class="small muted">Hits vs background by neighbourhood (Fisher's exact test, Benjamini–Hochberg).</p><div id="qEnr"></div>
    <h2>Most similar atlas baits</h2><p class="small muted">Atlas baits ranked by overlap of their hits with yours (Otsuka–Ochiai); the second rank compares neighbourhood profiles.
      ${selfRow ? `Your bait <b>${esc(selfRow.bait)}</b> is itself in the atlas: overlap rank ${selfRow.rank_overlap}, profile rank ${selfRow.rank_cosine} of ${A.nb}.` : ""}</p><div id="qNear"></div>
    ${R.ranking ? `<h2>Your hits in atlas context</h2><p class="small muted">${qRankingNote(I)}</p><div id="qRank"></div>` : ""}
    <h2>Co-binding network of your top hits</h2><div id="qNet"></div>`;
  // placement bars
  const bw = 360, rh = 20;
  $("#qBars").innerHTML = `<svg width="100%" viewBox="0 0 ${bw + 250} ${top.length * rh + 6}" role="img" aria-label="placement">${top.map((x, i) =>
    `<text x="244" y="${i * rh + 14}" text-anchor="end" class="small">${x.component} · ${esc(x.neighbourhood)}</text>
     <rect x="250" y="${i * rh + 3}" width="${Math.max(1, x.share * bw).toFixed(1)}" height="${rh - 6}" rx="2" fill="${COMP_COL[x.compartment] || "#b4b2a9"}"></rect>
     <text x="${(256 + x.share * bw).toFixed(1)}" y="${i * rh + 14}" class="small">${(x.share * 100).toFixed(0)}%</text>`).join("")}</svg>`;
  getJSON("data/neighbourhoods.json").then((nb) => {
    const t1 = top.find((x) => !NB_NOT_DRAWN.has(x.component));
    if (nb && t1) { $("#qCell").innerHTML = cellFigure(nb, { compact: true, selected: String(t1.component) }); attachCell($("#qCell"), nb); }
  });
  getJSON("data/map.json").then((mp) => { if (mp) drawMap($("#qMap"), mp, { highlight: R.table.filter((x) => x.called && x.mapped).map((x) => x.gene), mini: true }); });
  const nbLink = (r) => `<a href="#/neighbourhoods?c=${r.component}">${r.component} · ${esc(r.neighbourhood)}</a>`;
  table($("#qEnr"), { rows: R.enrichment, pageSize: 20, filter: false, csvName: "query_neighbourhood_enrichment.csv", sort: ["fold", -1], columns: [
    { key: "neighbourhood", label: "Neighbourhood", html: nbLink }, { key: "compartment", label: "Compartment", html: (r) => compChip(r.compartment), text: (r) => r.compartment },
    { key: "called", label: "Hits", num: true }, { key: "tested", label: "Background", num: true },
    { key: "fold", label: "Fold", num: true, html: (r) => fmt(r.fold) }, { key: "odds_ratio", label: "Odds ratio", num: true, html: (r) => (isFinite(r.odds_ratio) ? fmt(r.odds_ratio) : "∞") },
    { key: "P", label: "P", num: true, html: (r) => fmtP(r.P) }, { key: "FDR", label: "FDR", num: true, html: (r) => fmtP(r.FDR) }] });
  table($("#qNear"), { rows: R.nearest.slice(0, 200), pageSize: 15, csvName: "query_nearest_baits.csv", sort: ["overlap", -1], columns: [
    { key: "bait", label: "Atlas bait", html: (r) => geneLink(r.bait) + (selfRow && r.bait === selfRow.bait ? ` <span class="badge">your bait</span>` : ""), text: (r) => r.bait },
    { key: "shared", label: "Shared hits", num: true }, { key: "n_partners", label: "Bait's hits", num: true },
    { key: "overlap", label: "Overlap", num: true, html: (r) => fmt(r.overlap, 3) }, { key: "profile_cosine", label: "Profile similarity", num: true, html: (r) => fmt(r.profile_cosine, 3) },
    { key: "rank_cosine", label: "Profile rank", num: true }] });
  if (R.ranking) table($("#qRank"), { rows: R.ranking, csvName: "query_hits_in_atlas_context.csv", sort: null, columns: [
    { key: "gene", label: "Protein", html: (r) => (GENESET && GENESET.has(r.gene.toUpperCase()) ? geneLink(r.gene) : esc(r.gene)), text: (r) => r.gene },
    { key: "score", label: "Score", num: true, html: (r) => fmt(r.score) }, { key: "adjP", label: "adj. P", num: true, html: (r) => (isNaN(r.adjP) ? "" : fmtP(r.adjP)) },
    { key: "neighbourhood", label: "Neighbourhood", html: (r) => (r.component ? nbLink(r) : `<span class="muted">not on the map</span>`), text: (r) => r.neighbourhood || "" },
    { key: "n_bait_calls", label: "Atlas baits calling", num: true, html: (r) => `${r.n_bait_calls} / ${r.n_bait_quantified}`, title: "atlas bait genes calling the protein / quantifying it" },
    { key: "atlas_score", label: "Atlas context", num: true, html: (r) => (isNaN(r.atlas_score) ? "" : fmt(r.atlas_score, 3)) },
    { key: "rank_A_score", label: "Rank: score", num: true }, { key: "rank_B_rarity", label: "Rank: rarity", num: true },
    { key: "rank_C_atlas", label: "Rank: score + context", num: true }] });
  // network (drawn by network.js, as Fig. 6d)
  const comps = [...new Set(A.comps.map((c) => c[2]))];
  const nodes = R.network.nodes.map((x) => {
    const p = A.pi.get(x.gene);
    return [x.gene, p != null ? A.fcls[p] : -1, comps.indexOf(x.compartment), p != null ? A.n_call[p] : 0, 0,
            Math.round((isNaN(x.score) ? 1 : x.score) * 100)];
  });
  if (nodes.length >= 2) {
    figNetTab(bait || "query", $("#qNet"), { total: R.table.filter((x) => x.called && x.mapped).length, shown: nodes.length, func: A.func, comp: comps,
      nodes, edges: R.network.edges, query: { score: QSTATE.opts.score || "score" } }, "query");
  } else $("#qNet").innerHTML = `<p class="muted small">Too few hits on the map to draw a network.</p>`;
}

