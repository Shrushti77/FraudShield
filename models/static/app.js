/* FraudShield frontend: plain JavaScript, no build step.
   Talks to the FastAPI backend:
     GET  /health            -> API status
     GET  /api/stats         -> dashboard numbers
     GET  /api/transactions  -> transaction table
     GET  /api/sample        -> one real transaction (fills the form)
     POST /predict           -> fraud prediction for the form
*/

// ---------------------------------------------------------------- helpers
const $ = (id) => document.getElementById(id);

function esc(value) {
    const d = document.createElement("div");
    d.textContent = String(value);
    return d.innerHTML;
}
const fmtInt = (n) => Number(n).toLocaleString("en-US");
const fmtMoney = (n) => "$" + Number(n).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const fmtPct = (p, digits = 2) => (p === null || p === undefined ? "n/a" : (p * 100).toFixed(digits) + "%");
const TYPE_LABELS = { CASH_IN: "Cash in", CASH_OUT: "Cash out", DEBIT: "Debit", PAYMENT: "Payment", TRANSFER: "Transfer" };
const SPLIT_LABELS = { test: "test split", val: "validation split" };
const NO_HISTORY = 1000000; // recency_hours value the dataset uses for "no previous transaction"
const icon = (name) => `<svg class="icon"><use href="#i-${name}"/></svg>`;

/* Calls the API and turns every failure into an Error with a readable message. */
async function api(path, options) {
    let response;
    try {
        response = await fetch(path, options);
    } catch (e) {
        const err = new Error("Cannot reach the FraudShield API. Start the backend with: python -m uvicorn models.main:app --reload");
        err.network = true;
        throw err;
    }
    let data = null;
    try { data = await response.json(); } catch (e) { /* not JSON */ }
    if (!response.ok) {
        let message = "The API returned an error (" + response.status + ").";
        if (data && typeof data.detail === "string") message = data.detail;
        else if (data && Array.isArray(data.detail)) {
            message = data.detail.map((d) => (d.loc ? d.loc[d.loc.length - 1] + ": " : "") + d.msg).join("; ");
        }
        const err = new Error(message);
        err.status = response.status;
        throw err;
    }
    return data;
}

function stateBox(kind, iconName, title, text, extraHtml = "") {
    return `<div class="state ${kind}">${icon(iconName)}<h3>${esc(title)}</h3><p>${text}</p>${extraHtml}</div>`;
}
function errorBox(err) {
    return stateBox("error", "alert", err.network ? "API not reachable" : "Something went wrong", esc(err.message));
}

// ---------------------------------------------------------------- health / sidebar status
let health = null;
async function checkHealth() {
    const dot = document.querySelector("#apiStatus .dot");
    try {
        health = await api("/health");
        dot.className = "dot dot-ok";
        $("apiStatusText").textContent = "API connected";
    } catch (e) {
        dot.className = "dot dot-bad";
        $("apiStatusText").textContent = "API offline";
    }
}

// ---------------------------------------------------------------- navigation
const views = ["dashboard", "transactions", "detect", "about"];
const viewTitles = { dashboard: "Dashboard", transactions: "Transaction Analysis", detect: "Fraud Detection", about: "About" };
const loaded = {};

function showView() {
    let name = location.hash.replace("#", "");
    if (!views.includes(name)) name = "dashboard";
    views.forEach((v) => { $("view-" + v).hidden = v !== name; });
    document.querySelectorAll(".nav-link").forEach((a) => {
        const active = a.dataset.view === name;
        a.classList.toggle("active", active);
        if (active) a.setAttribute("aria-current", "page"); else a.removeAttribute("aria-current");
    });
    document.title = viewTitles[name] + " | FraudShield";
    closeMenu();
    window.scrollTo(0, 0);

    if (name === "dashboard") loadDashboard();
    if (name === "transactions") loadTransactions();
    if (name === "about") renderAbout();
    if (name === "detect" && !loaded.detect) { renderResultEmpty(); loaded.detect = true; }
}

