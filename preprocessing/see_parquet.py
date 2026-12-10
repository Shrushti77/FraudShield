import pandas as pd
from pathlib import Path

BASE_DIR = Path(__file__).resolve().parent.parent

pq = pd.read_parquet(BASE_DIR / "features.parquet")
print(pq.head())
