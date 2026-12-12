# FraudShield

**XGBoost-based transaction fraud detection with a FastAPI dashboard.**

## Features

- Predict fraud probability and risk level from transaction details.
- Engineer transaction features including amount, recency, account activity, destination novelty, and transaction type.
- Explore model-scored test and validation data in an interactive dashboard.
- Optionally generate transaction explanations with Groq; predictions work without an API key.

<img src="docs/screenshots/dashboard.png" alt="FraudShield dashboard" width="700">

## Tech Stack

**ML/data:** XGBoost, scikit-learn, pandas, NumPy, PyArrow · **API:** FastAPI, Pydantic, Uvicorn · **UI:** HTML, CSS, JavaScript · **Optional AI:** LangChain Groq

## How It Works

```mermaid
flowchart LR
    P["PaySim data"] --> F["Feature engineering"] --> S["Chronological split"] --> X["Train XGBoost"]
    X -. "saved model" .-> API["FastAPI"]
    T["Transaction input"] --> API
    API --> R["/predict<br/>probability + decision"]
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

| Method | Endpoint | Description |
|---|---|---|
| `POST` | `/predict` | Score a transaction. |
| `GET` | `/health` | API and model status. |
| `GET` | `/api/stats?split=test` | Dashboard metrics (`test` or `val`). |
| `GET` | `/api/transactions` | Searchable, filterable transaction results. |
| `GET` | `/api/sample?kind=fraud` | Sample transaction (`fraud` or `legitimate`). |

<img src="docs/screenshots/fraud-detection.png" alt="Transaction scoring interface" width="700">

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
