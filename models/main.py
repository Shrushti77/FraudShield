"""
FraudShield - Financial Fraud Detection System
FastAPI backend: serves the dashboard, scores transactions with the XGBoost model.

Original project: FinSecure-AI by Jayesh Vishwakarma.
Run from the project root:  python -m uvicorn models.main:app --reload
"""
from fastapi import FastAPI, HTTPException, Query
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from pydantic import BaseModel, ConfigDict, Field, model_validator
from fastapi.staticfiles import StaticFiles
import joblib
from fastapi.responses import FileResponse
import pandas as pd
import numpy as np
import xgboost as xgb
import os
import csv
import io
import json
import sqlite3
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Optional
from fastapi.responses import StreamingResponse
from dotenv import load_dotenv

# ---------------------------------------------------------------------------
# Paths (relative to the project, so they work on any computer)
# ---------------------------------------------------------------------------
BASE_DIR = Path(__file__).resolve().parent.parent
MODEL_PATH = BASE_DIR / "models" / "xboost_model.pkl"
STATIC_DIR = BASE_DIR / "models" / "static"
DATA_DIR = BASE_DIR / "splitted_DS"

load_dotenv(BASE_DIR / ".env")

app = FastAPI(title="FraudShield API")


@app.exception_handler(RequestValidationError)
async def validation_error_response(request, exc):
    # Excluding raw input values keeps rejected NaN/Infinity payloads from
    # breaking Starlette's strict JSON response serialization.
    detail = [
        {"loc": list(error["loc"]), "type": error["type"], "msg": error["msg"]}
        for error in exc.errors()
    ]
    return JSONResponse(status_code=422, content={"detail": detail})


# Same-origin UI and API; do not enable wildcard credentialed CORS.
# Mount static files
app.mount("/static", StaticFiles(directory=STATIC_DIR), name="static")

# ---------------------------------------------------------------------------
# Load the trained XGBoost model (the original, unchanged)
# ---------------------------------------------------------------------------
if not MODEL_PATH.exists():
    raise FileNotFoundError(
        f"Trained model not found at {MODEL_PATH}. "
        "Expected file: models/xboost_model.pkl (or create it with train_lr.py)."
    )
model = joblib.load(MODEL_PATH)

# ---------------------------------------------------------------------------
# Optional: AI text summary using Groq. The app works without it.
# Set GROQ_API_KEY in a .env file to turn it on.
# ---------------------------------------------------------------------------
llm = None
if os.getenv("GROQ_API_KEY"):
    try:
        from langchain_groq import ChatGroq
        llm = ChatGroq(
            model="openai/gpt-oss-20b",
            temperature=0,
            groq_api_key=os.getenv("GROQ_API_KEY"),
        )
    except ImportError:
        print("GROQ_API_KEY is set but langchain-groq is not installed. AI summary disabled.")

features = [
    "amount", "log_amount", "recency_hours", "txn_count_24h", "is_dest_new", "hours_day",
    "oldbalanceOrg", "newbalanceOrig", "oldbalanceDest", "newbalanceDest",
    "type_CASH_IN", "type_CASH_OUT", "type_DEBIT", "type_PAYMENT", "type_TRANSFER"
]
type_columns = ["type_CASH_IN", "type_CASH_OUT", "type_DEBIT", "type_PAYMENT", "type_TRANSFER"]

FRAUD_THRESHOLD = 0.8   # original threshold: model score >= 0.8 means FRAUD
SCORE_CALIBRATED = False
SCORE_NOTE = "XGBoost predict_proba scores have not been empirically calibrated; do not interpret them as real-world fraud likelihoods."


def get_risk_level(fraud_prob):
    if fraud_prob >= 0.8:
        return "HIGH"
    elif fraud_prob >= 0.5:
        return "MEDIUM"
    else:
        return "LOW"


