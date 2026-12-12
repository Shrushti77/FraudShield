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
const fmtCompactAmount = (n) => Number(n).toLocaleString("en-US", { notation: "compact", maximumFractionDigits: 1 });
const fmtAmount = (n) => Number(n).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const fmtPct = (p, digits = 2) => (p === null || p === undefined ? "n/a" : (p * 100).toFixed(digits) + "%");
const TYPE_LABELS = { CASH_IN: "Cash in", CASH_OUT: "Cash out", DEBIT: "Debit", PAYMENT: "Payment", TRANSFER: "Transfer" };
const FEATURE_LABELS = {
    amount: "Transaction amount", log_amount: "Log amount", recency_hours: "Hours since previous transaction",
    txn_count_24h: "Activity count feature", is_dest_new: "New sender–destination pair", hours_day: "Hour of day",
    oldbalanceOrg: "Sender balance before", newbalanceOrig: "Sender balance after",
    oldbalanceDest: "Destination balance before", newbalanceDest: "Destination balance after",
    type_CASH_IN: "Cash-in type", type_CASH_OUT: "Cash-out type", type_DEBIT: "Debit type",
    type_PAYMENT: "Payment type", type_TRANSFER: "Transfer type",
};
const SPLIT_LABELS = { test: "test split", val: "validation split" };
const NO_HISTORY = 1000000; // recency_hours value the dataset uses for "no previous transaction"
const icon = (name) => `<svg class="icon"><use href="#i-${name}"/></svg>`;

function applyTheme(theme) {
    const selected = theme === "light" ? "light" : "dark";
    document.documentElement.dataset.theme = selected;
    document.documentElement.style.colorScheme = selected;
    try { localStorage.setItem("fraudshield-theme", selected); } catch (_) { /* theme still applies for this session */ }
    document.querySelectorAll("[data-theme-toggle]").forEach((button) => {
        const next = selected === "dark" ? "light" : "dark";
        button.setAttribute("aria-label", `Switch to ${next} mode`);
        button.setAttribute("title", `Switch to ${next} mode`);
    });
}
document.querySelectorAll("[data-theme-toggle]").forEach((button) => {
    button.addEventListener("click", () => applyTheme(document.documentElement.dataset.theme === "dark" ? "light" : "dark"));
});
applyTheme(document.documentElement.dataset.theme);

// Lightweight 3D card tilt on fine pointers only; disabled for reduced-motion users.
if (window.matchMedia("(hover: hover) and (pointer: fine)").matches && !window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
    document.addEventListener("pointermove", (event) => {
        if (!(event.target instanceof Element)) return;
        const card = event.target.closest(".tilt-card");
        if (!card) return;
        const rect = card.getBoundingClientRect();
        const x = (event.clientX - rect.left) / rect.width - 0.5;
        const y = (event.clientY - rect.top) / rect.height - 0.5;
        card.style.setProperty("--tilt-x", `${(-y * 2.4).toFixed(2)}deg`);
        card.style.setProperty("--tilt-y", `${(x * 2.8).toFixed(2)}deg`);
    });
    document.addEventListener("pointerout", (event) => {
        if (!(event.target instanceof Element)) return;
        const card = event.target.closest(".tilt-card");
        if (card && !card.contains(event.relatedTarget)) {
            card.style.removeProperty("--tilt-x");
            card.style.removeProperty("--tilt-y");
        }
    });
}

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
const views = ["home", "dashboard", "policy", "transactions", "alerts", "network", "reports", "system", "detect", "about"];
let initialRoute = true;
const viewTitles = { home: "Home", dashboard: "Dashboard", policy: "Decision Policy Lab", transactions: "Transaction Analysis", alerts: "Alerts & Investigations", network: "Network Investigator", reports: "Reports & Audit", system: "System Status", detect: "Fraud Detection", about: "About" };
const loaded = {};

function showView() {
    const route = location.hash.replace("#", "");
    let name = route === "overview" ? "dashboard" : route;
    if (initialRoute && route === "dashboard") {
        name = "home";
        history.replaceState(null, "", `${location.pathname}${location.search}#home`);
    }
    initialRoute = false;
    if (!views.includes(name)) name = "home";
    views.forEach((v) => { $("view-" + v).hidden = v !== name; });
    document.querySelectorAll(".nav-link").forEach((a) => {
        const active = a.dataset.view === name;
        a.classList.toggle("active", active);
        if (active) a.setAttribute("aria-current", "page"); else a.removeAttribute("aria-current");
    });
    document.title = viewTitles[name] + " | FraudShield";
    closeMenu();
    window.scrollTo(0, 0);

    if (name === "home") loadHomeAtlas();
    if (name === "dashboard") loadDashboard();
    if (name === "policy") loadPolicy();
    if (name === "transactions") loadTransactions();
    if (name === "alerts") loadAlerts();
    if (name === "network") { renderNetworkEmpty(); if ($("networkAccount").value.trim()) loadNetwork(); }
    if (name === "reports") { loadReports(); loadAudit(); }
    if (name === "system") loadSystemStatus();
    if (name === "about") renderAbout();
    if (name === "detect" && !loaded.detect) { renderResultEmpty(); loaded.detect = true; }
}

function closeMenu() { $("sidebar").classList.remove("open"); $("scrim").classList.remove("open"); }
$("menuBtn").addEventListener("click", () => { $("sidebar").classList.add("open"); $("scrim").classList.add("open"); });
$("scrim").addEventListener("click", closeMenu);
window.addEventListener("hashchange", showView);

// ================================================================ DASHBOARD
$("dashSplit").addEventListener("change", loadDashboard);

async function loadHomeAtlas() {
    try {
        const [fraud, legitimate] = await Promise.all([
            api("/api/transactions?split=test&decision=fraud&sort=probability&page_size=3"),
            api("/api/transactions?split=test&decision=legitimate&sort=probability&page_size=3"),
        ]);
        renderRiskAtlas([...fraud.rows, ...legitimate.rows], "test", "homeRiskAtlas", "homeRiskAtlasTiles", "homeRiskAtlasSplit");
    } catch (e) {
        $("homeRiskAtlasSplit").textContent = "DATA UNAVAILABLE";
        $("homeRiskAtlasTiles").innerHTML = `<div class="risk-atlas-empty">${esc(e.message)}</div>`;
    }
}

