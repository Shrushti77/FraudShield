"""
FraudShield - Financial Fraud Detection System
FastAPI backend: serves the dashboard, scores transactions with the XGBoost model.

Original project: FinSecure-AI by Jayesh Vishwakarma.
Run from the project root:  python -m uvicorn models.main:app --reload
"""
from fastapi import FastAPI, HTTPException, Query
from pydantic import BaseModel, Field, model_validator
from fastapi.middleware.cors import CORSMiddleware
from fastapi.staticfiles import StaticFiles
import joblib
from fastapi.responses import FileResponse
import pandas as pd
import numpy as np
import os
from pathlib import Path
from typing import Optional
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

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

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

FRAUD_THRESHOLD = 0.8   # original threshold: probability >= 0.8 means FRAUD


def get_risk_level(fraud_prob):
    if fraud_prob >= 0.8:
        return "HIGH"
    elif fraud_prob >= 0.5:
        return "MEDIUM"
    else:
        return "LOW"


class Transaction(BaseModel):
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


class PredictionResponse(BaseModel):
    fraud_probability: float
    is_fraud: bool
    decision: str
    risk_level: str
    summary: Optional[str] = None   # None when the AI summary is not configured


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
    if llm is not None:
        prompt = f"""You are a fraud detection analyst. Analyze this transaction and provide a clear, professional summary.

ANALYSIS RESULTS:
- Fraud Probability: {fraud_prob*100:.2f}%
- Decision: {"FRAUD DETECTED" if is_fraud else "LEGITIMATE TRANSACTION"}
- Risk Level: {risk_level}

TRANSACTION DETAILS:
- Amount: ${txn_dict['amount']:,.2f}
- Type: {txn_type}
- Account Balance Before: ${txn_dict['oldbalanceOrg']:,.2f}
- Account Balance After: ${txn_dict['newbalanceOrig']:,.2f}
- Destination Balance Before: ${txn_dict['oldbalanceDest']:,.2f}
- Destination Balance After: ${txn_dict['newbalanceDest']:,.2f}
- New Destination: {"Yes" if txn_dict['is_dest_new'] == 1 else "No"}
- Hours Since Last Transaction: {txn_dict['recency_hours']}
- Transactions in Last 24h: {txn_dict['txn_count_24h']}

Provide a 2-3 sentence professional summary explaining why this transaction is {"flagged as fraud" if is_fraud else "considered legitimate"}. Focus on the key risk indicators."""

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

    return {
        "fraud_probability": round(fraud_prob, 4),
        "is_fraud": is_fraud,
        "decision": "FRAUD" if is_fraud else "LEGITIMATE",
        "risk_level": risk_level,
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
        "fraud_probability": round(p, 4),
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


@app.get("/api/transactions")
def get_transactions(
    split: str = "test",
    decision: str = Query("all", pattern="^(all|fraud|legitimate)$"),
    type: str = Query("all", pattern="^(all|CASH_IN|CASH_OUT|DEBIT|PAYMENT|TRANSFER)$"),
    search: str = "",
    sort: str = Query("probability", pattern="^(probability|amount|step)$"),
    page: int = Query(1, ge=1),
    page_size: int = Query(15, ge=1, le=100),
):
    df = load_scored(split)

    if decision == "fraud":
        df = df[df["predicted_fraud"]]
    elif decision == "legitimate":
        df = df[~df["predicted_fraud"]]
    if type != "all":
        df = df[df["type"] == type]
    search = search.strip()
    if search:
        df = df[df["nameOrig"].astype(str).str.contains(search, case=False, regex=False)
                | df["nameDest"].astype(str).str.contains(search, case=False, regex=False)]

    sort_col = {"probability": "fraud_probability", "amount": "amount", "step": "step"}[sort]
    df = df.sort_values(sort_col, ascending=False)

    total = len(df)
    pages = max(1, -(-total // page_size))
    start = (page - 1) * page_size
    rows = [row_to_dict(r) for _, r in df.iloc[start:start + page_size].iterrows()]
    return {"total": total, "page": page, "pages": pages, "page_size": page_size, "rows": rows}


@app.get("/api/sample")
def get_sample(kind: str = Query("fraud", pattern="^(fraud|legitimate)$"), split: str = "test"):
    """Return one real transaction from the dataset (used to fill the form)."""
    df = load_scored(split)
    pool = df[df["predicted_fraud"]] if kind == "fraud" else df[~df["predicted_fraud"]]
    if pool.empty:
        raise HTTPException(status_code=404, detail="No matching transactions in this dataset.")
    return row_to_dict(pool.sample(1).iloc[0])