class Transaction(BaseModel):
    model_config = ConfigDict(allow_inf_nan=False, extra="forbid")

    amount: float = Field(ge=0)
    recency_hours: float = Field(ge=0)
    txn_count_24h: int = Field(ge=0)
    is_dest_new: int = Field(ge=0, le=1)
    hours_day: int = Field(ge=0, le=23)
    oldbalanceOrg: float = Field(ge=0)
    newbalanceOrig: float = Field(ge=0)
    oldbalanceDest: float = Field(ge=0)
    newbalanceDest: float = Field(ge=0)
    type_CASH_IN: int = Field(ge=0, le=1)
    type_CASH_OUT: int = Field(ge=0, le=1)
    type_DEBIT: int = Field(ge=0, le=1)
    type_PAYMENT: int = Field(ge=0, le=1)
    type_TRANSFER: int = Field(ge=0, le=1)

    @model_validator(mode="after")
    def exactly_one_type(self):
        # The model was trained with one-hot transaction types, so exactly one flag must be 1
        if self.type_CASH_IN + self.type_CASH_OUT + self.type_DEBIT + self.type_PAYMENT + self.type_TRANSFER != 1:
            raise ValueError("Exactly one transaction type flag (type_CASH_IN, type_CASH_OUT, type_DEBIT, type_PAYMENT, type_TRANSFER) must be 1.")
        return self


class FeatureContribution(BaseModel):
    feature: str
    value: float
    contribution: float
    direction: str


class PredictionResponse(BaseModel):
    fraud_probability: float  # legacy field name; this is an uncalibrated model score
    score_calibrated: bool = False
    score_note: str = SCORE_NOTE
    is_fraud: bool
    decision: str
    risk_level: str
    feature_contributions: list[FeatureContribution]
    summary: Optional[str] = None   # None when the AI summary is not configured


class AlertCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    split: str = Field(pattern="^(test|val)$")
    row_index: int = Field(ge=0)
    notes: str = Field(default="", max_length=4000)


class AlertUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    status: Optional[str] = Field(default=None, pattern="^(open|investigating|resolved)$")
    assignee: Optional[str] = Field(default=None, max_length=120)
    notes: Optional[str] = Field(default=None, max_length=4000)


DB_PATH = BASE_DIR / "fraudshield.sqlite3"
APP_STARTED_AT = time.time()


def db_connect():
    connection = sqlite3.connect(DB_PATH, timeout=10)
    connection.row_factory = sqlite3.Row
    return connection


def init_db():
    with db_connect() as connection:
        connection.execute("""CREATE TABLE IF NOT EXISTS alerts (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            split TEXT NOT NULL CHECK(split IN ('test','val')),
            row_index INTEGER NOT NULL CHECK(row_index >= 0),
            transaction_json TEXT NOT NULL,
            status TEXT NOT NULL DEFAULT 'open' CHECK(status IN ('open','investigating','resolved')),
            assignee TEXT NOT NULL DEFAULT '',
            notes TEXT NOT NULL DEFAULT '',
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL,
            UNIQUE(split, row_index)
        )""")
        connection.execute("""CREATE TABLE IF NOT EXISTS audit_events (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            event_type TEXT NOT NULL,
            entity_type TEXT NOT NULL,
            entity_id TEXT NOT NULL DEFAULT '',
            details_json TEXT NOT NULL DEFAULT '{}',
            created_at TEXT NOT NULL
        )""")
        connection.execute("CREATE INDEX IF NOT EXISTS idx_alerts_status_updated ON alerts(status, updated_at DESC)")
        connection.execute("CREATE INDEX IF NOT EXISTS idx_audit_created ON audit_events(created_at DESC)")


def utc_now():
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def record_audit_in(connection, event_type, entity_type, entity_id="", details=None):
    connection.execute(
        "INSERT INTO audit_events(event_type, entity_type, entity_id, details_json, created_at) VALUES(?,?,?,?,?)",
        (event_type, entity_type, str(entity_id), json.dumps(details or {}, separators=(",", ":")), utc_now()),
    )


def record_audit(event_type, entity_type, entity_id="", details=None):
    with db_connect() as connection:
        record_audit_in(connection, event_type, entity_type, entity_id, details)


init_db()


@app.get("/")
def home():
    return FileResponse(STATIC_DIR / "index.html")