async function loadDashboard() {
    const split = $("dashSplit").value;
    $("dashBody").innerHTML = `<div class="kpi-strip panel"><div class="kpi skeleton" style="height:110px"></div></div>
        <div class="dash-grid"><div class="panel skeleton" style="height:240px"></div><div class="panel skeleton" style="height:240px"></div></div>`;
    try {
        const [stats, top, near] = await Promise.all([
            api("/api/stats?split=" + split),
            api("/api/transactions?split=" + split + "&decision=fraud&sort=probability&page_size=3"),
            api("/api/transactions?split=" + split + "&decision=legitimate&sort=probability&page_size=3"),
        ]);
        $("dashSubtitle").textContent = `Model results on the ${SPLIT_LABELS[split]} (time steps ${stats.step_min} to ${stats.step_max}). Fraud labels come from the dataset.`;
        renderDashboard(stats, top.rows, split);
        renderRiskAtlas([...top.rows, ...near.rows], split);
    } catch (e) {
        $("dashBody").innerHTML = `<div class="panel">${errorBox(e)}</div>`;
        $("riskAtlasSplit").textContent = "DATA UNAVAILABLE";
        $("riskAtlasTiles").innerHTML = `<div class="risk-atlas-empty">${esc(e.message)}</div>`;
    }
}

function renderRiskAtlas(rows, split, atlasId = "riskAtlas", tilesId = "riskAtlasTiles", splitId = "riskAtlasSplit") {
    const atlas = $(atlasId);
    const tiles = $(tilesId);
    const slots = [
        ["18px", "-3deg"], ["32px", "0deg"], ["18px", "3deg"],
        ["8px", "-3deg"], ["23px", "0deg"], ["8px", "3deg"],
    ];
    $(splitId).textContent = `${split.toUpperCase()} · SCORED TRANSACTIONS`;
    if (!rows.length) {
        tiles.innerHTML = `<div class="risk-atlas-empty">No scored transactions available for this split.</div>`;
        return;
    }
    tiles.innerHTML = rows.slice(0, slots.length).map((row, index) => {
        const [z, yaw] = slots[index];
        const kind = row.decision === "FRAUD" ? "FLAGGED" : "UNFLAGGED";
        const riskClass = `risk-${String(row.risk_level).toLowerCase()}`;
        const accountLabel = `${row.nameOrig} to ${row.nameDest}`;
        return `<button type="button" class="risk-tile ${riskClass}" style="--tile-z:${z};--tile-yaw:${yaw};--tile-delay:${index * 55}ms" data-risk-row="${index}" aria-label="Analyze ${esc(TYPE_LABELS[row.type])}, ${fmtAmount(row.amount)} PaySim amount units, fraud score ${fmtPct(row.fraud_probability)}">
            <span class="risk-tile-top"><span class="risk-tile-kind">${kind}</span><b class="risk-tile-score">${fmtPct(row.fraud_probability, 1)}</b></span>
            <span class="risk-tile-type">${esc(TYPE_LABELS[row.type])}</span>
            <span class="risk-tile-amount" title="${fmtAmount(row.amount)} simulated PaySim amount units">${fmtCompactAmount(row.amount)}</span>
            <span class="risk-tile-accounts">${esc(accountLabel)}</span>
        </button>`;
    }).join("");
    if (window.matchMedia("(hover: hover) and (pointer: fine)").matches && !window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
        atlas.onpointermove = (event) => {
            const rect = atlas.getBoundingClientRect();
            const px = (event.clientX - rect.left) / rect.width;
            const py = (event.clientY - rect.top) / rect.height;
            atlas.style.setProperty("--glow-x", `${(px * 100).toFixed(1)}%`);
            atlas.style.setProperty("--glow-y", `${(py * 100).toFixed(1)}%`);
            atlas.style.setProperty("--pointer-tilt-x", `${((.5 - py) * 5).toFixed(2)}deg`);
            atlas.style.setProperty("--pointer-tilt-y", `${((px - .5) * 8).toFixed(2)}deg`);
        };
        atlas.onpointerleave = () => {
            ["--glow-x", "--glow-y", "--pointer-tilt-x", "--pointer-tilt-y"].forEach((name) => atlas.style.removeProperty(name));
        };
    }
    tiles.querySelectorAll("button[data-risk-row]").forEach((button) => {
        button.addEventListener("click", () => {
            fillForm(rows[Number(button.dataset.riskRow)]);
            location.hash = "#detect";
            runPrediction();
        });
    });
}

