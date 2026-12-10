import pandas as pd
from pathlib import Path

# Project root = the folder that contains 'preprocessing', 'models' and 'splitted_DS'
BASE_DIR = Path(__file__).resolve().parent.parent

# Raw PaySim dataset from Kaggle (not included in the repo). Save it in the project root as fraud_detection.csv
csv_path = BASE_DIR / "fraud_detection.csv"
output_path = BASE_DIR / "prepared_txn"
use_cols = ['step', 'type', 'amount', 'nameOrig', 'oldbalanceOrg', 'newbalanceOrig', 'nameDest', 'oldbalanceDest', 'newbalanceDest','isFraud']

df = pd.read_csv(csv_path, usecols=use_cols)
df = df.drop_duplicates().sort_values("step").reset_index(drop=True)

for c in ['oldbalanceOrg', 'newbalanceOrig', 'oldbalanceDest', 'newbalanceDest']:
    if c in df.columns:
        df[c]=df[c].clip(lower=0)

print(df.head())
print(df.isFraud.mean())
df.to_parquet(output_path, index=False)
