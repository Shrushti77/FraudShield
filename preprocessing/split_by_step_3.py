import pandas as pd
from pathlib import Path

# Project root = the folder that contains 'preprocessing', 'models' and 'splitted_DS'
BASE_DIR = Path(__file__).resolve().parent.parent

inp = BASE_DIR / "features.parquet"             # created by features_2.py
split_dir = BASE_DIR / "splitted_DS"
split_dir.mkdir(exist_ok=True)
out_train = split_dir / "train.parquet"
out_val = split_dir / "val.parquet"
out_test = split_dir / "test.parquet"

df = pd.read_parquet(inp)

min_step, max_step = int(df.step.min()), int(df.step.max())
train_cut = min_step + int(0.70*(max_step-min_step))
val_cut   = min_step + int(0.85*(max_step-min_step))

train = df[df.step<=train_cut]
val = df[(df.step>train_cut) & (df.step<=val_cut)]
test  = df[df.step > val_cut]

train.to_parquet(out_train, index=False)
val.to_parquet(out_val, index=False)
test.to_parquet(out_test, index=False)

print("Ranges:",
      f"train [{train.step.min()}..{train.step.max()}]  n={len(train)}",
      f"val   [{val.step.min()}..{val.step.max()}]  n={len(val)}",
      f"test  [{test.step.min()}..{test.step.max()}] n={len(test)}",
      sep="\n")