function renderDashboard(s, topRows, split) {
    const flaggedShare = s.flagged_fraud / s.total;

    // Donut chart: circumference of a circle with r = 54
    const C = 2 * Math.PI * 54;
    const flaggedLen = Math.max(flaggedShare * C, flaggedShare > 0 ? 2 : 0);
    const donut = `
        <svg class="donut" viewBox="0 0 140 140" role="img" aria-label="${fmtPct(flaggedShare)} of transactions flagged as fraud">
            <circle cx="70" cy="70" r="54" fill="none" stroke="#9bb4a0" stroke-opacity=".85" stroke-width="16"/>
            <circle cx="70" cy="70" r="54" fill="none" stroke="#f0787d" stroke-width="16"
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
            <div class="kpi tilt-card"><div class="kpi-label">Transactions analysed</div><div class="kpi-value">${fmtInt(s.total)}</div><div class="kpi-note">Time steps ${s.step_min} to ${s.step_max}</div></div>
            <div class="kpi is-danger tilt-card"><div class="kpi-label">Fraud detected</div><div class="kpi-value">${fmtInt(s.flagged_fraud)}</div><div class="kpi-note">Probability of ${s.threshold} or higher</div></div>
            <div class="kpi tilt-card"><div class="kpi-label">Legitimate</div><div class="kpi-value">${fmtInt(s.legitimate)}</div><div class="kpi-note">${fmtPct(1 - flaggedShare)} of all transactions</div></div>
            <div class="kpi is-accent tilt-card"><div class="kpi-label">Fraud detection rate</div><div class="kpi-value">${fmtPct(s.detection_rate)}</div><div class="kpi-note">${fmtInt(s.true_positives)} of ${fmtInt(s.actual_fraud)} labelled frauds caught</div></div>
        </div>

        <div class="dash-grid">
            <div class="panel panel-pad">
                <div class="panel-title"><h2>Flagged vs legitimate</h2></div>
                <div class="donut-wrap">
                    ${donut}
                    <div class="legend">
                        <div class="legend-row"><span class="swatch" style="background:#f0787d"></span><div><b>${fmtInt(s.flagged_fraud)}</b> flagged as fraud</div></div>
                        <div class="legend-row"><span class="swatch" style="background:#9bb4a0"></span><div><b>${fmtInt(s.legitimate)}</b> legitimate</div></div>
                    </div>
                </div>
            </div>
            <div class="panel panel-pad">
                <div class="panel-title"><h2>Fraud by transaction type</h2></div>
                <div class="bars">${bars}</div>
                <div class="bar-key">
                    <span><i class="key-box" style="background:#f0787d"></i>Flagged by model</span>
                    <span><i class="key-box" style="background:#d2ae70"></i>Fraud in dataset labels</span>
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

// ================================================================ DECISION POLICY LAB
let policyData = null;

$("policySplit").addEventListener("change", loadPolicy);
$("falsePositiveCost").addEventListener("change", loadPolicy);
$("falseNegativeCost").addEventListener("change", loadPolicy);
$("policyThreshold").addEventListener("input", () => {
    $("policyThresholdValue").value = Number($("policyThreshold").value).toFixed(2);
    if (policyData) renderPolicy(policyData);
});

async function loadPolicy() {
    const body = $("policyBody");
    const split = $("policySplit").value;
    const falsePositiveCost = Number($("falsePositiveCost").value);
    const falseNegativeCost = Number($("falseNegativeCost").value);
    if (!Number.isFinite(falsePositiveCost) || falsePositiveCost < 0 || falsePositiveCost > 10000 || !Number.isFinite(falseNegativeCost) || falseNegativeCost < 0 || falseNegativeCost > 10000) {
        policyData = null;
        $("policyThreshold").disabled = true;
        body.innerHTML = stateBox("error", "alert", "Invalid cost assumptions", "Enter cost units between 0 and 10,000 to compare threshold policies.");
        return;
    }
    $("policyThreshold").disabled = true;
    body.innerHTML = `<div class="policy-metrics"><div class="panel skeleton" style="height:108px"></div><div class="panel skeleton" style="height:108px"></div><div class="panel skeleton" style="height:108px"></div></div>`;
    const params = new URLSearchParams({ split, false_positive_cost: falsePositiveCost, false_negative_cost: falseNegativeCost });
    try {
        policyData = await api("/api/policy?" + params.toString());
        $("policyThreshold").disabled = false;
        renderPolicy(policyData);
    } catch (e) {
        policyData = null;
        body.innerHTML = `<div class="panel">${errorBox(e)}</div>`;
    }
}

function policyChart(curve, selectedThreshold) {
    const width = 720, height = 260, left = 48, right = 18, top = 18, bottom = 36;
    const chartWidth = width - left - right, chartHeight = height - top - bottom;
    const x = (threshold) => left + ((threshold - 0.05) / 0.9) * chartWidth;
    const y = (value) => top + (1 - value) * chartHeight;
    const chartStyle = getComputedStyle(document.documentElement);
    const series = [
        { key: "precision", label: "Precision", color: chartStyle.getPropertyValue("--chart-green").trim() },
        { key: "recall", label: "Recall", color: chartStyle.getPropertyValue("--chart-brass").trim() },
        { key: "f1", label: "F1", color: chartStyle.getPropertyValue("--chart-neutral").trim() },
    ];
    const yTicks = [0, 0.25, 0.5, 0.75, 1];
    const grid = yTicks.map((tick) => `<g><line x1="${left}" y1="${y(tick)}" x2="${width - right}" y2="${y(tick)}" stroke="var(--line-soft)" stroke-width="1"/><text x="${left - 8}" y="${y(tick) + 4}" fill="var(--muted)" text-anchor="end" font-size="11">${Math.round(tick * 100)}%</text></g>`).join("");
    const paths = series.map((item) => {
        const points = curve.filter((entry) => entry[item.key] !== null && entry[item.key] !== undefined);
        const d = points.map((entry, i) => `${i === 0 ? "M" : "L"}${x(entry.threshold).toFixed(1)},${y(entry[item.key]).toFixed(1)}`).join(" ");
        const active = curve.find((entry) => Math.abs(entry.threshold - selectedThreshold) < 1e-8);
        const marker = active && active[item.key] !== null
            ? `<circle cx="${x(active.threshold)}" cy="${y(active[item.key])}" r="4" fill="${item.color}" stroke="#111713" stroke-width="2"/>` : "";
        return `<path d="${d}" fill="none" stroke="${item.color}" stroke-width="2.5" stroke-linejoin="round" stroke-linecap="round"/>${marker}`;
    }).join("");
    const xTicks = [0.05, 0.2, 0.4, 0.6, 0.8, 0.95].map((tick) => `<text x="${x(tick)}" y="${height - 10}" fill="var(--muted)" text-anchor="middle" font-size="11">${tick.toFixed(2)}</text>`).join("");
    const selectedX = x(selectedThreshold);
    const legend = series.map((item) => `<span><i style="background:${item.color}"></i>${item.label}</span>`).join("");
    return `<div class="policy-chart-wrap"><svg class="policy-chart" viewBox="0 0 ${width} ${height}" role="img" aria-label="Precision, recall, and F1 across decision thresholds">${grid}<line x1="${selectedX}" y1="${top}" x2="${selectedX}" y2="${height - bottom}" stroke="var(--text)" stroke-dasharray="4 4" opacity=".55"/>${paths}${xTicks}<text x="${left + chartWidth / 2}" y="${height - 1}" fill="var(--muted)" text-anchor="middle" font-size="11">Model score threshold</text></svg><div class="policy-legend">${legend}</div></div>`;
}

function renderPolicy(data) {
    const threshold = Number($("policyThreshold").value);
    const point = data.curve.find((entry) => Math.abs(entry.threshold - threshold) < 1e-8);
    if (!point) return;
    const percent = (value) => fmtPct(value);
    const cost = Number(point.assumed_cost).toLocaleString("en-US", { maximumFractionDigits: 0 });
    $("policyThresholdValue").value = threshold.toFixed(2);
    $("policyBody").innerHTML = `
        <div class="policy-meta muted">${fmtInt(data.total)} labelled transactions · ${fmtInt(data.actual_fraud)} fraud labels · ${data.split === "val" ? "validation policy tuning" : "held-out test evaluation"}</div>
        <div class="policy-metrics">
            <div class="panel policy-metric tilt-card"><span>Precision</span><b>${percent(point.precision)}</b></div>
            <div class="panel policy-metric tilt-card"><span>Recall</span><b>${percent(point.recall)}</b></div>
            <div class="panel policy-metric tilt-card"><span>F1 score</span><b>${percent(point.f1)}</b></div>
            <div class="panel policy-metric tilt-card"><span>Alerts to review</span><b>${fmtInt(point.alerts)}</b></div>
            <div class="panel policy-metric tilt-card"><span>Assumed cost</span><b>${cost} units</b></div>
        </div>
        <div class="policy-layout">
            <section class="panel panel-pad">
                <div class="panel-title"><h2>Confusion matrix</h2><span class="muted">Threshold ${threshold.toFixed(2)}</span></div>
                <div class="matrix">
                    <div class="m-head"></div><div class="m-head">Actually fraud</div><div class="m-head">Actually legitimate</div>
                    <div class="m-side">Flagged</div>
                    <div class="m-cell m-good"><b>${fmtInt(point.true_positives)}</b><span>True positive</span></div>
                    <div class="m-cell m-bad"><b>${fmtInt(point.false_positives)}</b><span>False positive</span></div>
                    <div class="m-side">Not flagged</div>
                    <div class="m-cell m-bad"><b>${fmtInt(point.false_negatives)}</b><span>False negative</span></div>
                    <div class="m-cell m-good"><b>${fmtInt(point.true_negatives)}</b><span>True negative</span></div>
                </div>
                <div class="metric-row"><span class="muted">False-positive rate</span><b>${percent(point.false_positive_rate)}</b></div>
                <div class="metric-row"><span class="muted">False-negative rate</span><b>${percent(point.false_negative_rate)}</b></div>
            </section>
            <section class="panel panel-pad">
                <div class="panel-title"><h2>Threshold comparison</h2></div>
                ${policyChart(data.curve, threshold)}
                <p class="muted policy-footnote">Cost = false alerts × assumed false-alert cost + missed fraud × assumed missed-fraud cost. It is a comparison aid, not a financial-loss estimate.</p>
            </section>
        </div>`;
}

// ================================================================ TRANSACTION ANALYSIS
let txPage = 1;
let searchTimer = null;

$("fSearch").addEventListener("input", () => { clearTimeout(searchTimer); searchTimer = setTimeout(() => { txPage = 1; loadTransactions(); }, 300); });
["fDecision", "fType", "fSort", "fSplit"].forEach((id) => $(id).addEventListener("change", () => { txPage = 1; loadTransactions(); }));
$("txFilters").addEventListener("submit", (e) => e.preventDefault());
$("txExport").addEventListener("click", () => {
    const params = getTransactionFilters();
    window.location.href = "/api/transactions/export.csv?" + params.toString();
});

function getTransactionFilters(includePaging = false) {
    const values = {
        split: $("fSplit").value, decision: $("fDecision").value, type: $("fType").value,
        sort: $("fSort").value, search: $("fSearch").value.trim(),
    };
    if (includePaging) { values.page = txPage; values.page_size = 15; }
    return new URLSearchParams(values);
}

async function loadTransactions() {
    const split = $("fSplit").value;
    const params = getTransactionFilters(true);
    $("txPanel").innerHTML = `<div class="skeleton" style="height:320px;border-radius:0"></div>`;
    try {
        const data = await api("/api/transactions?" + params.toString());
        renderTransactions(data, split);
    } catch (e) {
        $("txPanel").innerHTML = errorBox(e);
    }
}

function renderTransactions(data, split) {
    $("txSubtitle").textContent = `Transactions from the ${SPLIT_LABELS[split]}. Model scores are uncalibrated and are not real-world fraud likelihood estimates.`;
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
        return `<tr style="--row-delay:${Math.min(i, 12) * 14}ms">
            <td class="num">${r.step}</td>
            <td class="id">${esc(r.nameOrig)}</td>
            <td class="id">${esc(r.nameDest)}</td>
            <td>${esc(TYPE_LABELS[r.type])}</td>
            <td class="r num">${fmtMoney(r.amount)}</td>
            <td class="r num">${fmtMoney(r.oldbalanceOrg)} → ${fmtMoney(r.newbalanceOrig)}</td>
            <td class="r"><span class="prob"><span class="num">${fmtPct(r.fraud_probability)}</span><span class="prob-bar"><i style="width:${Math.max(r.fraud_probability * 100, 2)}%;background:${probColor}"></i></span></span></td>
            <td>${decision}</td>
            <td><span class="badge badge-plain">${r.actual_label === 1 ? "Fraud" : "Legitimate"}</span></td>
            <td class="table-actions"><button class="btn btn-ghost btn-sm" data-row="${i}">Analyze</button><button class="btn btn-ghost btn-sm" data-network-row="${i}">Network</button>${r.decision === "FRAUD" ? `<button class="btn btn-ghost btn-sm" data-create-alert="${r.row_index}">Add alert</button>` : ""}</td>
        </tr>`;
    }).join("");

    const first = (data.page - 1) * data.page_size + 1;
    const last = first + data.rows.length - 1;
    $("txPanel").innerHTML = `
        <div class="table-scroll"><table>
            <thead><tr><th>Step</th><th>Sender</th><th>Destination</th><th>Type</th><th class="r">Amount</th><th class="r">Sender balance</th><th class="r">Fraud score</th><th>Model decision</th><th>Dataset label</th><th>Actions</th></tr></thead>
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
    $("txPanel").querySelectorAll("button[data-network-row]").forEach((b) => {
        b.addEventListener("click", () => {
            const row = data.rows[Number(b.dataset.networkRow)];
            $("networkAccount").value = row.nameOrig;
            $("networkSplit").value = split;
            location.hash = "#network";
        });
    });
    $("txPanel").querySelectorAll("button[data-create-alert]").forEach((b) => {
        b.addEventListener("click", () => createAlert(split, Number(b.dataset.createAlert), b));
    });
}