function closeMenu() { $("sidebar").classList.remove("open"); $("scrim").classList.remove("open"); }
$("menuBtn").addEventListener("click", () => { $("sidebar").classList.add("open"); $("scrim").classList.add("open"); });
$("scrim").addEventListener("click", closeMenu);
window.addEventListener("hashchange", showView);

// ================================================================ DASHBOARD
$("dashSplit").addEventListener("change", loadDashboard);

async function loadDashboard() {
    const split = $("dashSplit").value;
    $("dashBody").innerHTML = `<div class="kpi-strip panel"><div class="kpi skeleton" style="height:110px"></div></div>
        <div class="dash-grid"><div class="panel skeleton" style="height:240px"></div><div class="panel skeleton" style="height:240px"></div></div>`;
    try {
        const [stats, top] = await Promise.all([
            api("/api/stats?split=" + split),
            api("/api/transactions?split=" + split + "&decision=fraud&sort=probability&page_size=5"),
        ]);
        $("dashSubtitle").textContent = `Model results on the ${SPLIT_LABELS[split]} (time steps ${stats.step_min} to ${stats.step_max}). Fraud labels come from the dataset.`;
        renderDashboard(stats, top.rows, split);
    } catch (e) {
        $("dashBody").innerHTML = `<div class="panel">${errorBox(e)}</div>`;
    }
}

