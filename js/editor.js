/* GM editor: write battle reports, shift power, commit data/campaign.json to GitHub. */
(function () {
  const D = WarData;
  const $ = (s) => document.querySelector(s);
  const $$ = (s) => Array.from(document.querySelectorAll(s));
  const LS = { settings: "warmap.settings", token: "warmap.token", draft: "warmap.draft", tab: "warmap.tab" };

  const state = { data: null, sha: null, source: null, unpublished: false, busy: false };
  let draft = null;
  let setupDraft = null;
  let gBefore = null, gAfter = null, gSetup = null;

  // ---------------------------------------------------------------- storage
  const store = {
    get(k, area) { try { return (area || localStorage).getItem(k); } catch (e) { return null; } },
    set(k, v, area) { try { (area || localStorage).setItem(k, v); } catch (e) {} },
    del(k, area) { try { (area || localStorage).removeItem(k); } catch (e) {} },
  };
  function getSettings() {
    let s = {};
    try { s = JSON.parse(store.get(LS.settings) || "{}"); } catch (e) {}
    return Object.assign({ owner: "", repo: "", branch: "main", path: "data/campaign.json" }, s);
  }
  const getToken = () => store.get(LS.token, sessionStorage) || store.get(LS.token) || "";
  function setToken(t, remember) {
    store.del(LS.token, sessionStorage);
    store.del(LS.token);
    if (t) store.set(LS.token, t, remember ? localStorage : sessionStorage);
  }
  const connected = () => {
    const s = getSettings();
    return !!(s.owner && s.repo && getToken());
  };

  // ---------------------------------------------------------------- UI helpers
  function toast(html, kind, ms) {
    const t = $("#toast");
    t.innerHTML = html;
    t.className = "toast show " + (kind || "");
    clearTimeout(toast._t);
    toast._t = setTimeout(() => (t.className = "toast"), ms || 4500);
  }
  function setConn(kind, text) {
    $("#conn").className = "conn " + kind;
    $("#connText").textContent = text;
  }
  function refreshConn() {
    const s = getSettings();
    if (!state.data) return setConn("err", "No data loaded");
    if (state.source === "github") return setConn(state.unpublished ? "warn" : "ok", `${s.owner}/${s.repo}${state.unpublished ? " (unsaved changes)" : ""}`);
    if (state.source === "demo") return setConn("warn", "Offline demo (this computer only)");
    if (state.unpublished) return setConn("warn", "Local changes, not published");
    return setConn("warn", state.source === "site" ? "Read-only (no token)" : "Local file (no token)");
  }
  function setBusy(b) {
    state.busy = b;
    $$("#r-submit, #s-save, .hist-actions button, #c-save").forEach((x) => (x.disabled = b || x.dataset.locked === "1"));
    document.body.style.cursor = b ? "progress" : "";
    if (!b && state.data) { validateReport(); validateSetup(); }
  }
  const clone = (o) => JSON.parse(JSON.stringify(o));
  const contById = (data, id) => data.continents.find((c) => c.id === id);
  const options = (items, sel, blank) =>
    (blank != null ? `<option value="">${D.esc(blank)}</option>` : "") +
    items.map((i) => `<option value="${D.esc(i.id)}" ${i.id === sel ? "selected" : ""}>${D.esc(i.name)}</option>`).join("");

  // ---------------------------------------------------------------- GitHub API
  function b64encode(str) {
    const bytes = new TextEncoder().encode(str);
    let bin = "";
    for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return btoa(bin);
  }
  function b64decode(b64) {
    const bin = atob(String(b64).replace(/\s/g, ""));
    return new TextDecoder().decode(Uint8Array.from(bin, (c) => c.charCodeAt(0)));
  }
  function ghUrl() {
    const s = getSettings();
    return `https://api.github.com/repos/${encodeURIComponent(s.owner)}/${encodeURIComponent(s.repo)}/contents/${s.path
      .replace(/^\/+/, "")
      .split("/")
      .map(encodeURIComponent)
      .join("/")}`;
  }
  async function gh(method, body, accept) {
    if (!connected()) throw new Error("Not connected. Add the repository and token in the Connection tab.");
    const s = getSettings();
    const url = ghUrl() + (method === "GET" ? `?ref=${encodeURIComponent(s.branch || "main")}` : "");
    const res = await fetch(url, {
      method,
      cache: "no-store",
      headers: Object.assign(
        { Accept: accept || "application/vnd.github+json", Authorization: "Bearer " + getToken() },
        body ? { "Content-Type": "application/json" } : {}
      ),
      body: body ? JSON.stringify(body) : undefined,
    });
    if (accept && res.ok) return res.text();
    const json = await res.json().catch(() => ({}));
    if (!res.ok) {
      const hints = {
        401: "The token is invalid or has expired.",
        403: "The token doesn't have permission. It needs Contents: Read and write on this repository.",
        404: "Repository, branch or file not found, or the token can't see this repository.",
        409: "The file changed on GitHub while saving. Try again.",
        422: "GitHub rejected the update. Check the branch name.",
      };
      const e = new Error(`GitHub said ${res.status}: ${json.message || res.statusText}. ${hints[res.status] || ""}`);
      e.status = res.status;
      throw e;
    }
    return json;
  }
  async function ghLoad() {
    const j = await gh("GET");
    let text;
    if (j.content && j.encoding === "base64") text = b64decode(j.content);
    else text = await gh("GET", null, "application/vnd.github.raw+json"); // files > 1 MB
    return { data: JSON.parse(text), sha: j.sha };
  }

  /** Re-reads the latest file, applies the change, commits. Without a token, applies locally instead. */
  async function save(mutator, message) {
    if (state.busy) return null;
    setBusy(true);
    try {
      if (connected() && state.source !== "demo") {
        const { data: latest, sha } = await ghLoad();
        const next = clone(latest);
        await mutator(next);
        next.campaign.updated = new Date().toISOString();
        const res = await gh("PUT", {
          message,
          content: b64encode(JSON.stringify(next, null, 2) + "\n"),
          sha,
          branch: getSettings().branch || "main",
        });
        state.data = next;
        state.sha = res.content && res.content.sha;
        state.source = "github";
        state.unpublished = false;
        onDataChanged();
        const link = res.commit && res.commit.html_url ? ` <a href="${D.esc(res.commit.html_url)}" target="_blank" rel="noopener">View commit</a>` : "";
        toast(`Published to GitHub. The player map updates in about a minute.${link}`, "ok", 7000);
        return res;
      } else {
        const next = clone(state.data);
        await mutator(next);
        next.campaign.updated = new Date().toISOString();
        state.data = next;
        if (state.source === "demo") {
          D.saveOffline(next);
          onDataChanged();
          toast("Saved to the offline demo. Reload <b>index.html</b> to see it on the map.", "ok", 7000);
          return true;
        }
        state.unpublished = true;
        onDataChanged();
        toast("Saved in this browser only. Use <b>Download JSON</b> and upload it to GitHub, or connect a token.", "", 7000);
        return true;
      }
    } catch (e) {
      if (e && e.cancelled) return null;
      toast(D.esc(e.message || String(e)), "err", 9000);
      return null;
    } finally {
      setBusy(false);
    }
  }
  const cancelled = () => Object.assign(new Error("cancelled"), { cancelled: true });

  function downloadJSON(data) {
    data = data && data.continents ? data : state.data;
    if (!data) return toast("Nothing loaded yet.", "err");
    const blob = new Blob([JSON.stringify(data, null, 2) + "\n"], { type: "application/json" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = "campaign.json";
    document.body.appendChild(a);
    a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
  }

  // ---------------------------------------------------------------- loading
  async function loadInitial() {
    if (connected() && !D.forcedDemo()) {
      try {
        setConn("warn", "Connecting…");
        const { data, sha } = await ghLoad();
        return useData(data, "github", sha);
      } catch (e) {
        toast(D.esc(e.message), "err", 9000);
      }
    }
    if (!D.isOffline()) {
      try {
        const res = await fetch("data/campaign.json?v=" + Date.now(), { cache: "no-store" });
        if (!res.ok) throw new Error(res.status);
        return useData(await res.json(), "site");
      } catch (e) {}
    }
    try {
      return await loadDemo();
    } catch (e) {
      setConn("err", "No data loaded");
      showTab("connection");
      $("#c-msg").textContent = "Couldn't load the campaign. Connect to GitHub, or open the JSON file.";
    }
  }
  async function loadDemo() {
    const { data } = await D.loadOffline();
    useData(data, "demo");
  }
  function useData(data, source, sha) {
    data.reports = data.reports || [];
    data.factions = data.factions || [];
    data.continents = data.continents || [];
    state.data = data;
    state.source = source;
    state.sha = sha || null;
    state.unpublished = false;
    onDataChanged();
  }
  function onDataChanged() {
    $("#campName").textContent = `${state.data.campaign.name} — ${state.data.campaign.planet}`;
    refreshConn();
    setupDraft = clone(state.data);
    buildReportForm();
    renderHistory();
    renderSetup();
  }

  // ---------------------------------------------------------------- tabs
  function showTab(name) {
    $$("#tabs button").forEach((b) => b.classList.toggle("on", b.dataset.tab === name));
    ["report", "history", "setup", "connection"].forEach((t) => $("#tab-" + t).classList.toggle("hidden", t !== name));
    store.set(LS.tab, name, sessionStorage);
    if (name === "connection") fillConnection();
  }

  // ================================================================= NEW REPORT
  function blankDraft() {
    const first = state.data && state.data.continents[0];
    return {
      continent: first ? first.id : "",
      sessionDate: D.today(),
      fictionalDate: "",
      title: "",
      players: [
        { name: "", faction: "", army: "", result: "win" },
        { name: "", faction: "", army: "", result: "loss" },
      ],
      story: "",
      changes: {},
    };
  }
  function loadDraft() {
    try {
      const d = JSON.parse(store.get(LS.draft) || "null");
      if (d && typeof d === "object") return Object.assign(blankDraft(), d);
    } catch (e) {}
    return blankDraft();
  }
  const saveDraft = () => store.set(LS.draft, JSON.stringify(draft));

  function buildReportForm() {
    const data = state.data;
    if (!draft) draft = loadDraft();
    if (!contById(data, draft.continent)) draft.continent = data.continents[0] ? data.continents[0].id : "";
    $("#r-continent").innerHTML = options(data.continents, draft.continent);
    $("#r-session").value = draft.sessionDate || "";
    $("#r-fdate").value = draft.fictionalDate || "";
    $("#r-title").value = draft.title || "";
    $("#r-story").value = draft.story || "";
    renderPlayers();
    renderShift();
    if (!gBefore) {
      gBefore = WarGlobe.create($("#g-before"), { autoRotate: false, labels: "name", markers: false, seaLabels: false, onSelect: pickContinent });
      gAfter = WarGlobe.create($("#g-after"), { autoRotate: false, labels: "name", markers: false, seaLabels: false, onSelect: pickContinent });
    }
    gBefore.setData(data);
    refreshPreview(true);
  }

  function pickContinent(id) {
    if (!id || id === draft.continent) return;
    if (Object.values(draft.changes).some((v) => Number(v)) && !confirm("Switch continent? The power changes you entered will be reset.")) return;
    draft.continent = id;
    draft.changes = {};
    $("#r-continent").value = id;
    saveDraft();
    renderShift();
    refreshPreview(true);
  }

  function renderPlayers() {
    const facs = state.data.factions;
    $("#r-players").innerHTML = draft.players
      .map(
        (p, i) => `<div class="prow-ed" data-i="${i}">
        <input type="text" data-k="name" value="${D.esc(p.name)}" placeholder="Player">
        <select data-k="faction">${options(facs, p.faction, "Faction…")}</select>
        <input type="text" data-k="army" value="${D.esc(p.army)}" placeholder="e.g. Cadian 8th">
        <select data-k="result">
          <option value="win" ${p.result === "win" ? "selected" : ""}>Win</option>
          <option value="loss" ${p.result === "loss" ? "selected" : ""}>Loss</option>
          <option value="draw" ${p.result === "draw" ? "selected" : ""}>Draw</option>
        </select>
        <button class="btn icon sm" data-del="${i}" title="Remove player">×</button>
      </div>`
      )
      .join("");
    suggestTransfer();
  }

  function suggestTransfer() {
    const facs = state.data.factions;
    const win = draft.players.find((p) => p.result === "win" && p.faction);
    const loss = draft.players.find((p) => p.result === "loss" && p.faction);
    const from = $("#t-from").value, to = $("#t-to").value;
    $("#t-from").innerHTML = options(facs, (loss && loss.faction) || from || (facs[1] && facs[1].id));
    $("#t-to").innerHTML = options(facs, (win && win.faction) || to || (facs[0] && facs[0].id));
  }

  function currentPresence() {
    const c = contById(state.data, draft.continent);
    return c ? c.presence || {} : {};
  }
  function afterPresence() {
    return D.applyChanges(currentPresence(), draft.changes);
  }

  function renderShift() {
    const now = currentPresence();
    $("#shift-body").innerHTML = state.data.factions
      .map((f) => {
        const ch = Number(draft.changes[f.id]) || 0;
        return `<tr data-f="${D.esc(f.id)}">
        <td><span class="pname"><i class="dot" style="background:${D.esc(f.color)}"></i>${D.esc(f.name)}</span></td>
        <td class="num">${D.fmtPct(now[f.id] || 0)}</td>
        <td><div class="stepper">
          <button class="btn icon sm" data-step="-1">−</button>
          <input type="number" step="1" value="${ch ? D.round(ch) : ""}" placeholder="0" data-change="${D.esc(f.id)}">
          <button class="btn icon sm" data-step="1">+</button>
        </div></td>
        <td class="num after"></td>
        <td><div class="minibar"><span style="background:${D.esc(f.color)}"></span></div></td>
      </tr>`;
      })
      .join("");
    updateShiftComputed();
  }

  function updateShiftComputed() {
    const now = currentPresence();
    let net = 0;
    $$("#shift-body tr").forEach((tr) => {
      const id = tr.dataset.f;
      const ch = Number(draft.changes[id]) || 0;
      net += ch;
      const after = D.round((now[id] || 0) + ch);
      tr.classList.toggle("changed", !!ch);
      tr.classList.toggle("neg", after < 0 || after > 100);
      tr.querySelector(".after").innerHTML = `${D.fmtPct(after)}${ch ? ` <span class="delta ${ch > 0 ? "up" : "down"}">${D.fmtDelta(ch)}</span>` : ""}`;
      tr.querySelector(".minibar span").style.width = Math.max(0, Math.min(100, after)) + "%";
      const inp = tr.querySelector("input");
      if (document.activeElement !== inp) inp.value = ch ? D.round(ch) : "";
    });
    net = D.round(net);
    const sum = D.round(D.total(now) + net);
    const netBox = $("#tot-net"), sumBox = $("#tot-sum"), ctrl = $("#tot-ctrl");
    netBox.querySelector(".v").textContent = (net > 0 ? "+" : net < 0 ? "−" : "") + Math.abs(net) + "%";
    netBox.className = "total-box " + (net === 0 ? "ok" : "bad");
    sumBox.querySelector(".v").textContent = D.fmtPct(sum);
    sumBox.className = "total-box " + (sum === 100 ? "ok" : "bad");
    const before = D.dominant(state.data, now);
    const after = D.dominant(state.data, afterPresence());
    let txt = after ? `${D.esc(after.name)} ${D.fmtPct(after.value)}` : "—";
    if (after && after.contested) txt = `Contested • ${txt}`;
    if (before && after && before.id !== after.id) txt = `⚠ Flips to ${D.esc(after.name)}`;
    ctrl.querySelector(".v").innerHTML = txt;
    ctrl.className = "total-box" + (before && after && before.id !== after.id ? " flip" : "");
    validateReport();
  }

  function reportFromDraft() {
    const changes = {};
    Object.entries(draft.changes).forEach(([k, v]) => {
      const r = D.round(v);
      if (r) changes[k] = r;
    });
    return {
      continent: draft.continent,
      sessionDate: draft.sessionDate,
      fictionalDate: (draft.fictionalDate || "").trim(),
      title: (draft.title || "").trim(),
      players: draft.players
        .map((p) => ({ name: String(p.name || "").trim(), faction: p.faction || "", army: String(p.army || "").trim(), result: p.result || "win" }))
        .filter((p) => p.name || p.faction || p.army),
      story: (draft.story || "").trim(),
      changes,
      before: clone(currentPresence()),
      after: afterPresence(),
    };
  }

  function validateReport() {
    if (!state.data) return [];
    const problems = [];
    const r = reportFromDraft();
    const after = r.after;
    if (!r.continent) problems.push("pick a continent");
    if (!r.title) problems.push("add a title");
    if (!r.story) problems.push("write the story");
    if (!r.players.length || r.players.some((p) => !p.faction)) problems.push("set a faction for every player");
    if (D.total(after) !== 100) problems.push(`the power split must total 100% (now ${D.fmtPct(D.total(after))})`);
    if (Object.values(after).some((v) => v < 0)) problems.push("no faction can go below 0%");
    if (Object.values(after).some((v) => v > 100)) problems.push("no faction can go above 100%");
    const msg = $("#r-msg");
    if (problems.length) {
      msg.className = "msg bad";
      msg.textContent = "Before submitting: " + problems.join(", ") + ".";
    } else {
      msg.className = "msg ok";
      msg.textContent = Object.keys(r.changes).length ? "Ready to publish." : "Ready. Note: no power changes entered.";
    }
    const sub = $("#r-submit");
    sub.dataset.locked = problems.length ? "1" : "0";
    sub.disabled = state.busy || !!problems.length;
    sub.textContent = state.source === "demo" ? "Save to offline demo" : connected() ? "Submit to GitHub" : "Save locally";
    $("#r-download").disabled = state.busy || !!problems.length;
    return problems;
  }

  let previewTimer = null, pendingRefocus = false;
  function refreshPreview(refocus) {
    clearTimeout(previewTimer);
    pendingRefocus = pendingRefocus || !!refocus;
    previewTimer = setTimeout(() => {
      refocus = pendingRefocus;
      pendingRefocus = false;
      const data = state.data;
      const afterData = clone(data);
      const c = contById(afterData, draft.continent);
      if (c) c.presence = afterPresence();
      gAfter.setData(afterData);
      gBefore.select(draft.continent, !!refocus);
      gAfter.select(draft.continent, !!refocus);
      const now = currentPresence();
      $("#cmp-before").innerHTML = D.presenceRowsHTML(data, now);
      $("#cmp-after").innerHTML = D.presenceRowsHTML(data, c ? c.presence : {}, draft.changes);
      const r = reportFromDraft();
      $("#r-preview").innerHTML = D.reportCardHTML(afterData, Object.assign({}, r, { title: r.title || "Untitled battle" }), { showContinent: true });
      $("#r-count").textContent = r.story ? `${r.story.split(/\s+/).filter(Boolean).length} words` : "";
    }, 60);
  }

  function wireReport() {
    $("#r-continent").addEventListener("change", (e) => {
      const id = e.target.value;
      e.target.value = draft.continent;
      pickContinent(id);
    });
    [["#r-session", "sessionDate"], ["#r-fdate", "fictionalDate"], ["#r-title", "title"], ["#r-story", "story"]].forEach(([sel, key]) =>
      $(sel).addEventListener("input", (e) => {
        draft[key] = e.target.value;
        saveDraft();
        validateReport();
        refreshPreview();
      })
    );
    const pl = $("#r-players");
    pl.addEventListener("input", (e) => {
      const row = e.target.closest("[data-i]");
      if (!row || !e.target.dataset.k) return;
      draft.players[+row.dataset.i][e.target.dataset.k] = e.target.value;
      saveDraft();
      if (e.target.tagName === "SELECT") suggestTransfer();
      validateReport();
      refreshPreview();
    });
    pl.addEventListener("click", (e) => {
      const del = e.target.closest("[data-del]");
      if (!del) return;
      draft.players.splice(+del.dataset.del, 1);
      saveDraft();
      renderPlayers();
      validateReport();
      refreshPreview();
    });
    $("#r-addPlayer").addEventListener("click", () => {
      draft.players.push({ name: "", faction: "", army: "", result: "loss" });
      saveDraft();
      renderPlayers();
      validateReport();
    });
    const body = $("#shift-body");
    body.addEventListener("input", (e) => {
      const id = e.target.dataset.change;
      if (!id) return;
      const v = parseFloat(e.target.value);
      if (isNaN(v) || !v) delete draft.changes[id];
      else draft.changes[id] = v;
      saveDraft();
      updateShiftComputed();
      refreshPreview();
    });
    body.addEventListener("click", (e) => {
      const b = e.target.closest("[data-step]");
      if (!b) return;
      const id = b.closest("tr").dataset.f;
      const v = D.round((Number(draft.changes[id]) || 0) + Number(b.dataset.step));
      if (v) draft.changes[id] = v;
      else delete draft.changes[id];
      saveDraft();
      updateShiftComputed();
      refreshPreview();
    });
    $("#t-apply").addEventListener("click", () => {
      const amt = parseFloat($("#t-amt").value);
      const from = $("#t-from").value, to = $("#t-to").value;
      if (!amt || amt < 0) return toast("Enter an amount to move.", "err");
      if (from === to) return toast("Pick two different factions.", "err");
      draft.changes[from] = D.round((Number(draft.changes[from]) || 0) - amt);
      draft.changes[to] = D.round((Number(draft.changes[to]) || 0) + amt);
      [from, to].forEach((k) => { if (!draft.changes[k]) delete draft.changes[k]; });
      saveDraft();
      updateShiftComputed();
      refreshPreview();
    });
    $("#t-reset").addEventListener("click", () => {
      draft.changes = {};
      saveDraft();
      updateShiftComputed();
      refreshPreview();
    });
    $("#r-clear").addEventListener("click", () => {
      if (!confirm("Clear the whole form?")) return;
      const keep = draft.continent;
      draft = blankDraft();
      draft.continent = keep;
      saveDraft();
      buildReportForm();
    });
    $("#r-submit").addEventListener("click", submitReport);
    $("#r-download").addEventListener("click", () => {
      if (validateReport().length) return;
      // Build a copy of the file with this report included and download it. Nothing is published.
      const next = clone(state.data);
      try { applyReport(next, reportFromDraft(), true); } catch (e) { return toast(D.esc(e.message), "err"); }
      next.campaign.updated = new Date().toISOString();
      downloadJSON(next);
      toast(`Downloaded <b>campaign.json</b> with this report included. Upload it to <code>${D.esc(getSettings().path)}</code> in your repo to publish it manually.`, "", 9000);
    });
  }

  function applyReport(next, r, skipCheck) {
    const c = contById(next, r.continent);
    if (!c) throw new Error("That continent no longer exists in the file on GitHub.");
    const before = c.presence || {};
    if (!skipCheck && JSON.stringify(D.sortedPresence(next, before)) !== JSON.stringify(D.sortedPresence(state.data, r.before))) {
      if (!confirm(`${c.name} was changed on GitHub since you loaded it (maybe by another GM).\n\nApply your changes (${Object.entries(r.changes)
        .map(([k, v]) => D.fmtDelta(v) + " " + D.faction(next, k).name)
        .join(", ")}) on top of the latest numbers?`)) throw cancelled();
    }
    const after = D.applyChanges(before, r.changes);
    if (D.total(after) !== 100 || Object.values(after).some((v) => v < 0 || v > 100))
      throw new Error(`On top of the latest numbers the split for ${c.name} would not be valid (total ${D.fmtPct(D.total(after))}). Reload and adjust.`);
    const report = Object.assign({ id: "r" + Date.now().toString(36) + Math.random().toString(36).slice(2, 5) }, r, {
      before: clone(before),
      after,
      created: new Date().toISOString(),
    });
    c.presence = after;
    next.reports = next.reports || [];
    next.reports.push(report);
    return report;
  }

  async function submitReport() {
    if (validateReport().length) return;
    const r = reportFromDraft();
    const cname = (contById(state.data, r.continent) || {}).name || r.continent;
    const ok = await save((next) => applyReport(next, r), `Battle report: ${r.title} (${cname}, ${r.sessionDate})`);
    if (ok) finishReport();
  }

  function finishReport() {
    const keep = { continent: draft.continent, sessionDate: draft.sessionDate };
    draft = Object.assign(blankDraft(), keep);
    saveDraft();
    onDataChanged();
  }

  // ================================================================= HISTORY
  function renderHistory() {
    const data = state.data;
    const f = $("#h-filter");
    const cur = f.value;
    f.innerHTML = `<option value="">All continents</option>` + options(data.continents, cur);
    const latestByCont = {};
    data.reports.forEach((r) => (latestByCont[r.continent] = r.id));
    const reps = data.reports.filter((r) => !cur || r.continent === cur).slice().reverse();
    $("#h-list").innerHTML = reps.length
      ? reps
          .map(
            (r) => `<div class="hist-item" data-id="${D.esc(r.id)}">
          <div>${D.reportCardHTML(data, r, { showContinent: true })}<div class="edit-slot"></div></div>
          <div class="hist-actions">
            <button class="btn sm" data-edit>Edit text</button>
            ${latestByCont[r.continent] === r.id ? `<button class="btn sm danger" data-undo>Undo</button>` : ""}
          </div>
        </div>`
          )
          .join("")
      : `<div class="empty">No battle reports yet.</div>`;
  }

  function wireHistory() {
    $("#h-filter").addEventListener("change", renderHistory);
    $("#h-list").addEventListener("click", async (e) => {
      const item = e.target.closest(".hist-item");
      if (!item) return;
      const r = state.data.reports.find((x) => x.id === item.dataset.id);
      if (!r) return;
      if (e.target.closest("[data-undo]")) {
        const c = contById(state.data, r.continent);
        if (!confirm(`Undo “${r.title}”?\n\nThe report is removed and ${c ? c.name : "the continent"} goes back to the power split from before this battle.`)) return;
        await save((next) => {
          const idx = next.reports.findIndex((x) => x.id === r.id);
          if (idx < 0) throw new Error("That report is already gone on GitHub.");
          const later = next.reports.slice(idx + 1).some((x) => x.continent === r.continent);
          if (later) throw new Error("A newer report exists for this continent on GitHub. Reload first.");
          const cc = contById(next, r.continent);
          if (cc && next.reports[idx].before) cc.presence = clone(next.reports[idx].before);
          next.reports.splice(idx, 1);
        }, `Undo battle report: ${r.title}`);
        return;
      }
      if (e.target.closest("[data-edit]")) {
        const slot = item.querySelector(".edit-slot");
        if (slot.innerHTML) return (slot.innerHTML = "");
        slot.innerHTML = `<div class="editbox">
          <div class="fields">
            <label class="f wide">Title<input type="text" data-k="title" value="${D.esc(r.title)}"></label>
            <label class="f">Session date<input type="date" data-k="sessionDate" value="${D.esc(r.sessionDate)}"></label>
            <label class="f">In-universe date<input type="text" data-k="fictionalDate" value="${D.esc(r.fictionalDate)}"></label>
            <label class="f wide">Story<textarea data-k="story">${D.esc(r.story)}</textarea></label>
          </div>
          <div class="submitbar"><button class="btn" data-cancel>Cancel</button><button class="btn primary" data-save>Save changes</button></div>
        </div>`;
        return;
      }
      if (e.target.closest("[data-cancel]")) return (item.querySelector(".edit-slot").innerHTML = "");
      if (e.target.closest("[data-save]")) {
        const vals = {};
        item.querySelectorAll(".editbox [data-k]").forEach((el) => (vals[el.dataset.k] = el.value.trim()));
        if (!vals.title || !vals.story) return toast("Title and story can't be empty.", "err");
        await save((next) => {
          const x = next.reports.find((y) => y.id === r.id);
          if (!x) throw new Error("That report no longer exists on GitHub.");
          Object.assign(x, vals, { edited: new Date().toISOString() });
        }, `Edit battle report: ${vals.title}`);
      }
    });
  }

  // ================================================================= SETUP
  function slug(s) {
    return String(s).toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "").slice(0, 24) || "f";
  }
  function renderSetup() {
    const d = setupDraft;
    $("#s-name").value = d.campaign.name || "";
    $("#s-planet").value = d.campaign.planet || "";
    $("#s-sub").value = d.campaign.subtitle || "";
    $("#s-factions").innerHTML = d.factions
      .map(
        (f, i) => `<div class="fac-row" data-fi="${i}">
        <input type="color" data-k="color" value="${D.esc(f.color)}">
        <input type="text" data-k="name" value="${D.esc(f.name)}">
        <code>id: ${D.esc(f.id)}</code>
      </div>`
      )
      .join("");
    $("#s-continents").innerHTML = d.continents
      .map((c, i) => {
        const s = c.shape || {};
        const tot = D.total(c.presence);
        return `<div class="setup-cont" data-ci="${i}" id="setup-${D.esc(c.id)}">
        <div class="fields">
          <label class="f">Name<input type="text" data-k="name" value="${D.esc(c.name)}"></label>
          <label class="f wide">Description<input type="text" data-k="description" value="${D.esc(c.description || "")}"></label>
        </div>
        <div class="pres">
          ${d.factions
            .map(
              (f) => `<label><span><i class="dot" style="background:${D.esc(f.color)}"></i>${D.esc(f.name)} %</span>
              <input type="number" min="0" max="100" step="1" data-p="${D.esc(f.id)}" value="${c.presence[f.id] || ""}" placeholder="0"></label>`
            )
            .join("")}
        </div>
        <div class="ptotal" style="color:${tot === 100 ? "var(--green)" : "var(--red)"}">Total: ${D.fmtPct(tot)}${tot === 100 ? " ✓" : " (must be 100%)"}</div>
        <details><summary>Terrain &amp; shape</summary>
          <div class="fields" style="margin-top:10px">
            <label class="f">Terrain<select data-k="terrain">
              ${["temperate", "jungle", "arid", "ice"].map((t) => `<option value="${t}" ${(c.terrain || "temperate") === t ? "selected" : ""}>${t}</option>`).join("")}
            </select></label>
            ${Array.isArray(s.points)
              ? `<label class="f">Coastline roughness<input type="number" data-s="rough" min="0" max="0.9" step="0.05" value="${s.rough != null ? s.rough : 0.32}"></label>`
              : ""}
          </div>
          ${Array.isArray(s.points)
            ? `<p class="muted" style="font-size:12.5px;margin:8px 0 0">Custom outline with ${s.points.length} control points. Change the coastline itself in <code>data/campaign.json</code> under <code>shape.points</code>.</p>`
            : `<div class="shape">
            ${[["lon", "Longitude", -180, 180, 1], ["lat", "Latitude", -75, 75, 1], ["size", "Size", 5, 60, 1], ["stretch", "Stretch", 0.6, 2.5, 0.05], ["rotation", "Rotation", -180, 180, 5], ["seed", "Seed", 1, 9999, 1]]
              .map(([k, label, mn, mx, st]) => `<label class="f">${label}<input type="number" data-s="${k}" min="${mn}" max="${mx}" step="${st}" value="${s[k] != null ? s[k] : ""}"></label>`)
              .join("")}
          </div>
          <div class="row" style="margin-top:8px"><button class="btn sm" data-reroll>New random coastline</button></div>`}
        </details>
      </div>`;
      })
      .join("");
    if (!gSetup) gSetup = WarGlobe.create($("#g-setup"), {
      autoRotate: false,
      labels: "full",
      onSelect: (id) => {
        const el = document.getElementById("setup-" + id);
        if (el) el.scrollIntoView({ behavior: "smooth", block: "center" });
        gSetup.select(id);
      },
    });
    gSetup.setData(setupDraft);
    validateSetup();
  }

  function validateSetup() {
    const bad = setupDraft.continents.filter((c) => D.total(c.presence) !== 100 || Object.values(c.presence).some((v) => v < 0));
    const dirty = JSON.stringify({ c: setupDraft.campaign, f: setupDraft.factions, k: setupDraft.continents }) !==
      JSON.stringify({ c: state.data.campaign, f: state.data.factions, k: state.data.continents });
    const msg = $("#s-msg");
    if (bad.length) {
      msg.className = "msg bad";
      msg.textContent = "Power split must total 100% for: " + bad.map((c) => c.name).join(", ");
    } else {
      msg.className = "msg " + (dirty ? "" : "ok");
      msg.textContent = dirty ? "Unsaved setup changes." : "No changes.";
    }
    const btn = $("#s-save");
    btn.dataset.locked = bad.length || !dirty ? "1" : "0";
    btn.disabled = state.busy || !!bad.length || !dirty;
    btn.textContent = state.source === "demo" ? "Save to offline demo" : connected() ? "Save setup to GitHub" : "Save setup locally";
  }

  let setupGlobeTimer = null;
  function setupChanged(rerender) {
    if (rerender) renderSetup();
    else {
      clearTimeout(setupGlobeTimer);
      setupGlobeTimer = setTimeout(() => gSetup.setData(setupDraft), 120);
      validateSetup();
    }
  }

  function wireSetup() {
    [["#s-name", "name"], ["#s-planet", "planet"], ["#s-sub", "subtitle"]].forEach(([sel, k]) =>
      $(sel).addEventListener("input", (e) => {
        setupDraft.campaign[k] = e.target.value;
        setupChanged();
      })
    );
    $("#s-factions").addEventListener("input", (e) => {
      const row = e.target.closest("[data-fi]");
      if (!row) return;
      setupDraft.factions[+row.dataset.fi][e.target.dataset.k] = e.target.value;
      setupChanged();
    });
    $("#s-factions").addEventListener("change", () => renderSetup());
    $("#s-addFaction").addEventListener("click", () => {
      const name = $("#s-newFaction").value.trim();
      if (!name) return toast("Type a name for the new faction.", "err");
      let id = slug(name), n = 2;
      while (setupDraft.factions.some((f) => f.id === id)) id = slug(name) + n++;
      setupDraft.factions.push({ id, name, color: d3.hsl(Math.random() * 360, 0.55, 0.55).formatHex() });
      $("#s-newFaction").value = "";
      setupChanged(true);
    });
    const sc = $("#s-continents");
    sc.addEventListener("input", (e) => {
      const box = e.target.closest("[data-ci]");
      if (!box) return;
      const c = setupDraft.continents[+box.dataset.ci];
      const t = e.target;
      if (t.dataset.k) c[t.dataset.k] = t.value;
      if (t.dataset.p) {
        const v = parseFloat(t.value);
        if (isNaN(v) || !v) delete c.presence[t.dataset.p];
        else c.presence[t.dataset.p] = D.round(v);
        const tot = D.total(c.presence);
        const el = box.querySelector(".ptotal");
        el.style.color = tot === 100 ? "var(--green)" : "var(--red)";
        el.textContent = `Total: ${D.fmtPct(tot)}${tot === 100 ? " ✓" : " (must be 100%)"}`;
      }
      if (t.dataset.s) {
        c.shape = c.shape || {};
        const v = parseFloat(t.value);
        if (!isNaN(v)) c.shape[t.dataset.s] = v;
      }
      setupChanged();
    });
    sc.addEventListener("click", (e) => {
      if (!e.target.closest("[data-reroll]")) return;
      const box = e.target.closest("[data-ci]");
      const c = setupDraft.continents[+box.dataset.ci];
      c.shape = Object.assign({}, c.shape, { seed: Math.floor(Math.random() * 9999) + 1 });
      box.querySelector('[data-s="seed"]').value = c.shape.seed;
      setupChanged();
    });
    $("#s-addCont").addEventListener("click", () => {
      let n = setupDraft.continents.length + 1;
      while (setupDraft.continents.some((c) => c.id === "c" + n)) n++;
      const first = setupDraft.factions[0];
      setupDraft.continents.push({
        id: "c" + n,
        name: "New continent " + n,
        description: "",
        terrain: "temperate",
        shape: { lon: Math.round(Math.random() * 300 - 150), lat: Math.round(Math.random() * 100 - 50), size: 12, stretch: 1.2, rotation: 0, seed: Math.floor(Math.random() * 9999) + 1 },
        presence: first ? { [first.id]: 100 } : {},
      });
      setupChanged(true);
      const el = document.getElementById("setup-c" + n);
      el && el.scrollIntoView({ behavior: "smooth", block: "center" });
      gSetup.select("c" + n);
    });
    $("#s-discard").addEventListener("click", () => {
      setupDraft = clone(state.data);
      renderSetup();
    });
    $("#s-save").addEventListener("click", async () => {
      const snapshot = clone(setupDraft);
      const loaded = clone(state.data);
      await save((next) => {
        const changedRemote = snapshot.continents.filter((c) => {
          const remote = contById(next, c.id), mine = contById(loaded, c.id);
          return remote && mine && JSON.stringify(remote.presence) !== JSON.stringify(mine.presence);
        });
        if (changedRemote.length && !confirm(`These continents got new battle results on GitHub since you loaded: ${changedRemote
          .map((c) => c.name).join(", ")}.\n\nOK = overwrite their power split with yours. Cancel = stop and reload first.`)) throw cancelled();
        next.campaign = Object.assign({}, next.campaign, snapshot.campaign);
        next.factions = snapshot.factions;
        next.continents = snapshot.continents;
      }, "Campaign setup updated");
    });
  }

  // ================================================================= CONNECTION
  function fillConnection() {
    const s = getSettings();
    $("#c-owner").value = s.owner;
    $("#c-repo").value = s.repo;
    $("#c-branch").value = s.branch;
    $("#c-path").value = s.path;
    $("#c-token").value = getToken();
    $("#c-remember").checked = !!store.get(LS.token);
  }
  function wireConnection() {
    $("#c-save").addEventListener("click", async () => {
      const s = {
        owner: $("#c-owner").value.trim(),
        repo: $("#c-repo").value.trim().replace(/\.git$/, ""),
        branch: $("#c-branch").value.trim() || "main",
        path: $("#c-path").value.trim().replace(/^\/+/, "") || "data/campaign.json",
      };
      // allow pasting a full repo URL into "owner"
      const m = s.owner.match(/github\.com\/([^/]+)\/([^/#?]+)/);
      if (m) { s.owner = m[1]; s.repo = s.repo || m[2].replace(/\.git$/, ""); }
      store.set(LS.settings, JSON.stringify(s));
      setToken($("#c-token").value.trim(), $("#c-remember").checked);
      const msg = $("#c-msg");
      if (!connected()) {
        msg.className = "msg bad";
        msg.textContent = "Owner, repository and token are all needed.";
        return;
      }
      if (state.unpublished && !confirm("You have local changes that aren't published. Loading from GitHub will replace them. Continue?\n\n(Cancel and use “Download current JSON” first if you want to keep them.)")) return;
      msg.className = "msg";
      msg.textContent = "Connecting…";
      try {
        const { data, sha } = await ghLoad();
        useData(data, "github", sha);
        fillConnection();
        msg.className = "msg ok";
        msg.textContent = `Connected. Loaded ${data.continents.length} continents and ${data.reports.length} reports.`;
      } catch (e) {
        msg.className = "msg bad";
        msg.textContent = e.message;
        refreshConn();
      }
    });
    $("#c-forget").addEventListener("click", () => {
      setToken("");
      $("#c-token").value = "";
      $("#c-remember").checked = false;
      if (state.source === "github") state.source = "site";
      refreshConn();
      validateReport();
      validateSetup();
      $("#c-msg").className = "msg";
      $("#c-msg").textContent = "Token removed from this browser.";
    });
    $("#c-file").addEventListener("change", async (e) => {
      const f = e.target.files[0];
      if (!f) return;
      try {
        const data = JSON.parse(await f.text());
        if (!data.continents || !data.factions) throw new Error("This doesn't look like a campaign file.");
        useData(data, "file");
        toast("Loaded " + D.esc(f.name), "ok");
      } catch (err) {
        toast(D.esc(err.message), "err");
      }
      e.target.value = "";
    });
    $("#c-site").addEventListener("click", async () => {
      try {
        const res = await fetch("data/campaign.json?v=" + Date.now(), { cache: "no-store" });
        if (!res.ok) throw new Error("HTTP " + res.status);
        useData(await res.json(), "site");
        toast("Loaded from the website.", "ok");
      } catch (e) {
        toast("Couldn't load from the website: " + D.esc(e.message), "err");
      }
    });
    $("#c-dl").addEventListener("click", () => downloadJSON());
    $("#c-demo").addEventListener("click", async () => {
      if (!confirm("Reset the offline demo to the original sample battles? Your local test edits will be lost.")) return;
      D.resetOffline();
      try { await loadDemo(); toast("Offline demo reset.", "ok"); } catch (e) { toast(D.esc(e.message), "err"); }
    });
  }

  // ================================================================= boot
  $$("#tabs button").forEach((b) => b.addEventListener("click", () => showTab(b.dataset.tab)));
  window.addEventListener("beforeunload", (e) => {
    if (state.unpublished) { e.preventDefault(); e.returnValue = ""; }
  });
  wireReport();
  wireHistory();
  wireSetup();
  wireConnection();
  showTab(store.get(LS.tab, sessionStorage) || "report");
  loadInitial();
})();
