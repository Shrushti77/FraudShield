# FraudShield

**Financial Fraud Detection System**

FraudShield scores bank transactions for fraud. You enter a transaction (or pick a real one from the dataset) and an XGBoost classifier returns the probability that it is fraudulent. A dashboard shows how the model performs on held-out data.

> **Credits.** FraudShield is built on the open-source project **FinSecure-AI by Jayesh Vishwakarma**. The machine-learning pipeline, trained model and original API come from that project and are unchanged in behaviour. The interface, path handling, input validation and dashboard endpoints were reworked for FraudShield. The original repository did not include a licence file, so check the upstream repository before redistributing.

Dataset: [PaySim on Kaggle](https://www.kaggle.com/datasets/ealaxi/paysim1) (synthetic mobile-money transactions).

## Screenshots

![Dashboard](docs/screenshots/dashboard.png)

![Fraud Detection](docs/screenshots/fraud-detection.png)

![Transaction Analysis](docs/screenshots/transaction-analysis.png)

## Features

- **Fraud Detection page**: a transaction form that calls the real `/predict` API and shows the fraud probability, the decision (fraud or legitimate), the risk level and the details you entered.
- **Real sample transactions**: buttons that fill the form with a real flagged or legitimate transaction from the test split.
- **Dashboard**: transaction counts, fraud flagged, detection rate, a breakdown by transaction type and a confusion matrix. Every number is computed from the saved dataset splits scored by the model.
- **Transaction Analysis page**: a searchable, filterable, sortable, paginated table of every transaction with the model's probability next to the label in the dataset.
- **Input validation**: the form checks values in the browser, and the API checks them again (negative numbers, hour outside 0 to 23, exactly one transaction type).
- **Optional AI summary**: a short written explanation from the Groq API, only when you add a `GROQ_API_KEY`. The app works without it.

## Technology stack

| Part | Technology |
|------|------------|
| Machine learning | XGBoost (`XGBClassifier`), scikit-learn metrics, joblib for saving and loading |
| Data | pandas, NumPy, Parquet files (pyarrow) |
| Backend | FastAPI, Uvicorn, Pydantic, python-dotenv |
| Frontend | Plain HTML, CSS and JavaScript (no framework, no build step, no external CDN) |
| AI summary (optional) | `langchain-groq` with the `llama-3.3-70b-versatile` model |

## Project structure

```
FraudShield/
├── models/
│   ├── main.py              FastAPI backend (API + serves the dashboard)
│   ├── xboost_model.pkl     Trained XGBoost model
│   └── static/
│       ├── index.html       Page layout
│       ├── style.css        Styling
│       ├── app.js           Frontend logic (calls the API)
│       └── favicon.svg
├── preprocessing/
│   ├── prepare_data_1.py    Step 1: clean the raw CSV
│   ├── features_2.py        Step 2: build the model features
│   ├── split_by_step_3.py   Step 3: time-based train / validation / test split
│   └── see_parquet.py       Prints the first rows of the features file
├── docs/screenshots/        Screenshots used in this README
├── splitted_DS/
│   ├── val.parquet          Validation split (included)
│   └── test.parquet         Test split (included)
├── train_lr.py              Trains and saves the XGBoost model
├── requirements.txt
├── .env.example
└── README.md
```

## Installation (Windows)

You need Python 3.10 or newer (the project was tested with Python 3.13). Open Command Prompt or PowerShell:

```
cd FraudShield
python -m venv venv
venv\Scripts\activate
pip install -r requirements.txt
```

If PowerShell blocks the activate script, run `Set-ExecutionPolicy -Scope Process Bypass` first, or use Command Prompt.

### Environment variables (optional)

Only the AI text summary needs a key. Skip this step if you don't want it.

```
copy .env.example .env
```

Open `.env` and replace the placeholder with your own Groq API key. Do not commit `.env`; it is already listed in `.gitignore`.

## Run the app

The backend also serves the frontend, so one command starts everything. Run it from the `FraudShield` folder:

```
python -m uvicorn models.main:app --reload
```

Then open **http://127.0.0.1:8000** in your browser. The interactive API documentation is at http://127.0.0.1:8000/docs.

## How to use the fraud detection interface

1. Open **Fraud Detection** in the sidebar.
2. Either type the transaction details or press **Load a flagged transaction** / **Load a legitimate one** to fill the form with a real transaction from the dataset.
3. Press **Analyze transaction**.
4. The right-hand panel shows the verdict, the fraud probability on a gauge (ticks at 0.5 and 0.8), the risk level and your inputs.

If the sender has no previous transaction, tick *This is the sender's first transaction*. This sets "hours since last transaction" to 1,000,000, the value the original feature code uses when there is no history.

In **Transaction Analysis**, press **Analyze** on any row to send that transaction to the model again.

## API endpoints

| Method | Path | Purpose |
|--------|------|---------|
| POST | `/predict` | Score one transaction (original endpoint, same behaviour) |
| GET | `/health` | API status and what is available |
| GET | `/api/stats?split=test` | Dashboard numbers (`test` or `val`) |
| GET | `/api/transactions` | Paginated, filterable transaction list |
| GET | `/api/sample?kind=fraud` | One real transaction to fill the form (`fraud` or `legitimate`) |

`/predict` takes these fields: `amount`, `recency_hours`, `txn_count_24h`, `is_dest_new`, `hours_day`, `oldbalanceOrg`, `newbalanceOrig`, `oldbalanceDest`, `newbalanceDest`, and the flags `type_CASH_IN`, `type_CASH_OUT`, `type_DEBIT`, `type_PAYMENT`, `type_TRANSFER` (exactly one must be 1). `log_amount` is calculated by the backend.

## How the model works

1. **Prepare** (`prepare_data_1.py`): remove duplicates, sort by time step, clip negative balances to 0.
2. **Features** (`features_2.py`): `log_amount`, `recency_hours`, `txn_count_24h`, `is_dest_new`, `hours_day` and one-hot transaction types, giving 15 model features.
3. **Split** (`split_by_step_3.py`): by time step, 70% train, 15% validation, 15% test.
4. **Train** (`train_lr.py`): `XGBClassifier` with 100 trees, depth 6, learning rate 0.1, `scale_pos_weight` for the class imbalance (about 0.1% fraud).
5. **Predict**: probability of 0.8 or higher is **fraud**. The risk level is HIGH at 0.8 or more, MEDIUM at 0.5 or more, otherwise LOW.

### Model results (measured on the included test split, threshold 0.8)

| Metric | Value |
|--------|-------|
| Transactions | 89,466 (1,252 labelled fraud) |
| AUC | 0.9998 |
| Precision | 80.34% |
| Recall (detection rate) | 99.20% |
| Caught / false alarms / missed | 1,242 / 304 / 10 |

These match the figures in the original README. Note that the original README called the AUC "99.98% accuracy"; it is an AUC, not accuracy.

## Dataset requirements

The app needs only the files already in the repository: `models/xboost_model.pkl`, `splitted_DS/test.parquet` and `splitted_DS/val.parquet`.

To **retrain** the model or rebuild the data, you need files that are **not included**:

| File | Where to put it | How to get it |
|------|-----------------|---------------|
| `fraud_detection.csv` | project root (`FraudShield/`) | Download the PaySim dataset from Kaggle and rename the CSV to this name |
| `prepared_txn` | project root | Created by `preprocessing/prepare_data_1.py` |
| `features.parquet` | project root | Created by `preprocessing/features_2.py` |
| `splitted_DS/train.parquet` | `splitted_DS/` | Created by `preprocessing/split_by_step_3.py` |

Run the steps in order from the `FraudShield` folder:

```
python preprocessing\prepare_data_1.py
python preprocessing\features_2.py
python preprocessing\split_by_step_3.py
python train_lr.py
```

`train_lr.py` saves the new model to `models/xboost_model.pkl` and overwrites the existing one, so keep a copy first if you want to preserve it.

## Known limitations

- PaySim is synthetic data. The results do not show how the model would perform on real bank traffic.
- In the included splits only TRANSFER and CASH_OUT transactions are labelled fraud, and the model flags only those two types.
- `txn_count_24h` is a running count of an account's transactions made less than 24 hours after its previous one. It is not a rolling 24-hour window, despite the name. This is the original behaviour and was left unchanged.
- The saved model was created with an older XGBoost version. Newer versions print a warning when loading it. Predictions were checked against the original README figures and match.
- The dashboard scores saved dataset splits; it is not a live transaction feed.
- Without a `GROQ_API_KEY` there is no written explanation. If the key is invalid or Groq is unreachable, the summary shows an error message but the prediction still works.
- The training script is named `train_lr.py` for historical reasons but trains XGBoost, not logistic regression.
- The app has no login or authentication; it is meant for local use.