function renderDashboard(s, topRows, split) {
    const flaggedShare = s.flagged_fraud / s.total;

    // Donut chart: circumference of a circle with r = 54
    const C = 2 * Math.PI * 54;
    const flaggedLen = Math.max(flaggedShare * C, flaggedShare > 0 ? 2 : 0);
    const donut = `
        <svg class="donut" viewBox="0 0 140 140" role="img" aria-label="${fmtPct(flaggedShare)} of transactions flagged as fraud">
            <circle cx="70" cy="70" r="54" fill="none" stroke="#2dd4bf" stroke-opacity=".85" stroke-width="16"/>
            <circle cx="70" cy="70" r="54" fill="none" stroke="#ff6b7a" stroke-width="16"
                    stroke-dasharray="${flaggedLen} ${C}" transform="rotate(-90 70 70)"/>
            <text x="70" y="70" text-anchor="middle" class="donut-center">${fmtPct(flaggedShare, 2)}</text>
            <text x="70" y="88" text-anchor="middle" class="donut-sub">flagged</text>
        </svg>`;

    // Bars by transaction type: flagged by model vs fraud in the dataset labels
    const types = ["CASH_IN", "CASH_OUT", "DEBIT", "PAYMENT", "TRANSFER"];
    const byType = types.map((t) => s.by_type.find((x) => x.type === t) || { type: t, total: 0, flagged: 0, actual_fraud: 0 });
    const maxVal = Math.max(1, ...byType.map((x) => Math.max(x.flagged, x.actual_fraud)));
    const bars = byType.map((x) => `
        <div class="bar-row">
            <span>${TYPE_LABELS[x.type]}</span>
            <div class="bar-track">
                <div class="bar-line"><div class="bar-fill flagged" style="width:${(x.flagged / maxVal) * 100}%"></div></div>
                <div class="bar-line"><div class="bar-fill actual" style="width:${(x.actual_fraud / maxVal) * 100}%"></div></div>
            </div>
            <span class="bar-val">${fmtInt(x.flagged)} flagged · ${fmtInt(x.actual_fraud)} actual</span>
        </div>`).join("");

    const topTable = topRows.length === 0
        ? stateBox("", "check", "No transactions flagged", "The model did not flag any transaction in this dataset.")
        : `<div class="table-scroll"><table>
            <thead><tr><th>Sender</th><th>Type</th><th class="r">Amount</th><th class="r">Probability</th></tr></thead>
            <tbody>${topRows.map((r) => `<tr>
                <td class="id">${esc(r.nameOrig)}</td><td>${esc(TYPE_LABELS[r.type])}</td>
                <td class="r num">${fmtMoney(r.amount)}</td><td class="r num">${fmtPct(r.fraud_probability)}</td></tr>`).join("")}</tbody>
          </table></div>`;

    $("dashBody").innerHTML = `
        <div class="kpi-strip panel">
            <div class="kpi"><div class="kpi-label">Transactions analysed</div><div class="kpi-value">${fmtInt(s.total)}</div><div class="kpi-note">Time steps ${s.step_min} to ${s.step_max}</div></div>
            <div class="kpi is-danger"><div class="kpi-label">Fraud detected</div><div class="kpi-value">${fmtInt(s.flagged_fraud)}</div><div class="kpi-note">Probability of ${s.threshold} or higher</div></div>
            <div class="kpi"><div class="kpi-label">Legitimate</div><div class="kpi-value">${fmtInt(s.legitimate)}</div><div class="kpi-note">${fmtPct(1 - flaggedShare)} of all transactions</div></div>
            <div class="kpi is-accent"><div class="kpi-label">Fraud detection rate</div><div class="kpi-value">${fmtPct(s.detection_rate)}</div><div class="kpi-note">${fmtInt(s.true_positives)} of ${fmtInt(s.actual_fraud)} labelled frauds caught</div></div>
        </div>

        <div class="dash-grid">
            <div class="panel panel-pad">
                <div class="panel-title"><h2>Flagged vs legitimate</h2></div>
                <div class="donut-wrap">
                    ${donut}
                    <div class="legend">
                        <div class="legend-row"><span class="swatch" style="background:#ff6b7a"></span><div><b>${fmtInt(s.flagged_fraud)}</b> flagged as fraud</div></div>
                        <div class="legend-row"><span class="swatch" style="background:#2dd4bf"></span><div><b>${fmtInt(s.legitimate)}</b> legitimate</div></div>
                    </div>
                </div>
            </div>
            <div class="panel panel-pad">
                <div class="panel-title"><h2>Fraud by transaction type</h2></div>
                <div class="bars">${bars}</div>
                <div class="bar-key">
                    <span><i class="key-box" style="background:#ff6b7a"></i>Flagged by model</span>
                    <span><i class="key-box" style="background:#38bdf8"></i>Fraud in dataset labels</span>
                </div>
            </div>
        </div>

        <div class="dash-grid-2">
            <div class="panel panel-pad">
                <div class="panel-title"><h2>How the model did</h2></div>
                <div class="matrix">
                    <div class="m-head"></div><div class="m-head">Actually fraud</div><div class="m-head">Actually legitimate</div>
                    <div class="m-side">Flagged</div>
                    <div class="m-cell m-good"><b>${fmtInt(s.true_positives)}</b><span>Caught</span></div>
                    <div class="m-cell m-bad"><b>${fmtInt(s.false_positives)}</b><span>False alarms</span></div>
                    <div class="m-side">Not flagged</div>
                    <div class="m-cell m-bad"><b>${fmtInt(s.false_negatives)}</b><span>Missed</span></div>
                    <div class="m-cell m-good"><b>${fmtInt(s.true_negatives)}</b><span>Cleared</span></div>
                </div>
                <div class="metric-row"><span class="muted">Detection rate (recall)</span><b>${fmtPct(s.detection_rate)}</b></div>
                <div class="metric-row"><span class="muted">Precision</span><b>${fmtPct(s.precision)}</b></div>
                <div class="metric-row"><span class="muted">Fraud threshold</span><b>${s.threshold}</b></div>
            </div>
            <div class="panel panel-pad">
                <div class="panel-title"><h2>Highest-risk transactions</h2><a href="#transactions">View all ${icon("arrow")}</a></div>
                ${topTable}
            </div>
        </div>`;
}

// ================================================================ TRANSACTION ANALYSIS
let txPage = 1;
let searchTimer = null;

$("fSearch").addEventListener("input", () => { clearTimeout(searchTimer); searchTimer = setTimeout(() => { txPage = 1; loadTransactions(); }, 300); });
["fDecision", "fType", "fSort", "fSplit"].forEach((id) => $(id).addEventListener("change", () => { txPage = 1; loadTransactions(); }));
$("txFilters").addEventListener("submit", (e) => e.preventDefault());

