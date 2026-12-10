/* Player-facing war map. Read-only: loads data/campaign.json from the site. */
(function () {
  const D = WarData;
  const $ = (s) => document.querySelector(s);
  let data = null;
  let globe = null;
  let current = null;

  async function load() {
    let offlineInfo = null;
    try {
      if (D.isOffline()) {
        offlineInfo = await D.loadOffline();
        data = offlineInfo.data;
      } else {
        const res = await fetch("data/campaign.json?v=" + Date.now(), { cache: "no-store" });
        if (!res.ok) throw new Error(res.status + " " + res.statusText);
        data = await res.json();
      }
    } catch (e) {
      $("#panel").innerHTML = `<h2>The astropathic link is down</h2><p class="lead">Could not load the campaign data (${D.esc(
        e.message
      )}).</p>`;
      $("#subtitle").textContent = "";
      return;
    }
    if (offlineInfo) {
      const tag = document.createElement("span");
      tag.className = "demo-tag";
      tag.title = "Sample data stored on this computer. Not the live campaign.";
      tag.textContent = offlineInfo.edited ? "Offline demo • local edits" : "Offline demo";
      document.querySelector(".topbar .spacer").before(tag);
    }
    data.reports = data.reports || [];
    document.title = `${data.campaign.name} — War Map`;
    $("#title").textContent = data.campaign.name;
    $("#subtitle").textContent = `${data.campaign.planet}${data.campaign.subtitle ? " — " + data.campaign.subtitle : ""}`;
    if (data.campaign.updated) $("#updated").textContent = "Last dispatch " + D.fmtDate(data.campaign.updated);
    renderLegend();
    globe = WarGlobe.create($("#globe"), {
      onSelect: (id) => go(id),
      onBackground: () => {},
      autoRotate: true,
    }).setData(data);
    window.WarMapGlobe = globe; // handy for debugging from the browser console
    document.querySelectorAll("#mapmode button").forEach((b) =>
      b.addEventListener("click", () => {
        document.querySelectorAll("#mapmode button").forEach((x) => x.classList.toggle("on", x === b));
        globe.setMode(b.dataset.mode);
      })
    );
    window.addEventListener("hashchange", fromHash);
    fromHash();
  }

  function renderLegend() {
    const used = new Set();
    data.continents.forEach((c) => Object.entries(c.presence || {}).forEach(([k, v]) => v > 0 && used.add(k)));
    $("#legend").innerHTML =
      data.factions
        .filter((f) => used.has(f.id))
        .map((f) => `<div><i class="dot" style="background:${D.esc(f.color)}"></i>${D.esc(f.name)}</div>`)
        .join("") + `<div class="leg-front"><i></i>Front line</div><div class="leg-contested"><i></i>Contested</div>`;
    $("#readout").innerHTML = `${D.esc(data.campaign.planet)}<br>${data.continents.length} war zones<br>${data.reports.length} engagement${
      data.reports.length === 1 ? "" : "s"} logged`;
  }

  function go(id) {
    const h = id ? "#" + id : "#";
    if (location.hash !== h) location.hash = h;
    else fromHash();
  }

  function fromHash() {
    const id = location.hash.replace("#", "");
    const c = data.continents.find((x) => x.id === id);
    current = c ? c.id : null;
    globe.select(current);
    if (c) renderContinent(c);
    else renderOverview();
    if (window.innerWidth <= 900 && c) $("#panel").scrollIntoView({ behavior: "smooth", block: "start" });
  }

  function renderOverview() {
    const strength = D.globalStrength(data);
    const control = D.controlCount(data);
    const latest = data.reports.slice(-4).reverse();
    $("#panel").innerHTML = `
      <h2>Theatre of War</h2>
      <p class="lead">${D.esc(data.campaign.planet)} is split across ${data.continents.length} continents. Every battle you fight shifts the balance. Pick a continent to read its war chronicle.</p>

      <h3>Planetary control</h3>
      ${D.presenceRowsHTML(data, strength)}
      <p class="muted" style="font-size:12.5px;margin:8px 0 0">${Object.entries(control)
        .sort((a, b) => b[1] - a[1])
        .map(([id, n]) => `${D.esc(D.faction(data, id).name)} hold${n === 1 ? "s" : ""} ${n} continent${n === 1 ? "" : "s"}`)
        .join(" • ")}</p>

      <h3>Continents</h3>
      <div class="clist">
        ${data.continents
          .map((c) => {
            const dom = D.dominant(data, c.presence);
            const n = D.reportsFor(data, c.id).length;
            return `<button class="citem" data-go="${D.esc(c.id)}">
              <div class="top"><span class="nm">${D.esc(c.name)}</span>
              <span class="hl">${dom ? (dom.contested ? "Contested" : "Held by " + D.esc(dom.name)) : ""}</span></div>
              ${D.barHTML(data, c.presence)}
              <div class="count">${n ? n + " battle" + (n === 1 ? "" : "s") + " fought" : "No battles yet"}</div>
            </button>`;
          })
          .join("")}
      </div>

      <h3>Latest dispatches</h3>
      ${
        latest.length
          ? latest.map((r) => D.reportCardHTML(data, r, { showContinent: true })).join("")
          : `<div class="empty">No battles reported yet. The war is about to begin…</div>`
      }`;
    wirePanel();
  }

  function renderContinent(c) {
    const dom = D.dominant(data, c.presence);
    const reps = D.reportsFor(data, c.id).slice().reverse();
    $("#panel").innerHTML = `
      <button class="back" data-go="">← All continents</button>
      <h2>${D.esc(c.name)}</h2>
      ${
        dom
          ? `<div class="holder-badge ${dom.contested ? "contested" : ""}"><i class="dot" style="background:${D.esc(dom.color)}"></i>${
              dom.contested ? `Contested — ${D.esc(dom.name)} lead ${D.esc(dom.second.name)}` : `Held by ${D.esc(dom.name)}`
            }</div>`
          : ""
      }
      ${c.description ? `<p class="lead">${D.esc(c.description)}</p>` : ""}

      <h3>Forces present</h3>
      ${D.presenceRowsHTML(data, c.presence)}

      ${reps.length ? `<h3>Control over time</h3><svg class="histchart" id="hist"></svg>` : ""}

      <h3>War chronicle</h3>
      <div class="timeline">
        ${reps.length ? reps.map((r) => D.reportCardHTML(data, r)).join("") : `<div class="empty">No battles have been fought here yet.</div>`}
      </div>`;
    wirePanel();
    if (reps.length) drawHistory(document.getElementById("hist"), c.id);
    document.getElementById("panel").scrollTop = 0;
  }

  function wirePanel() {
    document.querySelectorAll("#panel [data-go]").forEach((el) => el.addEventListener("click", () => go(el.dataset.go)));
    document.querySelectorAll("#panel [data-continent]").forEach((el) => el.addEventListener("click", () => go(el.dataset.continent)));
  }

  function drawHistory(svgEl, cid) {
    const pts = D.continentHistory(data, cid);
    const W = svgEl.getBoundingClientRect().width || 380,
      H = 130,
      m = { t: 6, r: 4, b: 18, l: 4 };
    const svg = d3.select(svgEl).attr("viewBox", `0 0 ${W} ${H}`);
    const ids = data.factions.map((f) => f.id).filter((id) => pts.some((p) => (p.presence[id] || 0) > 0));
    const rows = pts.map((p) => {
      const o = {};
      const tot = D.total(p.presence) || 100;
      ids.forEach((id) => (o[id] = ((p.presence[id] || 0) / tot) * 100));
      return o;
    });
    const series = d3.stack().keys(ids)(rows);
    const x = d3.scaleLinear().domain([0, Math.max(1, pts.length - 1)]).range([m.l, W - m.r]);
    const y = d3.scaleLinear().domain([0, 100]).range([H - m.b, m.t]);
    const area = d3.area().x((d, i) => x(i)).y0((d) => y(d[0])).y1((d) => y(d[1])).curve(d3.curveMonotoneX);
    svg
      .selectAll("path")
      .data(series)
      .enter()
      .append("path")
      .attr("d", area)
      .attr("fill", (s) => D.faction(data, s.key).color)
      .attr("stroke", "rgba(0,0,0,.35)")
      .attr("stroke-width", 0.6)
      .append("title")
      .text((s) => D.faction(data, s.key).name);
    svg.append("text").attr("x", m.l).attr("y", H - 4).text("Start");
    svg.append("text").attr("x", W - m.r).attr("y", H - 4).attr("text-anchor", "end").text("Now");
  }

  load();
})();