// ================================================================ ALERTS & INVESTIGATIONS
let alertSearchTimer = null;
$("alertFilters").addEventListener("submit", (event) => { event.preventDefault(); loadAlerts(); });
["alertStatus", "alertSplit"].forEach((id) => $(id).addEventListener("change", loadAlerts));
$("alertSearch").addEventListener("input", () => { clearTimeout(alertSearchTimer); alertSearchTimer = setTimeout(loadAlerts, 250); });

async function createAlert(split, rowIndex, button) {
    button.disabled = true;
    const oldLabel = button.textContent;
    button.textContent = "Saving…";
    try {
        const result = await api("/api/alerts", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ split, row_index: rowIndex }) });
        button.textContent = result.already_exists ? "Already queued" : "Alert saved";
        button.classList.add("alert-saved");
        window.setTimeout(() => { button.textContent = oldLabel; button.disabled = false; button.classList.remove("alert-saved"); }, 1800);
    } catch (error) {
        button.textContent = "Could not save";
        button.title = error.message;
        window.setTimeout(() => { button.textContent = oldLabel; button.disabled = false; }, 2200);
    }
}

async function loadAlerts() {
    const params = new URLSearchParams({ status: $("alertStatus").value, split: $("alertSplit").value, search: $("alertSearch").value.trim(), limit: 500 });
    $("alertBody").innerHTML = `<div class="panel skeleton" style="height:180px"></div>`;
    try {
        const data = await api("/api/alerts?" + params.toString());
        renderAlerts(data.alerts);
    } catch (error) { $("alertBody").innerHTML = `<div class="panel">${errorBox(error)}</div>`; }
}