async function loadTransactions() {
    const split = $("fSplit").value;
    const params = new URLSearchParams({
        split, decision: $("fDecision").value, type: $("fType").value,
        sort: $("fSort").value, search: $("fSearch").value.trim(), page: txPage, page_size: 15,
    });
    $("txPanel").innerHTML = `<div class="skeleton" style="height:320px;border-radius:0"></div>`;
    try {
        const data = await api("/api/transactions?" + params.toString());
        renderTransactions(data, split);
    } catch (e) {
        $("txPanel").innerHTML = errorBox(e);
    }
}

function renderTransactions(data, split) {
    $("txSubtitle").textContent = `Transactions from the ${SPLIT_LABELS[split]}, scored by the model.`;
    if (data.total === 0) {
        $("txPanel").innerHTML = stateBox("", "search", "No transactions match these filters",
            "Try a different account ID, type or model decision.",
            `<button class="btn btn-ghost btn-sm" id="clearFilters">Clear filters</button>`);
        $("clearFilters").addEventListener("click", () => {
            $("fSearch").value = ""; $("fDecision").value = "all"; $("fType").value = "all"; txPage = 1; loadTransactions();
        });
        return;
    }

    const rows = data.rows.map((r, i) => {
        const probColor = r.risk_level === "HIGH" ? "var(--danger)" : r.risk_level === "MEDIUM" ? "var(--warn)" : "var(--ok)";
        const decision = r.decision === "FRAUD"
            ? `<span class="badge badge-fraud">${icon("alert")}Fraud</span>`
            : r.risk_level === "MEDIUM"
                ? `<span class="badge badge-medium">${icon("check")}Legitimate, medium risk</span>`
                : `<span class="badge badge-legit">${icon("check")}Legitimate</span>`;
        return `<tr>
            <td class="num">${r.step}</td>
            <td class="id">${esc(r.nameOrig)}</td>
            <td class="id">${esc(r.nameDest)}</td>
            <td>${esc(TYPE_LABELS[r.type])}</td>
            <td class="r num">${fmtMoney(r.amount)}</td>
            <td class="r num">${fmtMoney(r.oldbalanceOrg)} → ${fmtMoney(r.newbalanceOrig)}</td>
            <td class="r"><span class="prob"><span class="num">${fmtPct(r.fraud_probability)}</span><span class="prob-bar"><i style="width:${Math.max(r.fraud_probability * 100, 2)}%;background:${probColor}"></i></span></span></td>
            <td>${decision}</td>
            <td><span class="badge badge-plain">${r.actual_label === 1 ? "Fraud" : "Legitimate"}</span></td>
            <td><button class="btn btn-ghost btn-sm" data-row="${i}">Analyze</button></td>
        </tr>`;
    }).join("");

    const first = (data.page - 1) * data.page_size + 1;
    const last = first + data.rows.length - 1;
    $("txPanel").innerHTML = `
        <div class="table-scroll"><table>
            <thead><tr><th>Step</th><th>Sender</th><th>Destination</th><th>Type</th><th class="r">Amount</th><th class="r">Sender balance</th><th class="r">Fraud probability</th><th>Model decision</th><th>Dataset label</th><th></th></tr></thead>
            <tbody>${rows}</tbody>
        </table></div>
        <div class="pager">
            <span>Showing ${fmtInt(first)} to ${fmtInt(last)} of ${fmtInt(data.total)}</span>
            <div class="btns">
                <button class="btn btn-ghost btn-sm" id="prevPage" ${data.page <= 1 ? "disabled" : ""}>Previous</button>
                <span style="align-self:center">Page ${fmtInt(data.page)} of ${fmtInt(data.pages)}</span>
                <button class="btn btn-ghost btn-sm" id="nextPage" ${data.page >= data.pages ? "disabled" : ""}>Next</button>
            </div>
        </div>`;

    $("prevPage").addEventListener("click", () => { txPage -= 1; loadTransactions(); });
    $("nextPage").addEventListener("click", () => { txPage += 1; loadTransactions(); });
    $("txPanel").querySelectorAll("button[data-row]").forEach((b) => {
        b.addEventListener("click", () => {
            fillForm(data.rows[Number(b.dataset.row)]);
            location.hash = "#detect";
            runPrediction();
        });
    });
}