@app.get("/health")
def health():
    """Tells the frontend what is available."""
    return {
        "status": "ok",
        "model_loaded": True,
        "ai_summary_enabled": llm is not None,
        "fraud_threshold": FRAUD_THRESHOLD,
        "score_calibrated": SCORE_CALIBRATED,
        "score_note": SCORE_NOTE,
        "available_splits": [n for n in ("test", "val") if (DATA_DIR / f"{n}.parquet").exists()],
    }


@app.post("/predict", response_model=PredictionResponse)
def predict_fraud(transaction: Transaction):

    txn_dict = transaction.model_dump()
    txn_dict['log_amount'] = np.log1p(txn_dict['amount'])

    df = pd.DataFrame([txn_dict])
    X = df[features]

    fraud_prob = float(model.predict_proba(X)[0, 1])
    is_fraud = fraud_prob >= FRAUD_THRESHOLD
    risk_level = get_risk_level(fraud_prob)

    # Native XGBoost TreeSHAP contributions explain the model margin for this row.
    feature_contributions = []
    try:
        raw_contributions = model.get_booster().predict(xgb.DMatrix(X), pred_contribs=True)[0]
        ranked = sorted(zip(features, raw_contributions[:-1]), key=lambda item: abs(float(item[1])), reverse=True)[:6]
        feature_contributions = [
            {
                "feature": name,
                "value": float(X.iloc[0][name]),
                "contribution": float(contribution),
                "direction": "raises" if contribution > 0 else "lowers" if contribution < 0 else "neutral",
            }
            for name, contribution in ranked
        ]
    except Exception as e:
        print(f"Could not compute XGBoost feature contributions: {e}")

    if txn_dict['type_TRANSFER'] == 1:
        txn_type = "TRANSFER"
    elif txn_dict['type_CASH_OUT'] == 1:
        txn_type = "CASH_OUT"
    elif txn_dict['type_PAYMENT'] == 1:
        txn_type = "PAYMENT"
    elif txn_dict['type_CASH_IN'] == 1:
        txn_type = "CASH_IN"
    else:
        txn_type = "DEBIT"

    summary = None
    if llm is not None and feature_contributions:
        evidence_lines = "\n".join(
            f"- {item['feature']} = {item['value']:.6g}; SHAP contribution = {item['contribution']:+.5f} ({item['direction']} model score)"
            for item in feature_contributions
        )
        prompt = f"""You are a fraud analyst summarizing model evidence for a human reviewer.

MODEL OUTPUT:
- Fraud score: {fraud_prob*100:.2f}%
- Decision at threshold {FRAUD_THRESHOLD}: {"FRAUD" if is_fraud else "LEGITIMATE"}
- Risk level: {risk_level}

TOP XGBOOST SHAP CONTRIBUTIONS (raw model margin, not percentage points):
{evidence_lines}

Transaction type: {txn_type}; amount: ${txn_dict['amount']:,.2f}.

Write 2-3 concise sentences grounded only in the supplied SHAP contributions. Describe positive contributions as raising and negative contributions as lowering the model score. Do not infer intent, causality, or facts not shown here. State that contributions explain model behavior, not proof of fraud."""

        try:
            response = llm.invoke(
                [
                    {"role": "system", "content": "You are a financial fraud detection expert."},
                    {"role": "user", "content": prompt}
                ]
            )
            summary = response.content.strip()
        except Exception as e:
            summary = f"Error generating summary: {str(e)}"

    record_audit("prediction.scored", "prediction", details={
        "decision": "FRAUD" if is_fraud else "LEGITIMATE",
        "risk_level": risk_level,
        "fraud_probability": round(fraud_prob, 4),
        "score_calibrated": SCORE_CALIBRATED,
        "threshold": FRAUD_THRESHOLD,
    })
    return {
        "fraud_probability": round(fraud_prob, 4),
        "score_calibrated": SCORE_CALIBRATED,
        "score_note": SCORE_NOTE,
        "is_fraud": is_fraud,
        "decision": "FRAUD" if is_fraud else "LEGITIMATE",
        "risk_level": risk_level,
        "feature_contributions": feature_contributions,
        "summary": summary
    }


