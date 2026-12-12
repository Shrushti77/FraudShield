# FraudShield

<p align="center">
  <img src="docs/screenshots/dashboard.png" alt="FraudShield transaction analytics dashboard" width="100%">
</p>

<p align="center"><strong>Every transaction has a pattern. Learn to spot the ones that don't fit.</strong></p>

<p align="center">
  <img src="https://img.shields.io/badge/Python-ML%20pipeline-3776AB?style=for-the-badge&logo=python&logoColor=white" alt="Python">
  <img src="https://img.shields.io/badge/XGBoost-Classifier-EC6B23?style=for-the-badge" alt="XGBoost">
  <img src="https://img.shields.io/badge/FastAPI-REST%20API-009688?style=for-the-badge&logo=fastapi&logoColor=white" alt="FastAPI">
</p>

FraudShield is a transaction-risk analysis application built around an XGBoost classifier. It combines transaction feature engineering, a prediction API, and a dashboard for exploring model-scored test and validation data.

**Important context:** the included PaySim dataset is synthetic. Dashboard analytics are based on the repository's included test and validation splits; the application does not connect to a live banking feed.

## Product tour

<p align="center">
  <img src="docs/screenshots/fraud-detection.png" alt="FraudShield fraud detection workflow" width="100%">
  <br><sub>Transaction-level fraud risk prediction.</sub>
</p>

<p align="center">
  <img src="docs/screenshots/transaction-analysis.png" alt="FraudShield transaction analysis" width="100%">
  <br><sub>Explore model-scored transaction records.</sub>
</p>

## What it does

- Scores a submitted transaction and returns a fraud probability and risk decision.
- Builds model inputs from amount, log amount, recency, recent transaction count, destination novelty, time of day, account balances, and transaction-type indicators.
- Serves dashboard statistics and searchable/filterable transaction records from the included test and validation data.
- Provides sample fraud and legitimate transactions for trying the interface.
- Can optionally request a natural-language explanation through Groq; core prediction does not require that optional key.

## How the pieces connect

```mermaid
flowchart TD
    A[PaySim source data] --> B[Preprocessing and feature engineering]
    B --> C[Chronological train / validation / test splits]
    C --> D[XGBoost training]
    D --> E[Saved model artifact]
    U[Transaction submitted in UI or API] --> F[FastAPI]
    E --> F
    F --> G[Feature preparation]
    G --> H[Fraud probability and risk decision]
    H --> I[Prediction response]
    H -. optional .-> J[Groq explanation]
    K[Included test / validation splits] --> L[Dashboard analytics API]
    L --> M[Charts, filters and transaction table]
```

## Model inputs

The training script uses these 15 engineered features:

| Feature group | Inputs |
|---|---|
| Transaction amount | `amount`, `log_amount` |
| Activity and timing | `recency_hours`, `txn_count_24h`, `hours_day` |
| Destination context | `is_dest_new` |
| Account balances | `oldbalanceOrg`, `newbalanceOrig`, `oldbalanceDest`, `newbalanceDest` |
| Transaction type | `type_CASH_IN`, `type_CASH_OUT`, `type_DEBIT`, `type_PAYMENT`, `type_TRANSFER` |

The training script configures an XGBoost classifier with 100 estimators, maximum depth 6, learning rate 0.1, and a class-imbalance weight calculated from the training labels. It reports ROC AUC, precision, and recall for train, validation, and test splits. The displayed decision threshold in that script is 0.8.

## Technology

| Area | Tools |
|---|---|
| Model | XGBoost, scikit-learn |
| Data | pandas, NumPy, PyArrow, Parquet |
| API | FastAPI, Pydantic, Uvicorn |
| Interface | HTML, CSS, JavaScript |
| Optional explanation | LangChain Groq |

## Run locally

**Prerequisite:** Python 3.10+.

```bash
git clone https://github.com/Shrushti77/FraudShield.git
cd FraudShield

python -m venv .venv
# macOS / Linux
source .venv/bin/activate
# Windows PowerShell
# .venv\Scripts\Activate.ps1

pip install -r requirements.txt
```

To enable optional AI explanations, copy `.env.example` to `.env` and add your `GROQ_API_KEY`. Do not commit secrets.

Start the API and dashboard:

```bash
python -m uvicorn models.main:app --reload
```

Open [http://127.0.0.1:8000](http://127.0.0.1:8000). Interactive API documentation is available at [http://127.0.0.1:8000/docs](http://127.0.0.1:8000/docs).

## API reference

| Method | Endpoint | Purpose |
|---|---|---|
| `POST` | `/predict` | Score one transaction |
| `GET` | `/health` | Check API and model status |
| `GET` | `/api/stats?split=test` | Dashboard metrics for `test` or `val` |
| `GET` | `/api/transactions` | Searchable, filterable scored transactions |
| `GET` | `/api/sample?kind=fraud` | Fetch a sample transaction (`fraud` or `legitimate`) |

## Retrain the model

The repository includes the model artifact and the prepared train/validation/test Parquet splits needed to run the application.

To reproduce training from the source dataset:

1. Download the [PaySim dataset](https://www.kaggle.com/datasets/ealaxi/paysim1).
2. Place it in the repository root as `fraud_detection.csv`.
3. Run the scripts in `preprocessing/` in their documented order to prepare the feature data and splits.
4. Run:

```bash
python train_lr.py
```

The training script reads `splitted_DS/train.parquet`, `val.parquet`, and `test.parquet`, then saves the fitted classifier to `models/xboost_model.pkl`.

## Repository map

```text
models/
  main.py                 FastAPI application and endpoints
  xboost_model.pkl        Trained XGBoost model
  static/                 Dashboard frontend
preprocessing/            Data preparation and feature engineering
splitted_DS/              Prepared train, validation and test splits
train_lr.py               Model training and evaluation
requirements.txt          Python dependencies
docs/screenshots/         Product screenshots
```

## Limitations and responsible interpretation

- PaySim is synthetic transaction data; performance on it does not establish performance on real financial traffic.
- This is a demonstration and learning project, not a production fraud prevention system.
- The dashboard visualises the included test and validation records; it is not a real-time streaming monitor.
- Model predictions are risk estimates, not proof that a transaction is fraudulent. Thresholds and model quality need domain-specific validation before any operational use.
- FraudShield builds on the upstream FinSecure-AI project by Jayesh Vishwakarma. Please review the upstream repository's licence and attribution requirements before redistribution.

---

<p align="center"><strong>FraudShield — from transaction features to explainable risk exploration.</strong></p>