// ================================================================ FRAUD DETECTION FORM
const numberFields = ["amount", "hours_day", "oldbalanceOrg", "newbalanceOrig", "oldbalanceDest", "newbalanceDest", "recency_hours", "txn_count_24h"];
const integerFields = ["hours_day", "txn_count_24h"];
let loadedContext = null; // set when the form was filled from a dataset transaction

const form = $("fraudForm");
form.addEventListener("submit", (e) => { e.preventDefault(); runPrediction(); });
form.addEventListener("input", () => { loadedContext = null; $("sampleNote").textContent = "Sample buttons fill the form with a real transaction from the test split."; });
form.addEventListener("reset", () => { setTimeout(() => { $("recency_hours").disabled = false; clearErrors(); loadedContext = null; renderResultEmpty(); }, 0); });

$("firstTxn").addEventListener("change", (e) => {
    $("recency_hours").disabled = e.target.checked;
    if (e.target.checked) $("recency_hours").value = NO_HISTORY;
    else $("recency_hours").value = "";
});
$("sampleFraud").addEventListener("click", () => loadSample("fraud"));
$("sampleLegit").addEventListener("click", () => loadSample("legitimate"));

async function loadSample(kind) {
    const btn = kind === "fraud" ? $("sampleFraud") : $("sampleLegit");
    btn.disabled = true;
    try {
        const row = await api("/api/sample?kind=" + kind);
        fillForm(row);
    } catch (e) {
        $("sampleNote").textContent = "Could not load a sample: " + e.message;
    } finally {
        btn.disabled = false;
    }
}

function fillForm(row) {
    clearErrors();
    $("txn_type").value = row.type;
    numberFields.forEach((f) => { $(f).value = row[f]; });
    $("is_dest_new").value = String(row.is_dest_new);
    const noHistory = row.recency_hours >= NO_HISTORY;
    $("firstTxn").checked = noHistory;
    $("recency_hours").disabled = noHistory;
    loadedContext = row;
    $("sampleNote").textContent = `Filled from a real transaction (${row.nameOrig}, time step ${row.step}). Its recorded label in the dataset is ${row.actual_label === 1 ? "fraud" : "legitimate"}.`;
}

function clearErrors() {
    form.querySelectorAll(".err").forEach((e) => { e.textContent = ""; });
    form.querySelectorAll(".invalid").forEach((e) => e.classList.remove("invalid"));
}
function setError(id, message) {
    const el = form.querySelector(`.err[data-for="${id}"]`);
    if (el) el.textContent = message;
    $(id).classList.add("invalid");
}

/* Checks the form in the browser first; the API checks the same rules again. */
function readForm() {
    clearErrors();
    let ok = true;
    const v = {};
    if (!$("txn_type").value) { setError("txn_type", "Choose a transaction type."); ok = false; }
    numberFields.forEach((f) => {
        const raw = $(f).value.trim();
        const n = Number(raw);
        if (raw === "" || Number.isNaN(n)) { setError(f, "Enter a number."); ok = false; return; }
        if (n < 0) { setError(f, "Must be 0 or more."); ok = false; return; }
        if (integerFields.includes(f) && !Number.isInteger(n)) { setError(f, "Enter a whole number."); ok = false; return; }
        if (f === "hours_day" && n > 23) { setError(f, "Must be between 0 and 23."); ok = false; return; }
        v[f] = n;
    });
    if (!ok) return null;

    const t = $("txn_type").value;
    return {
        ...v,
        is_dest_new: Number($("is_dest_new").value),
        type_CASH_IN: t === "CASH_IN" ? 1 : 0,
        type_CASH_OUT: t === "CASH_OUT" ? 1 : 0,
        type_DEBIT: t === "DEBIT" ? 1 : 0,
        type_PAYMENT: t === "PAYMENT" ? 1 : 0,
        type_TRANSFER: t === "TRANSFER" ? 1 : 0,
    };
}

