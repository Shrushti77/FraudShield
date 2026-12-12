# FraudShield

**XGBoost-based transaction fraud detection with a FastAPI dashboard.**

## Features

- Score transaction details with XGBoost and show a decision, risk band, and TreeSHAP feature contributions. Model scores are not empirically calibrated and should not be interpreted as real-world fraud probabilities. For API compatibility, some responses and CSVs retain the legacy `fraud_probability` field name; it contains an uncalibrated model score.
- Engineer transaction features including amount, recency, account activity, destination novelty, and transaction type.
- Explore model-scored test and validation data with searchable transactions and filtered CSV export.
- Compare fraud thresholds with precision, recall, F1, a confusion matrix, and assumed review costs.
- Save flagged dataset rows as persistent investigation cases with status, owner, and notes.
- Inspect observed sender–destination links in a network view; PaySim associations are not proof of coordinated fraud.
- Export held-out evaluation reports and transaction CSVs; review a persistent audit trail and local system status.
- Optionally generate transaction explanations with Groq; predictions work without an API key.

> **Screenshots:** The images currently under `docs/screenshots/` are legacy captures and do not show the current navigation or modules. They are omitted here to avoid presenting an outdated UI; run the app below to view the current interface.

## Tech Stack

**ML/data:** XGBoost, scikit-learn, pandas, NumPy, PyArrow · **API:** FastAPI, Pydantic, Uvicorn · **Storage:** SQLite (Python standard library) · **UI:** HTML, CSS, JavaScript · **Optional AI:** LangChain Groq

## How It Works

```mermaid
flowchart LR
    P["PaySim data"] --> F["Feature engineering"] --> S["Chronological split"] --> X["Train XGBoost"]
    X -. "saved model" .-> API["FastAPI"]
    T["Transaction input"] --> API
    API --> R["/predict<br/>model score + decision"]
    R -. optional .-> G["Groq explanation"]
    V["Test / validation data"] --> API
    API --> D["Dashboard analytics"]
```

## Installation

Requires **Python 3.10+**. From the repository root:

```bash
python -m venv .venv
source .venv/bin/activate          # macOS / Linux
# Windows PowerShell: .venv\Scripts\Activate.ps1
pip install -r requirements.txt
```

To enable AI explanations, copy `.env.example` to `.env` and set `GROQ_API_KEY`. Keep `.env` private.

## Run

```bash
python -m uvicorn models.main:app --reload
```

Open `http://127.0.0.1:8000`; interactive API docs: `http://127.0.0.1:8000/docs`.

> **Deployment scope:** this standalone demo has no user authentication or authorization. Run it only in a trusted local environment; do not expose the API or dashboard to an untrusted network without adding appropriate access controls and deployment hardening. The UI and API are intended to be same-origin.

| Method | Endpoint | Description |
|---|---|---|
| `POST` | `/predict` | Score a transaction and return feature contributions. |
| `GET` | `/health` | API, model, and score calibration status. |
| `GET` | `/api/stats?split=test` | Dashboard metrics (`test` or `val`). |
| `GET` | `/api/policy?split=val` | Compare thresholds against labelled split data. |
| `GET` | `/api/transactions` | Searchable, filterable transaction results with stable split row indexes. |
| `GET` | `/api/transactions/export.csv` | Export the current filter set as CSV. |
| `GET` | `/api/alerts` | List persistent review cases. |
| `POST` | `/api/alerts` | Add a model-flagged dataset row to the review queue. |
| `PATCH` | `/api/alerts/{alert_id}` | Update case status, owner, or notes. |
| `GET` | `/api/network?account=...` | Observed account counterparties for a selected dataset split. |
| `GET` | `/api/network/accounts?q=...` | Search account IDs for the network investigator. |
| `GET` | `/api/reports/summary` | Offline split-level evaluation report. |
| `GET` | `/api/reports/evaluation.csv` | Download evaluation metrics as CSV. |
| `GET` | `/api/audit` | Recent persisted scoring and investigation events. |
| `GET` | `/api/system` | Local model, dataset, persistence and uptime status. |
| `GET` | `/api/sample?kind=fraud` | Sample transaction (`fraud` or `legitimate`). |

## Validation and Limitations

A final manual quality audit exercised prediction validation and model-score parity, TreeSHAP margin additivity, alert idempotence/audit updates, SQLite persistence across a fresh process, and representative transaction JSON/CSV filter parity. The dashboard’s ten views and theme toggle were smoke-tested in JSDOM; this is not a real-browser visual or responsive-layout test, and the checks are not an automated CI suite.

The included validation split contains 191,147 rows (PaySim steps 521–631) and the test split contains 89,466 rows (steps 632–743). The train split file is not included in this checkout, so training-data isolation and the saved model’s training provenance could not be independently verified here. The training script fits on its train split and evaluates validation/test separately. No empirical probability calibration has been performed; reports are offline labelled-dataset evaluations, and policy costs are assumed relative units rather than financial loss estimates.

## Project Structure

```text
models/main.py             FastAPI app and API endpoints
models/xboost_model.pkl    Trained XGBoost model
models/static/             Dashboard frontend assets
preprocessing/             Data preparation and feature engineering
splitted_DS/                Included test and validation data
train_lr.py                 XGBoost training script
requirements.txt            Python dependencies
```

The included model and test/validation data are enough to run the app. Retraining requires the [PaySim dataset](https://www.kaggle.com/datasets/ealaxi/paysim1); place it at the repository root as `fraud_detection.csv`, run the scripts in `preprocessing/` in order, then run `python train_lr.py`.

> PaySim is synthetic data. FraudShield builds on FinSecure-AI by Jayesh Vishwakarma; review the upstream repository’s licensing before redistribution.
