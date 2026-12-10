/* Shared helpers for the player map and the GM editor. Classic script (works from file:// too). */
(function () {
  const D = (window.WarData = {});

  D.esc = function (s) {
    return String(s == null ? "" : s)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  };

  D.round = (x) => Math.round((Number(x) || 0) * 10) / 10;

  /* ---------- offline demo ----------
     Opened from disk (file://) or with ?demo in the URL, the pages use data/demo-data.js instead of
     data/campaign.json. Changes "saved locally" in the editor go to this browser's storage, so the
     player page picks them up too. Nothing is uploaded. */
  D.OFFLINE_KEY = "warmap.offlineData";
  D.isOffline = () => location.protocol === "file:" || /[?&]demo\b/.test(location.search);
  D.forcedDemo = () => /[?&]demo\b/.test(location.search);
  function loadScript(src) {
    return new Promise((resolve, reject) => {
      const s = document.createElement("script");
      s.src = src;
      s.onload = resolve;
      s.onerror = () => reject(new Error("Could not load " + src));
      document.head.appendChild(s);
    });
  }
  D.loadOffline = async function () {
    try {
      const saved = localStorage.getItem(D.OFFLINE_KEY);
      if (saved) return { data: JSON.parse(saved), edited: true };
    } catch (e) {}
    if (!window.WARMAP_DEMO) await loadScript("data/demo-data.js");
    return { data: JSON.parse(JSON.stringify(window.WARMAP_DEMO)), edited: false };
  };
  D.saveOffline = function (data) {
    try { localStorage.setItem(D.OFFLINE_KEY, JSON.stringify(data)); return true; } catch (e) { return false; }
  };
  D.resetOffline = function () {
    try { localStorage.removeItem(D.OFFLINE_KEY); } catch (e) {}
  };

  D.fmtPct = function (x) {
    const r = D.round(x);
    return (Number.isInteger(r) ? r : r.toFixed(1)) + "%";
  };

  D.fmtDelta = function (x) {
    const r = D.round(x);
    const s = Number.isInteger(r) ? String(Math.abs(r)) : Math.abs(r).toFixed(1);
    return (r > 0 ? "+" : r < 0 ? "−" : "±") + s + "%";
  };

  D.fmtDate = function (iso) {
    if (!iso) return "";
    const d = new Date(iso.length === 10 ? iso + "T12:00:00" : iso);
    if (isNaN(d)) return iso;
    return d.toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
  };

  D.today = () => new Date().toLocaleDateString("en-CA"); // YYYY-MM-DD in local time

  D.factionMap = function (data) {
    const m = {};
    (data.factions || []).forEach((f) => (m[f.id] = f));
    return m;
  };

  D.faction = function (data, id) {
    return D.factionMap(data)[id] || { id, name: id, color: "#888" };
  };

  D.total = function (presence) {
    return D.round(Object.values(presence || {}).reduce((a, b) => a + (Number(b) || 0), 0));
  };

  /** Factions sorted by presence (desc). includeZero adds factions at 0%. */
  D.sortedPresence = function (data, presence, includeZero) {
    return (data.factions || [])
      .map((f) => ({ id: f.id, name: f.name, color: f.color, value: D.round((presence || {})[f.id] || 0) }))
      .filter((f) => includeZero || f.value > 0)
      .sort((a, b) => b.value - a.value);
  };

  /** Controlling faction; contested when the top two are within 10 points. */
  D.dominant = function (data, presence) {
    const s = D.sortedPresence(data, presence);
    if (!s.length) return null;
    const top = s[0];
    const second = s[1] || null;
    return { ...top, second, contested: !!second && top.value - second.value <= 10 };
  };

  D.applyChanges = function (presence, changes) {
    const out = { ...(presence || {}) };
    Object.entries(changes || {}).forEach(([id, d]) => {
      const v = D.round((out[id] || 0) + (Number(d) || 0));
      out[id] = v;
    });
    Object.keys(out).forEach((k) => {
      if (out[k] === 0) delete out[k];
    });
    return out;
  };

  /** Average presence across all continents (each continent weighs the same). */
  D.globalStrength = function (data) {
    const n = (data.continents || []).length || 1;
    const sum = {};
    data.continents.forEach((c) => {
      Object.entries(c.presence || {}).forEach(([k, v]) => (sum[k] = (sum[k] || 0) + (Number(v) || 0)));
    });
    const avg = {};
    Object.entries(sum).forEach(([k, v]) => (avg[k] = v / n));
    return avg;
  };

  D.controlCount = function (data) {
    const c = {};
    data.continents.forEach((ct) => {
      const d = D.dominant(data, ct.presence);
      if (d) c[d.id] = (c[d.id] || 0) + 1;
    });
    return c;
  };

  D.reportsFor = function (data, continentId) {
    return (data.reports || []).filter((r) => r.continent === continentId);
  };

  /** Presence snapshots over time for one continent: start + after each report (array order). */
  D.continentHistory = function (data, continentId) {
    const reps = D.reportsFor(data, continentId);
    const c = data.continents.find((x) => x.id === continentId);
    if (!reps.length) return [{ label: "Now", presence: c ? c.presence : {} }];
    const pts = [{ label: "Start", presence: reps[0].before || {} }];
    reps.forEach((r, i) => pts.push({ label: r.title || "Battle " + (i + 1), presence: r.after || {} }));
    return pts;
  };

  /** Stacked presence bar (HTML). */
  D.barHTML = function (data, presence, opts) {
    opts = opts || {};
    const segs = D.sortedPresence(data, presence)
      .map(
        (f) =>
          `<span class="seg" style="width:${f.value}%;background:${D.esc(f.color)}" title="${D.esc(f.name)} ${D.fmtPct(
            f.value
          )}"></span>`
      )
      .join("");
    return `<div class="stackbar ${opts.thin ? "thin" : ""}">${segs}</div>`;
  };

  /** Per-faction presence rows with bars (HTML). */
  D.presenceRowsHTML = function (data, presence, changes) {
    return D.sortedPresence(data, presence)
      .map((f) => {
        const d = changes && changes[f.id] ? Number(changes[f.id]) : 0;
        const delta = d ? `<span class="delta ${d > 0 ? "up" : "down"}">${D.fmtDelta(d)}</span>` : "";
        return `<div class="prow">
          <span class="pname"><i class="dot" style="background:${D.esc(f.color)}"></i>${D.esc(f.name)}</span>
          <span class="ptrack"><span class="pfill" style="width:${f.value}%;background:${D.esc(f.color)}"></span></span>
          <span class="pval">${D.fmtPct(f.value)}${delta}</span>
        </div>`;
      })
      .join("");
  };

  D.paragraphs = function (text) {
    return String(text || "")
      .split(/\n\s*\n/)
      .map((p) => p.trim())
      .filter(Boolean)
      .map((p) => `<p>${D.esc(p).replace(/\n/g, "<br>")}</p>`)
      .join("");
  };

  D.outcomeHTML = function (data, r) {
    const players = r.players || [];
    const side = (p) => {
      const f = D.faction(data, p.faction);
      return `<span class="side"><i class="dot" style="background:${D.esc(f.color)}"></i><b>${D.esc(
        f.name
      )}</b>${p.army ? ` <span class="army">${D.esc(p.army)}</span>` : ""}${
        p.name ? ` <span class="player">(${D.esc(p.name)})</span>` : ""
      }</span>`;
    };
    const winners = players.filter((p) => p.result === "win");
    const losers = players.filter((p) => p.result === "loss");
    const draws = players.filter((p) => p.result === "draw");
    if (winners.length) {
      return `<div class="outcome"><span class="badge win">Victory</span>${winners.map(side).join(" & ")}${
        losers.length ? ` <span class="vs">defeated</span> ${losers.map(side).join(" & ")}` : ""
      }</div>`;
    }
    if (draws.length) {
      return `<div class="outcome"><span class="badge draw">Stalemate</span>${draws.map(side).join(
        ' <span class="vs">vs</span> '
      )}</div>`;
    }
    if (players.length) {
      return `<div class="outcome">${players.map(side).join(' <span class="vs">vs</span> ')}</div>`;
    }
    return "";
  };

  D.changeChipsHTML = function (data, changes) {
    return Object.entries(changes || {})
      .filter(([, v]) => Number(v))
      .sort((a, b) => b[1] - a[1])
      .map(([id, v]) => {
        const f = D.faction(data, id);
        return `<span class="chip ${v > 0 ? "up" : "down"}" style="--fc:${D.esc(f.color)}">${D.fmtDelta(v)} ${D.esc(
          f.name
        )}</span>`;
      })
      .join("");
  };

  /** A battle report card, as players see it. */
  D.reportCardHTML = function (data, r, opts) {
    opts = opts || {};
    const c = data.continents.find((x) => x.id === r.continent);
    const meta = [
      opts.showContinent && c ? `<span class="where" data-continent="${D.esc(c.id)}">${D.esc(c.name)}</span>` : "",
      r.fictionalDate ? `<span class="fdate">${D.esc(r.fictionalDate)}</span>` : "",
      r.sessionDate ? `<span class="sdate">Session ${D.esc(D.fmtDate(r.sessionDate))}</span>` : "",
    ]
      .filter(Boolean)
      .join('<span class="sep">•</span>');
    return `<article class="report">
      <div class="rmeta">${meta}</div>
      <h4>${D.esc(r.title || "Untitled battle")}</h4>
      ${D.outcomeHTML(data, r)}
      ${opts.excerpt ? "" : `<div class="story">${D.paragraphs(r.story)}</div>`}
      ${
        Object.keys(r.changes || {}).length
          ? `<div class="chips">${D.changeChipsHTML(data, r.changes)}</div>`
          : ""
      }
      ${r.after && !opts.excerpt ? D.barHTML(data, r.after, { thin: true }) : ""}
    </article>`;
  };
})();