function renderAlerts(alerts) {
    const count = { open: 0, investigating: 0, resolved: 0 };
    alerts.forEach((alert) => { if (count[alert.status] !== undefined) count[alert.status] += 1; });
    $("alertSummary").innerHTML = `<div class="alert-count-strip"><div><span>Shown</span><b>${fmtInt(alerts.length)}</b></div><div><span>Open</span><b>${fmtInt(count.open)}</b></div><div><span>Investigating</span><b>${fmtInt(count.investigating)}</b></div><div><span>Resolved</span><b>${fmtInt(count.resolved)}</b></div></div>`;
    if (!alerts.length) {
        $("alertBody").innerHTML = `<div class="panel alert-empty"><span class="empty-mark">✓</span><h2>No alerts in this view</h2><p>Flagged rows are not automatically persisted as cases. Add one from Transaction Analysis to start an investigation.</p><a class="btn btn-ghost" href="#transactions">Browse flagged transactions</a></div>`;
        return;
    }
    $("alertBody").innerHTML = alerts.map((alert) => {
        const t = alert.transaction;
        return `<article class="panel alert-card">
            <div class="alert-card-main">
                <div class="alert-card-title"><div><span class="eyebrow">CASE ${String(alert.id).padStart(5, "0")} · ${esc(alert.split.toUpperCase())} ROW ${fmtInt(alert.row_index)}</span><h2>${esc(TYPE_LABELS[t.type] || t.type)} <span class="alert-amount">${fmtAmount(t.amount)} PaySim units</span></h2></div><span class="badge ${alert.status === "open" ? "badge-fraud" : alert.status === "investigating" ? "badge-medium" : "badge-legit"}">${esc(alert.status)}</span></div>
                <div class="alert-evidence"><span>Model score <b>${fmtPct(t.fraud_probability)}</b></span><span>Dataset label <b>${t.actual_label === 1 ? "Fraud" : "Legitimate"}</b></span><span>Step <b>${fmtInt(t.step)}</b></span><span>Sender <b class="id">${esc(t.nameOrig)}</b></span><span>Destination <b class="id">${esc(t.nameDest)}</b></span></div>
            </div>
            <div class="alert-card-controls"><label class="field">Case status<select data-alert-status="${alert.id}"><option value="open" ${alert.status === "open" ? "selected" : ""}>Open</option><option value="investigating" ${alert.status === "investigating" ? "selected" : ""}>Investigating</option><option value="resolved" ${alert.status === "resolved" ? "selected" : ""}>Resolved</option></select></label><label class="field">Assignee<input type="text" data-alert-assignee="${alert.id}" value="${esc(alert.assignee)}" maxlength="120" placeholder="Unassigned"></label><label class="field alert-note-field">Investigation notes<textarea data-alert-notes="${alert.id}" maxlength="4000" placeholder="Add evidence or review notes…">${esc(alert.notes)}</textarea></label><button type="button" class="btn btn-primary btn-sm" data-save-alert="${alert.id}">Save case</button></div>
        </article>`;
    }).join("");
    $("alertBody").querySelectorAll("button[data-save-alert]").forEach((button) => button.addEventListener("click", async () => {
        const id = button.dataset.saveAlert;
        button.disabled = true;
        try {
            await api(`/api/alerts/${id}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({
                status: $("alertBody").querySelector(`[data-alert-status="${id}"]`).value,
                assignee: $("alertBody").querySelector(`[data-alert-assignee="${id}"]`).value,
                notes: $("alertBody").querySelector(`[data-alert-notes="${id}"]`).value,
            }) });
            await loadAlerts();
        } catch (error) { button.disabled = false; button.title = error.message; button.textContent = "Save failed"; }
    }));
}

// ================================================================ NETWORK INVESTIGATOR
let networkSuggestTimer = null;
$("networkForm").addEventListener("submit", (event) => { event.preventDefault(); loadNetwork(); });
$("networkSplit").addEventListener("change", () => { if ($("networkAccount").value.trim()) loadNetwork(); });
$("networkAccount").addEventListener("input", () => {
    clearTimeout(networkSuggestTimer);
    const value = $("networkAccount").value.trim();
    if (value.length < 2) { $("networkAccountSuggestions").replaceChildren(); return; }
    networkSuggestTimer = setTimeout(async () => {
        try {
            const result = await api(`/api/network/accounts?${new URLSearchParams({ q: value, split: $("networkSplit").value })}`);
            $("networkAccountSuggestions").innerHTML = result.accounts.map((item) => `<option value="${esc(item.account)}">${fmtInt(item.transaction_count)} observed rows</option>`).join("");
        } catch (_) { /* suggestions are optional */ }
    }, 260);
});

function renderNetworkEmpty() {
    $("networkSummary").innerHTML = "";
    if (!$("networkAccount").value.trim()) $("networkGraph").innerHTML = `<div class="network-empty"><div class="network-empty-mark">${icon("network")}</div><h2>Start with an account ID</h2><p>Choose an account from the dataset suggestions or enter an ID, then explore its observed counterparties.</p></div>`;
}

async function loadNetwork() {
    const account = $("networkAccount").value.trim();
    if (!account) return;
    const split = $("networkSplit").value;
    $("networkGraph").innerHTML = `<div class="skeleton" style="height:360px;margin:14px;border-radius:10px"></div>`;
    try {
        const data = await api(`/api/network?${new URLSearchParams({ account, split, limit: 14 })}`);
        renderNetwork(data);
    } catch (error) {
        $("networkSummary").innerHTML = "";
        $("networkGraph").innerHTML = `<div class="panel">${errorBox(error)}</div>`;
    }
}

function renderNetwork(data) {
    const neighbors = data.neighbors || [];
    const center = { x: 430, y: 230 };
    const radius = neighbors.length > 9 ? 176 : 150;
    const maxCount = Math.max(1, ...neighbors.map((n) => n.transaction_count));
    const nodeItems = neighbors.map((node, index) => {
        const angle = (Math.PI * 2 * index / Math.max(neighbors.length, 1)) - Math.PI / 2;
        const x = center.x + Math.cos(angle) * radius;
        const y = center.y + Math.sin(angle) * radius;
        return { ...node, x, y, r: 18 + Math.sqrt(node.transaction_count / maxCount) * 13 };
    });
    const edges = nodeItems.map((node) => `<line class="network-edge ${node.flagged_count ? "edge-flagged" : ""}" x1="${center.x}" y1="${center.y}" x2="${node.x.toFixed(1)}" y2="${node.y.toFixed(1)}"><title>${esc(node.account)} · ${fmtInt(node.transaction_count)} observed transactions · ${fmtInt(node.flagged_count)} model-flagged</title></line>`).join("");
    const nodes = nodeItems.map((node) => {
        const color = node.flagged_count ? "var(--danger)" : "var(--ok)";
        return `<g class="network-node" tabindex="0" role="button" data-network-account="${esc(node.account)}" transform="translate(${node.x.toFixed(1)} ${node.y.toFixed(1)})" aria-label="Explore account ${esc(node.account)}">
            <circle r="${node.r.toFixed(1)}" fill="var(--panel-2)" stroke="${color}" stroke-width="${node.flagged_count ? 2.5 : 1.5}"/><text class="network-node-count" text-anchor="middle" y="4">${fmtInt(node.transaction_count)}</text><text class="network-node-label" text-anchor="middle" y="${(node.r + 15).toFixed(1)}">${esc(node.account.length > 13 ? node.account.slice(0, 12) + "…" : node.account)}</text><title>${esc(node.account)} · ${fmtAmount(node.amount_total)} PaySim units total · max score ${fmtPct(node.max_fraud_probability)}</title>
        </g>`;
    }).join("");
    $("networkSummary").innerHTML = `<div class="network-metrics"><div class="panel"><span>Account</span><b class="id">${esc(data.account)}</b></div><div class="panel"><span>Linked rows in split</span><b>${fmtInt(data.transactions_in_split)}</b></div><div class="panel"><span>Model flagged</span><b>${fmtInt(data.flagged_transactions)}</b></div><div class="panel"><span>Dataset fraud labels</span><b>${fmtInt(data.dataset_fraud_labels)}</b></div></div>`;
    $("networkGraph").innerHTML = `<div class="network-graph-head"><div><h2>Observed counterparties</h2><p>${fmtInt(neighbors.length)} displayed · ${esc(data.split.toUpperCase())} split</p></div><span class="network-legend"><i class="node-normal"></i>No flagged rows <i class="node-flagged"></i>At least one flagged row</span></div><div class="network-svg-scroll"><svg class="network-svg" viewBox="0 0 860 470" role="img" aria-label="Account network showing observed PaySim counterparties">${edges}<g class="network-center"><circle cx="${center.x}" cy="${center.y}" r="36"/><text x="${center.x}" y="${center.y - 2}" text-anchor="middle">FOCUS</text><text x="${center.x}" y="${center.y + 13}" text-anchor="middle">ACCOUNT</text></g>${nodes}</svg></div><p class="network-disclaimer">${esc(data.note)}</p>`;
    $("networkGraph").querySelectorAll("[data-network-account]").forEach((node) => {
        const activate = () => { $("networkAccount").value = node.dataset.networkAccount; loadNetwork(); };
        node.addEventListener("click", activate);
        node.addEventListener("keydown", (event) => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); activate(); } });
    });
}

// ================================================================ REPORTS, AUDIT & SYSTEM STATUS
$("reportSplit").addEventListener("change", loadReports);
$("downloadReport").addEventListener("click", () => { window.location.href = `/api/reports/evaluation.csv?split=${encodeURIComponent($("reportSplit").value)}`; });
$("refreshAudit").addEventListener("click", loadAudit);
$("refreshSystem").addEventListener("click", loadSystemStatus);

async function loadReports() {
    $("reportBody").innerHTML = `<div class="policy-metrics"><div class="panel skeleton" style="height:100px"></div></div>`;
    try {
        const report = await api(`/api/reports/summary?split=${encodeURIComponent($("reportSplit").value)}`);
        const metrics = [
            ["Transactions evaluated", fmtInt(report.total)], ["Dataset fraud labels", fmtInt(report.actual_fraud_labels)],
            ["Precision", fmtPct(report.precision)], ["Recall", fmtPct(report.recall)], ["F1", fmtPct(report.f1)], ["Alerts at threshold", fmtInt(report.alerts)],
        ];
        $("reportBody").innerHTML = `<div class="report-meta panel"><div><span class="eyebrow">OFFLINE EVALUATION · ${esc(report.split.toUpperCase())}</span><h2>${esc(report.dataset)}</h2><p>Time steps ${fmtInt(report.step_min)}–${fmtInt(report.step_max)} · threshold ${report.threshold} · generated ${esc(new Date(report.generated_at).toLocaleString())}</p></div><a class="btn btn-ghost" href="/api/transactions/export.csv?split=${encodeURIComponent(report.split)}&decision=all&type=all&sort=probability"><svg class="icon"><use href="#i-download"/></svg>Full transaction CSV</a></div><div class="report-metrics">${metrics.map(([label, value]) => `<div class="panel"><span>${label}</span><b>${value}</b></div>`).join("")}</div><div class="policy-note panel"><b>Evaluation split, not live traffic</b><span>${esc(report.evaluation_type)}. PaySim is synthetic. ${esc(report.cost_note)}</span></div>`;
    } catch (error) { $("reportBody").innerHTML = `<div class="panel">${errorBox(error)}</div>`; }
}

async function loadAudit() {
    $("auditBody").innerHTML = `<div class="skeleton" style="height:120px"></div>`;
    try {
        const data = await api("/api/audit?limit=100");
        if (!data.events.length) { $("auditBody").innerHTML = `<div class="audit-empty">No recorded events yet. Predictions and alert case changes appear here.</div>`; return; }
        $("auditBody").innerHTML = data.events.map((event) => `<div class="audit-row"><div><span class="audit-event">${esc(event.event_type.replaceAll(".", " · "))}</span><span class="audit-entity">${esc(event.entity_type)}${event.entity_id ? ` #${esc(event.entity_id)}` : ""}</span></div><span class="audit-details">${esc(JSON.stringify(event.details))}</span><time datetime="${esc(event.created_at)}">${esc(new Date(event.created_at).toLocaleString())}</time></div>`).join("");
    } catch (error) { $("auditBody").innerHTML = errorBox(error); }
}

async function loadSystemStatus() {
    $("systemBody").innerHTML = `<div class="system-grid"><div class="panel skeleton" style="height:120px"></div><div class="panel skeleton" style="height:120px"></div></div>`;
    try {
        const status = await api("/api/system");
        const entries = [
            ["API", status.status === "ok" ? "Operational" : "Degraded", status.status === "ok"],
            ["XGBoost model", status.model_loaded ? "Loaded" : "Unavailable", status.model_loaded],
            ["SQLite persistence", status.database_available ? "Available" : "Unavailable", status.database_available],
            ["Optional AI summary", status.ai_summary_enabled ? "Enabled" : "Disabled", status.ai_summary_enabled],
            ["Validation data", status.datasets.val.available ? (status.datasets.val.cached ? "Loaded · cached" : "Available") : "Missing", status.datasets.val.available],
            ["Test data", status.datasets.test.available ? (status.datasets.test.cached ? "Loaded · cached" : "Available") : "Missing", status.datasets.test.available],
        ];
        $("systemBody").innerHTML = `<div class="system-overview panel"><div><span class="system-pulse ${status.status === "ok" ? "" : "is-down"}"></span><span class="eyebrow">${esc(status.status.toUpperCase())}</span><h2>Runtime health</h2><p>Process uptime ${fmtDuration(status.uptime_seconds)} · ${status.feature_count} model input features · fraud threshold ${status.threshold}</p></div></div><div class="system-grid">${entries.map(([label, value, ok]) => `<div class="panel system-item"><span class="system-indicator ${ok ? "is-ok" : "is-down"}"></span><div><span>${label}</span><b>${value}</b></div></div>`).join("")}</div><div class="system-data panel"><div><span>Persisted alert cases</span><b>${fmtInt(status.persisted_alerts)}</b></div><div><span>Audit events retained</span><b>${fmtInt(status.audit_events)}</b></div><div><span>Persistence</span><b>Local SQLite database</b></div></div><p class="muted system-footnote">Status reflects the local API process and files. It is not an external monitoring or production SLA service.</p>`;
    } catch (error) { $("systemBody").innerHTML = `<div class="panel">${errorBox(error)}</div>`; }
}

function fmtDuration(seconds) {
    const s = Math.max(0, Number(seconds) || 0);
    const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), r = s % 60;
    return h ? `${h}h ${m}m` : m ? `${m}m ${r}s` : `${r}s`;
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
        <svg class="gauge" viewBox="0 -14 200 132" role="img" aria-label="Uncalibrated fraud score ${fmtPct(p)}">
            <path class="gauge-track" d="M 20 100 A 80 80 0 0 1 180 100" fill="none" stroke-width="14" stroke-linecap="round"/>
            <path class="gauge-fill" id="gaugeFill" d="M 20 100 A 80 80 0 0 1 180 100" fill="none" stroke="${color}" stroke-width="14" stroke-linecap="round" stroke-dasharray="0 ${L}" data-target="${Math.max(p * L, 0.5)}" data-len="${L}"/>
            ${tick(0.5, "0.5")}${tick(0.8, "0.8")}
            <text class="gauge-num" x="100" y="88" text-anchor="middle">${fmtPct(p)}</text>
            <text class="gauge-cap" x="100" y="106" text-anchor="middle">uncalibrated model score</text>
        </svg>`;
}

function formatContributionValue(feature, value) {
    if (["amount", "oldbalanceOrg", "newbalanceOrig", "oldbalanceDest", "newbalanceDest"].includes(feature)) return fmtMoney(value);
    if (feature === "is_dest_new") return value >= 0.5 ? "Yes" : "No";
    if (feature.startsWith("type_")) return value >= 0.5 ? "Selected" : "Not selected";
    if (feature === "hours_day") return `${Number(value)}:00`;
    return Number(value).toLocaleString("en-US", { maximumFractionDigits: 2 });
}

function renderResult(r, input) {
    const isFraud = r.is_fraud;
    const color = r.risk_level === "HIGH" ? "var(--danger)" : r.risk_level === "MEDIUM" ? "var(--warn)" : "var(--ok)";
    const riskBadge = r.risk_level === "HIGH" ? "badge-fraud" : r.risk_level === "MEDIUM" ? "badge-medium" : "badge-legit";
    const typeName = TYPE_LABELS[$("txn_type").value];
    const contributions = Array.isArray(r.feature_contributions) ? r.feature_contributions : [];
    const maxContribution = Math.max(0.000001, ...contributions.map((item) => Math.abs(item.contribution)));
    const evidence = contributions.length
        ? `<div class="evidence-box"><div class="evidence-head"><h3>Model feature contributions</h3><span>Top ${contributions.length} · SHAP</span></div>
            ${contributions.map((item) => {
                const kind = item.contribution > 0 ? "raises" : item.contribution < 0 ? "lowers" : "neutral";
                const width = Math.min(100, Math.max(2, Math.abs(item.contribution) / maxContribution * 100));
                return `<div class="contribution-row">
                    <div class="contribution-label"><span>${esc(FEATURE_LABELS[item.feature] || item.feature)}</span><b>${esc(formatContributionValue(item.feature, item.value))}</b></div>
                    <div class="contribution-track"><i class="${kind}" style="width:${width.toFixed(1)}%"></i></div>
                    <div class="contribution-impact ${kind}">${item.contribution > 0 ? "+" : ""}${Number(item.contribution).toFixed(3)} · ${kind === "neutral" ? "no material direction" : `${kind} fraud score`}</div>
                </div>`;
            }).join("")}
            <p class="evidence-note">Contributions explain this model’s raw score, not percentage points or causation.</p></div>`
        : `<div class="evidence-box"><h3>Model feature contributions</h3><p class="muted">Attribution could not be calculated for this prediction.</p></div>`;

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
        <p class="muted score-caveat">Uncalibrated classifier score (shown on a 0–100 scale); not a verified real-world fraud likelihood.</p>
        <dl class="kv">
            <dt>Type</dt><dd>${esc(typeName)}</dd>
            <dt>Amount</dt><dd>${fmtMoney(input.amount)}</dd>
            <dt>Sender balance</dt><dd>${fmtMoney(input.oldbalanceOrg)} → ${fmtMoney(input.newbalanceOrig)}</dd>
            <dt>Destination balance</dt><dd>${fmtMoney(input.oldbalanceDest)} → ${fmtMoney(input.newbalanceDest)}</dd>
            <dt>New destination</dt><dd>${input.is_dest_new ? "Yes" : "No"}</dd>
            <dt>Hour of day</dt><dd>${input.hours_day}:00</dd>
            <dt>Model decision</dt><dd>${esc(r.decision)} (threshold ${health ? health.fraud_threshold : 0.8})</dd>
        </dl>
        ${evidence}
        ${summary}
        ${context}`;

    if (r.summary) $("summaryText").textContent = r.summary;

    // Animate the gauge to the model score
    const fill = $("gaugeFill");
    requestAnimationFrame(() => requestAnimationFrame(() => {
        fill.setAttribute("stroke-dasharray", `${fill.dataset.target} ${fill.dataset.len}`);
    }));
}

// ================================================================ ABOUT
async function renderAbout() {
    let facts = "";
    if (health) {
        facts = `<li>Fraud threshold: model score of <b>${health.fraud_threshold}</b> or higher is flagged as fraud.</li>
                 <li>AI text summary: <b>${health.ai_summary_enabled ? "enabled" : "off (no GROQ_API_KEY set)"}</b>.</li>
                 <li>Datasets available to the dashboard: <b>${health.available_splits.length ? health.available_splits.join(", ") : "none found"}</b>.</li>`;
    }
    $("aboutBody").innerHTML = `
        <div class="about-grid">
            <div class="panel span-2">
                <h2>What FraudShield does</h2>
                <p>FraudShield scores bank transactions for fraud. You enter a transaction, or pick one from the dataset, and an XGBoost classifier returns an uncalibrated model score. It is not a verified real-world fraud likelihood. Transactions at or above the threshold are flagged.</p>
            </div>
            <div class="panel">
                <h2>How a transaction is scored</h2>
                <ol>
                    <li>The form sends the transaction details to the <span class="code">/predict</span> endpoint.</li>
                    <li>The backend validates them and adds <span class="code">log_amount</span> (the log of the amount).</li>
                    <li>The 15 features go to the saved XGBoost model.</li>
                    <li>The model returns an uncalibrated score; 0.8 or higher is flagged by the current decision rule.</li>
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
showView();
checkHealth();