# ---------------------------------------------------------------------------
# Dashboard endpoints: score the saved test/validation data with the same model
# ---------------------------------------------------------------------------
_scored_cache = {}


def load_scored(split):
    """Load splitted_DS/<split>.parquet, score every row with the model, cache the result."""
    if split not in ("test", "val"):
        raise HTTPException(status_code=400, detail="split must be 'test' or 'val'.")
    if split in _scored_cache:
        return _scored_cache[split]

    path = DATA_DIR / f"{split}.parquet"
    if not path.exists():
        raise HTTPException(
            status_code=404,
            detail=f"Dataset file not found. Expected: splitted_DS/{split}.parquet in the project folder.",
        )

    df = pd.read_parquet(path).reset_index(drop=True)
    df["fraud_probability"] = model.predict_proba(df[features])[:, 1]
    df["predicted_fraud"] = df["fraud_probability"] >= FRAUD_THRESHOLD
    df["type"] = df[type_columns].astype(int).idxmax(axis=1).str.replace("type_", "", regex=False)
    _scored_cache[split] = df
    return df


def row_to_dict(row):
    p = float(row["fraud_probability"])
    return {
        "step": int(row["step"]),
        "nameOrig": str(row["nameOrig"]),
        "nameDest": str(row["nameDest"]),
        "type": str(row["type"]),
        "amount": float(row["amount"]),
        "oldbalanceOrg": float(row["oldbalanceOrg"]),
        "newbalanceOrig": float(row["newbalanceOrig"]),
        "oldbalanceDest": float(row["oldbalanceDest"]),
        "newbalanceDest": float(row["newbalanceDest"]),
        "recency_hours": float(row["recency_hours"]),
        "txn_count_24h": int(row["txn_count_24h"]),
        "is_dest_new": int(row["is_dest_new"]),
        "hours_day": int(row["hours_day"]),
        "fraud_probability": round(p, 4),  # legacy name; uncalibrated model score
        "score_calibrated": SCORE_CALIBRATED,
        "score_note": SCORE_NOTE,
        "decision": "FRAUD" if p >= FRAUD_THRESHOLD else "LEGITIMATE",
        "risk_level": get_risk_level(p),
        "actual_label": int(row["isFraud"]),
    }


@app.get("/api/stats")
def get_stats(split: str = "test"):
    df = load_scored(split)
    actual = df["isFraud"] == 1
    flagged = df["predicted_fraud"]

    total = len(df)
    flagged_count = int(flagged.sum())
    actual_count = int(actual.sum())
    true_pos = int((flagged & actual).sum())

    by_type = []
    for t, g in df.groupby("type"):
        by_type.append({
            "type": t,
            "total": int(len(g)),
            "flagged": int(g["predicted_fraud"].sum()),
            "actual_fraud": int((g["isFraud"] == 1).sum()),
        })

    return {
        "split": split,
        "step_min": int(df["step"].min()),
        "step_max": int(df["step"].max()),
        "threshold": FRAUD_THRESHOLD,
        "score_calibrated": SCORE_CALIBRATED,
        "score_note": SCORE_NOTE,
        "total": total,
        "flagged_fraud": flagged_count,
        "legitimate": total - flagged_count,
        "actual_fraud": actual_count,
        "true_positives": true_pos,
        "false_positives": flagged_count - true_pos,
        "false_negatives": actual_count - true_pos,
        "true_negatives": total - flagged_count - (actual_count - true_pos),
        "detection_rate": true_pos / actual_count if actual_count else None,   # recall
        "precision": true_pos / flagged_count if flagged_count else None,
        "by_type": by_type,
    }