async function runPrediction() {
    const payload = readForm();
    if (!payload) {
        const firstBad = form.querySelector(".invalid");
        if (firstBad) firstBad.focus();
        renderResultMessage(stateBox("error", "alert", "Check the form", "Some fields are missing or invalid. Fix the highlighted fields and analyze again."));
        return;
    }

    const btn = $("predictBtn");
    btn.disabled = true;
    btn.querySelector("span").textContent = "Analyzing…";
    $("resultPanel").innerHTML = `<div class="skeleton" style="height:150px;margin-bottom:16px"></div><div class="skeleton" style="height:14px;margin-bottom:10px"></div><div class="skeleton" style="height:14px;width:70%"></div>`;

    try {
        const result = await api("/predict", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(payload),
        });
        renderResult(result, payload);
        if (window.innerWidth < 1100) $("resultPanel").scrollIntoView({ behavior: "smooth", block: "start" });
    } catch (e) {
        renderResultMessage(errorBox(e));
    } finally {
        btn.disabled = false;
        btn.querySelector("span").textContent = "Analyze transaction";
    }
}

function renderResultEmpty() {
    renderResultMessage(stateBox("", "scan", "No analysis yet",
        "Fill in the transaction details and choose <b>Analyze transaction</b>. You can also load a real transaction with the buttons above the form."));
}
function renderResultMessage(html) { $("resultPanel").innerHTML = html; }

function gaugeSvg(p, color) {
    const L = Math.PI * 80; // length of the half circle (radius 80)
    const tick = (t, label) => {
        const a = Math.PI * (1 - t);
        const x1 = 100 + 72 * Math.cos(a), y1 = 100 - 72 * Math.sin(a);
        const x2 = 100 + 90 * Math.cos(a), y2 = 100 - 90 * Math.sin(a);
        const lx = 100 + 101 * Math.cos(a), ly = 100 - 101 * Math.sin(a);
        const anchor = t > 0.5 ? "start" : t < 0.5 ? "end" : "middle";
        return `<line class="gauge-tick" x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}"/><text class="gauge-tick-label" x="${lx}" y="${ly}" text-anchor="${anchor}" dominant-baseline="middle">${label}</text>`;
    };
    return `
        <svg class="gauge" viewBox="0 -14 200 132" role="img" aria-label="Fraud probability ${fmtPct(p)}">
            <path class="gauge-track" d="M 20 100 A 80 80 0 0 1 180 100" fill="none" stroke-width="14" stroke-linecap="round"/>
            <path class="gauge-fill" id="gaugeFill" d="M 20 100 A 80 80 0 0 1 180 100" fill="none" stroke="${color}" stroke-width="14" stroke-linecap="round" stroke-dasharray="0 ${L}" data-target="${Math.max(p * L, 0.5)}" data-len="${L}"/>
            ${tick(0.5, "0.5")}${tick(0.8, "0.8")}
            <text class="gauge-num" x="100" y="88" text-anchor="middle">${fmtPct(p)}</text>
            <text class="gauge-cap" x="100" y="106" text-anchor="middle">fraud probability</text>
        </svg>`;
}