def policy_metrics(df, threshold, false_positive_cost, false_negative_cost):
    actual = df["isFraud"].to_numpy(dtype=bool)
    predicted = df["fraud_probability"].to_numpy() >= threshold
    tp = int(np.count_nonzero(predicted & actual))
    fp = int(np.count_nonzero(predicted & ~actual))
    fn = int(np.count_nonzero(~predicted & actual))
    tn = int(np.count_nonzero(~predicted & ~actual))
    precision = tp / (tp + fp) if tp + fp else None
    recall = tp / (tp + fn) if tp + fn else None
    f1 = 2 * tp / (2 * tp + fp + fn) if 2 * tp + fp + fn else None
    return {
        "threshold": threshold,
        "true_positives": tp,
        "false_positives": fp,
        "false_negatives": fn,
        "true_negatives": tn,
        "alerts": tp + fp,
        "precision": precision,
        "recall": recall,
        "f1": f1,
        "false_positive_rate": fp / (fp + tn) if fp + tn else None,
        "false_negative_rate": fn / (fn + tp) if fn + tp else None,
        "assumed_cost": fp * false_positive_cost + fn * false_negative_cost,
    }


@app.get("/api/policy")
def get_policy(
    split: str = "val",
    false_positive_cost: float = Query(1.0, ge=0, le=10000),
    false_negative_cost: float = Query(10.0, ge=0, le=10000),
):
    """Compare decision thresholds against labelled validation or test rows."""
    df = load_scored(split)
    thresholds = [round(step / 100, 2) for step in range(5, 100, 5)]
    return {
        "split": split,
        "total": int(len(df)),
        "actual_fraud": int((df["isFraud"] == 1).sum()),
        "false_positive_cost": false_positive_cost,
        "false_negative_cost": false_negative_cost,
        "score_calibrated": SCORE_CALIBRATED,
        "score_note": SCORE_NOTE,
        "cost_note": "Assumed relative cost units, not estimated monetary losses.",
        "curve": [
            policy_metrics(df, threshold, false_positive_cost, false_negative_cost)
            for threshold in thresholds
        ],
    }


def filtered_scored(split, decision="all", txn_type="all", search="", sort="probability"):
    df = load_scored(split)
    if decision == "fraud":
        df = df[df["predicted_fraud"]]
    elif decision == "legitimate":
        df = df[~df["predicted_fraud"]]
    if txn_type != "all":
        df = df[df["type"] == txn_type]
    search = search.strip()
    if search:
        df = df[df["nameOrig"].astype(str).str.contains(search, case=False, regex=False)
                | df["nameDest"].astype(str).str.contains(search, case=False, regex=False)]
    sort_col = {"probability": "fraud_probability", "amount": "amount", "step": "step"}[sort]
    return df.sort_values(sort_col, ascending=False, kind="mergesort")