function renderResult(r, input) {
    const isFraud = r.is_fraud;
    const color = r.risk_level === "HIGH" ? "var(--danger)" : r.risk_level === "MEDIUM" ? "var(--warn)" : "var(--ok)";
    const riskBadge = r.risk_level === "HIGH" ? "badge-fraud" : r.risk_level === "MEDIUM" ? "badge-medium" : "badge-legit";
    const typeName = TYPE_LABELS[$("txn_type").value];

    const summary = r.summary
        ? `<div class="summary-box"><h3>AI analysis</h3><p id="summaryText"></p></div>`
        : `<div class="summary-box off"><h3>AI analysis</h3><p>The written summary is switched off. Add <span class="code">GROQ_API_KEY</span> to a <span class="code">.env</span> file and restart the server to turn it on. The prediction above does not depend on it.</p></div>`;

    const context = loadedContext
        ? `<p class="chip-note">Dataset label for this transaction: <b>${loadedContext.actual_label === 1 ? "Fraud" : "Legitimate"}</b>. The result above is the model's live prediction.</p>` : "";

    $("resultPanel").innerHTML = `
        <div class="result-head">
            <span class="verdict ${isFraud ? "is-fraud" : "is-legit"}">${icon(isFraud ? "alert" : "check")}${isFraud ? "Fraud detected" : "Looks legitimate"}</span>
            <span class="badge ${riskBadge}">${r.risk_level[0] + r.risk_level.slice(1).toLowerCase()} risk</span>
        </div>
        ${gaugeSvg(r.fraud_probability, color)}
        <dl class="kv">
            <dt>Type</dt><dd>${esc(typeName)}</dd>
            <dt>Amount</dt><dd>${fmtMoney(input.amount)}</dd>
            <dt>Sender balance</dt><dd>${fmtMoney(input.oldbalanceOrg)} → ${fmtMoney(input.newbalanceOrig)}</dd>
            <dt>Destination balance</dt><dd>${fmtMoney(input.oldbalanceDest)} → ${fmtMoney(input.newbalanceDest)}</dd>
            <dt>New destination</dt><dd>${input.is_dest_new ? "Yes" : "No"}</dd>
            <dt>Hour of day</dt><dd>${input.hours_day}:00</dd>
            <dt>Model decision</dt><dd>${esc(r.decision)} (threshold ${health ? health.fraud_threshold : 0.8})</dd>
        </dl>
        ${summary}
        ${context}`;

    if (r.summary) $("summaryText").textContent = r.summary;

    // Animate the gauge to the real probability
    const fill = $("gaugeFill");
    requestAnimationFrame(() => requestAnimationFrame(() => {
        fill.setAttribute("stroke-dasharray", `${fill.dataset.target} ${fill.dataset.len}`);
    }));
}

// ================================================================ ABOUT
async function renderAbout() {
    let facts = "";
    if (health) {
        facts = `<li>Fraud threshold: probability of <b>${health.fraud_threshold}</b> or higher is flagged as fraud.</li>
                 <li>AI text summary: <b>${health.ai_summary_enabled ? "enabled" : "off (no GROQ_API_KEY set)"}</b>.</li>
                 <li>Datasets available to the dashboard: <b>${health.available_splits.length ? health.available_splits.join(", ") : "none found"}</b>.</li>`;
    }
    $("aboutBody").innerHTML = `
        <div class="about-grid">
            <div class="panel span-2">
                <h2>What FraudShield does</h2>
                <p>FraudShield scores bank transactions for fraud. You enter a transaction, or pick one from the dataset, and an XGBoost classifier returns the probability that it is fraudulent. Transactions at or above the threshold are flagged.</p>
            </div>
            <div class="panel">
                <h2>How a transaction is scored</h2>
                <ol>
                    <li>The form sends the transaction details to the <span class="code">/predict</span> endpoint.</li>
                    <li>The backend validates them and adds <span class="code">log_amount</span> (the log of the amount).</li>
                    <li>The 15 features go to the saved XGBoost model.</li>
                    <li>The model returns a fraud probability; 0.8 or higher is flagged as fraud.</li>
                </ol>
            </div>
            <div class="panel">
                <h2>Model and data</h2>
                <ul>
                    <li>XGBoost classifier: 100 trees, max depth 6, learning rate 0.1.</li>
                    <li>Trained on the PaySim dataset, a simulation of mobile-money transactions.</li>
                    <li>Split by time: 70% train, 15% validation, 15% test.</li>
                    ${facts}
                </ul>
            </div>
            <div class="panel">
                <h2>Credits</h2>
                <p>FraudShield is built on the open-source project FinSecure-AI by Jayesh Vishwakarma. The machine-learning pipeline and model come from that project. The interface, path handling and API integration were reworked for FraudShield.</p>
            </div>
            <div class="panel">
                <h2>Limitations</h2>
                <ul>
                    <li>PaySim is synthetic data, so results do not show how the model would perform on real bank traffic.</li>
                    <li>The dashboard shows saved dataset splits, not a live transaction feed.</li>
                    <li>This is a learning project, not a production fraud system.</li>
                </ul>
            </div>
        </div>`;
}

// ---------------------------------------------------------------- start
checkHealth().then(showView);