@app.get("/api/transactions")
def get_transactions(
    split: str = "test",
    decision: str = Query("all", pattern="^(all|fraud|legitimate)$"),
    type: str = Query("all", pattern="^(all|CASH_IN|CASH_OUT|DEBIT|PAYMENT|TRANSFER)$"),
    search: str = Query("", max_length=128),
    sort: str = Query("probability", pattern="^(probability|amount|step)$"),
    page: int = Query(1, ge=1),
    page_size: int = Query(15, ge=1, le=100),
):
    df = filtered_scored(split, decision, type, search, sort)

    total = len(df)
    pages = max(1, -(-total // page_size))
    start = (page - 1) * page_size
    rows = []
    for row_index, row in df.iloc[start:start + page_size].iterrows():
        item = row_to_dict(row)
        item["row_index"] = int(row_index)
        rows.append(item)
    return {"total": total, "page": page, "pages": pages, "page_size": page_size, "score_calibrated": SCORE_CALIBRATED, "score_note": SCORE_NOTE, "rows": rows}


@app.get("/api/transactions/export.csv")
def export_transactions_csv(
    split: str = "test",
    decision: str = Query("all", pattern="^(all|fraud|legitimate)$"),
    type: str = Query("all", pattern="^(all|CASH_IN|CASH_OUT|DEBIT|PAYMENT|TRANSFER)$"),
    search: str = Query("", max_length=128),
    sort: str = Query("probability", pattern="^(probability|amount|step)$"),
):
    df = filtered_scored(split, decision, type, search, sort)
    columns = ["row_index", "step", "nameOrig", "nameDest", "type", "amount", "fraud_probability", "predicted_fraud", "isFraud", "oldbalanceOrg", "newbalanceOrig", "oldbalanceDest", "newbalanceDest"]
    source_columns = columns[1:]
    def stream_csv():
        buffer = io.StringIO()
        writer = csv.writer(buffer)
        writer.writerow(["split", *columns])
        yield buffer.getvalue()
        chunk = []
        for row_index, row in zip(df.index, df[source_columns].itertuples(index=False, name=None)):
            buffer.seek(0); buffer.truncate(0)
            writer.writerow([split, int(row_index), *row])
            chunk.append(buffer.getvalue())
            if len(chunk) >= 1000:
                yield "".join(chunk)
                chunk.clear()
        if chunk:
            yield "".join(chunk)
    filename = f"fraudshield-{split}-transactions.csv"
    return StreamingResponse(stream_csv(), media_type="text/csv", headers={"Content-Disposition": f'attachment; filename="{filename}"'})


def alert_to_dict(row):
    item = dict(row)
    item["transaction"] = json.loads(item.pop("transaction_json"))
    return item


@app.get("/api/alerts")
def get_alerts(
    status: str = Query("all", pattern="^(all|open|investigating|resolved)$"),
    split: str = Query("all", pattern="^(all|test|val)$"),
    search: str = Query("", max_length=128),
    limit: int = Query(100, ge=1, le=500),
):
    clauses, values = [], []
    if status != "all": clauses.append("status=?"); values.append(status)
    if split != "all": clauses.append("split=?"); values.append(split)
    if search.strip():
        clauses.append("(transaction_json LIKE ? OR notes LIKE ? OR assignee LIKE ? OR CAST(id AS TEXT) LIKE ?)")
        values.extend([f"%{search.strip()}%"] * 4)
    where = " WHERE " + " AND ".join(clauses) if clauses else ""
    query = "SELECT * FROM alerts" + where + " ORDER BY CASE status WHEN 'open' THEN 0 WHEN 'investigating' THEN 1 ELSE 2 END, updated_at DESC LIMIT ?"
    with db_connect() as connection:
        total = connection.execute("SELECT COUNT(*) FROM alerts" + where, values).fetchone()[0]
        rows = connection.execute(query, [*values, limit]).fetchall()
    alerts = [alert_to_dict(row) for row in rows]
    return {"total": total, "alerts": alerts, "limit": limit}


@app.post("/api/alerts", status_code=201)
def create_alert(payload: AlertCreate):
    df = load_scored(payload.split)
    if payload.row_index >= len(df):
        raise HTTPException(status_code=404, detail="Transaction row was not found in this split.")
    row = df.iloc[payload.row_index]
    if not bool(row["predicted_fraud"]):
        raise HTTPException(status_code=400, detail="Only model-flagged transactions can be added to the review queue.")
    transaction = row_to_dict(row)
    now = utc_now()
    with db_connect() as connection:
        cursor = connection.execute(
            "INSERT OR IGNORE INTO alerts(split,row_index,transaction_json,notes,created_at,updated_at) VALUES(?,?,?,?,?,?)",
            (payload.split, payload.row_index, json.dumps(transaction, separators=(",", ":")), payload.notes, now, now),
        )
        if cursor.rowcount == 0:
            existing = connection.execute("SELECT * FROM alerts WHERE split=? AND row_index=?", (payload.split, payload.row_index)).fetchone()
            return {**alert_to_dict(existing), "already_exists": True}
        alert_id = cursor.lastrowid
        record_audit_in(connection, "alert.created", "alert", alert_id, {"split": payload.split, "row_index": payload.row_index})
        created = connection.execute("SELECT * FROM alerts WHERE id=?", (alert_id,)).fetchone()
    return alert_to_dict(created)


@app.patch("/api/alerts/{alert_id}")
def update_alert(alert_id: int, payload: AlertUpdate):
    changes = payload.model_dump(exclude_unset=True)
    if changes.get("status", "not-set") is None:
        changes.pop("status")
    if not changes:
        raise HTTPException(status_code=400, detail="Provide a status, assignee or note change.")
    if "assignee" in changes and changes["assignee"] is None: changes["assignee"] = ""
    if "notes" in changes and changes["notes"] is None: changes["notes"] = ""
    with db_connect() as connection:
        current = connection.execute("SELECT * FROM alerts WHERE id=?", (alert_id,)).fetchone()
        if not current:
            raise HTTPException(status_code=404, detail="Alert not found.")
        assignments = [f"{key}=?" for key in changes]
        values = list(changes.values()) + [utc_now(), alert_id]
        connection.execute(f"UPDATE alerts SET {', '.join(assignments)}, updated_at=? WHERE id=?", values)
        record_audit_in(connection, "alert.updated", "alert", alert_id, {"fields": sorted(changes), "status": changes.get("status", current["status"])})
        updated = connection.execute("SELECT * FROM alerts WHERE id=?", (alert_id,)).fetchone()
    return alert_to_dict(updated)


@app.get("/api/audit")
def get_audit_events(limit: int = Query(100, ge=1, le=500), event_type: str = Query("", max_length=64)):
    with db_connect() as connection:
        if event_type.strip():
            rows = connection.execute("SELECT * FROM audit_events WHERE event_type LIKE ? ORDER BY id DESC LIMIT ?", (f"%{event_type.strip()}%", limit)).fetchall()
        else:
            rows = connection.execute("SELECT * FROM audit_events ORDER BY id DESC LIMIT ?", (limit,)).fetchall()
    return {"events": [{**dict(row), "details": json.loads(row["details_json"])} for row in rows]}


@app.get("/api/network/accounts")
def search_network_accounts(q: str = Query(min_length=2, max_length=64), split: str = "test", limit: int = Query(12, ge=1, le=30)):
    df = load_scored(split)
    query = q.strip().lower()
    if len(query) < 2:
        raise HTTPException(status_code=422, detail="Enter at least two non-space characters to search accounts.")
    accounts = pd.concat([df["nameOrig"], df["nameDest"]], ignore_index=True).astype(str)
    matches = accounts[accounts.str.lower().str.contains(query, regex=False)].value_counts().head(limit)
    return {"accounts": [{"account": str(account), "transaction_count": int(count)} for account, count in matches.items()]}


@app.get("/api/network")
def get_network(account: str = Query(min_length=1, max_length=64), split: str = "test", limit: int = Query(14, ge=1, le=30)):
    df = load_scored(split)
    account = account.strip()
    if not account:
        raise HTTPException(status_code=422, detail="Enter an account ID.")
    involved = df[(df["nameOrig"].astype(str) == account) | (df["nameDest"].astype(str) == account)]
    if involved.empty:
        raise HTTPException(status_code=404, detail="Account was not found in this dataset split.")
    origins = involved["nameOrig"].astype(str)
    destinations = involved["nameDest"].astype(str)
    outgoing = origins.eq(account).to_numpy()
    graph_rows = pd.DataFrame({
        "account": np.where(outgoing, destinations.to_numpy(), origins.to_numpy()),
        "amount": involved["amount"].to_numpy(),
        "flagged": involved["predicted_fraud"].to_numpy(dtype=np.int64),
        "label": involved["isFraud"].to_numpy(dtype=np.int64),
        "probability": involved["fraud_probability"].to_numpy(),
        "sent": outgoing.astype(np.int64),
        "received": (~outgoing).astype(np.int64),
    })
    grouped = graph_rows.groupby("account", sort=False).agg(
        transaction_count=("amount", "size"),
        amount_total=("amount", "sum"),
        flagged_count=("flagged", "sum"),
        dataset_fraud_labels=("label", "sum"),
        max_fraud_probability=("probability", "max"),
        sent_count=("sent", "sum"),
        received_count=("received", "sum"),
    ).sort_values(["transaction_count", "flagged_count", "amount_total"], ascending=False).head(limit)
    ranked = []
    for other, row in grouped.iterrows():
        ranked.append({
            "account": str(other),
            "transaction_count": int(row["transaction_count"]),
            "amount_total": round(float(row["amount_total"]), 2),
            "flagged_count": int(row["flagged_count"]),
            "dataset_fraud_labels": int(row["dataset_fraud_labels"]),
            "max_fraud_probability": round(float(row["max_fraud_probability"]), 4),
            "direction": "both" if row["sent_count"] and row["received_count"] else "sent" if row["sent_count"] else "received",
        })
    return {
        "split": split,
        "account": account,
        "transactions_in_split": int(len(involved)),
        "flagged_transactions": int(involved["predicted_fraud"].sum()),
        "dataset_fraud_labels": int((involved["isFraud"] == 1).sum()),
        "neighbors": ranked,
        "note": "PaySim is synthetic. Shared accounts and model scores are associations in this dataset, not proof of coordinated fraud.",
    }


@app.get("/api/reports/summary")
def get_report_summary(split: str = "test"):
    stats = get_stats(split)
    policy = get_policy(split=split, false_positive_cost=1.0, false_negative_cost=10.0)
    current = next(point for point in policy["curve"] if point["threshold"] == FRAUD_THRESHOLD)
    return {
        "generated_at": utc_now(),
        "evaluation_type": "offline labelled dataset evaluation",
        "split": split,
        "dataset": "PaySim synthetic transactions",
        "total": stats["total"],
        "step_min": stats["step_min"],
        "step_max": stats["step_max"],
        "threshold": FRAUD_THRESHOLD,
        "score_calibrated": SCORE_CALIBRATED,
        "score_note": SCORE_NOTE,
        "actual_fraud_labels": stats["actual_fraud"],
        "true_positives": current["true_positives"],
        "false_positives": current["false_positives"],
        "false_negatives": current["false_negatives"],
        "true_negatives": current["true_negatives"],
        "precision": current["precision"],
        "recall": current["recall"],
        "f1": current["f1"],
        "alerts": current["alerts"],
        "cost_note": policy["cost_note"],
    }


@app.get("/api/reports/evaluation.csv")
def export_evaluation_report(split: str = "test"):
    report = get_report_summary(split)
    def stream_report():
        buffer = io.StringIO()
        writer = csv.writer(buffer)
        writer.writerow(["metric", "value"])
        for key, value in report.items():
            buffer.seek(0); buffer.truncate(0)
            writer.writerow([key, json.dumps(value) if isinstance(value, (dict, list)) else value])
            yield buffer.getvalue()
    return StreamingResponse(stream_report(), media_type="text/csv", headers={"Content-Disposition": f'attachment; filename="fraudshield-{split}-evaluation.csv"'})


@app.get("/api/system")
def get_system_status():
    available = {name: {"available": (DATA_DIR / f"{name}.parquet").exists(), "cached": name in _scored_cache} for name in ("val", "test")}
    try:
        with db_connect() as connection:
            alert_count = connection.execute("SELECT COUNT(*) FROM alerts").fetchone()[0]
            audit_count = connection.execute("SELECT COUNT(*) FROM audit_events").fetchone()[0]
        database_ok = True
    except sqlite3.Error:
        alert_count, audit_count, database_ok = 0, 0, False
    return {
        "status": "ok" if model is not None and database_ok else "degraded",
        "model_loaded": model is not None,
        "feature_count": len(features),
        "threshold": FRAUD_THRESHOLD,
        "score_calibrated": SCORE_CALIBRATED,
        "ai_summary_enabled": llm is not None,
        "uptime_seconds": int(time.time() - APP_STARTED_AT),
        "database_available": database_ok,
        "persisted_alerts": int(alert_count),
        "audit_events": int(audit_count),
        "datasets": available,
    }


@app.get("/api/sample")
def get_sample(kind: str = Query("fraud", pattern="^(fraud|legitimate)$"), split: str = "test"):
    """Return one real transaction from the dataset (used to fill the form)."""
    df = load_scored(split)
    pool = df[df["predicted_fraud"]] if kind == "fraud" else df[~df["predicted_fraud"]]
    if pool.empty:
        raise HTTPException(status_code=404, detail="No matching transactions in this dataset.")
    return row_to_dict(pool.sample(1).iloc[0])
