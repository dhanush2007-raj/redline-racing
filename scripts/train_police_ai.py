import json
import math
import subprocess
import sys
from pathlib import Path
import numpy as np

ROOT = Path(__file__).resolve().parent.parent
COLLECTOR = ROOT / "scripts" / "collect_police_data.mjs"
MODEL_JSON = ROOT / "assets" / "police-ai-model.json"
WEIGHTS_JS = ROOT / "police-ai-weights.js"
DATA_BIN = ROOT / "scripts" / ".police_train.bin"

IN_DIM = 13
HID = 32
OUT_DIM = 3
ROW_DIM = IN_DIM + OUT_DIM


def run_collector(mode: str, model_path: Path | None = None) -> np.ndarray:
    cmd = ["node", str(COLLECTOR), mode, str(DATA_BIN)]
    if model_path is not None:
        cmd.append(str(model_path))
    res = subprocess.run(cmd, cwd=str(ROOT), capture_output=True, text=True)
    if res.returncode != 0:
        print(res.stdout)
        print(res.stderr, file=sys.stderr)
        raise RuntimeError(f"collector {mode} failed")
    print(f"[{mode}] {res.stdout.strip()}")
    if mode == "eval":
        return np.empty((0, ROW_DIM), dtype=np.float32)
    raw = np.fromfile(DATA_BIN, dtype=np.float32)
    return raw.reshape(-1, ROW_DIM)


def sigmoid(x):
    return 1.0 / (1.0 + np.exp(-np.clip(x, -20.0, 20.0)))


def train_mlp(X: np.ndarray, Y: np.ndarray, seed: int = 42, epochs: int = 38, batch_size: int = 256):
    rng = np.random.default_rng(seed)
    n = len(X)
    idx = rng.permutation(n)
    split = int(n * 0.9)
    tr_idx, va_idx = idx[:split], idx[split:]

    mean = X[tr_idx].mean(axis=0)
    std = X[tr_idx].std(axis=0)
    std = np.where(std < 1e-4, 1.0, std)
    Xn = (X - mean) / std
    X_tr, Y_tr = Xn[tr_idx], Y[tr_idx]
    X_va, Y_va = Xn[va_idx], Y[va_idx]

    # Xavier init
    w1 = (rng.standard_normal((HID, IN_DIM)) * math.sqrt(2.0 / (IN_DIM + HID))).astype(np.float32)
    b1 = np.zeros(HID, dtype=np.float32)
    w2 = (rng.standard_normal((HID, HID)) * math.sqrt(2.0 / (HID + HID))).astype(np.float32)
    b2 = np.zeros(HID, dtype=np.float32)
    w3 = (rng.standard_normal((OUT_DIM, HID)) * math.sqrt(2.0 / (HID + OUT_DIM))).astype(np.float32)
    b3 = np.zeros(OUT_DIM, dtype=np.float32)

    params = [w1, b1, w2, b2, w3, b3]
    m_opt = [np.zeros_like(p) for p in params]
    v_opt = [np.zeros_like(p) for p in params]
    t_step = 0
    weights_out = np.array([2.4, 1.0, 1.2], dtype=np.float32)

    best_val = 1e9
    best_params = None

    for ep in range(epochs):
        lr = 0.004 * (0.5 * (1.0 + math.cos(math.pi * ep / epochs))) + 0.0002
        perm = rng.permutation(len(X_tr))
        for start in range(0, len(X_tr), batch_size):
            b = perm[start : start + batch_size]
            xb, yb = X_tr[b], Y_tr[b]
            bs = len(xb)

            z1 = xb @ w1.T + b1
            h1 = np.tanh(z1)
            z2 = h1 @ w2.T + b2
            h2 = np.tanh(z2)
            z3 = h2 @ w3.T + b3

            p0 = np.tanh(z3[:, 0:1])
            p1 = sigmoid(z3[:, 1:2])
            p2 = sigmoid(z3[:, 2:3])
            pred = np.concatenate([p0, p1, p2], axis=1)

            diff = (pred - yb) * weights_out
            d_act = np.concatenate([1.0 - p0 * p0, p1 * (1.0 - p1), p2 * (1.0 - p2)], axis=1)
            dz3 = (2.0 / bs) * diff * d_act

            gw3 = dz3.T @ h2
            gb3 = dz3.sum(axis=0)
            dh2 = dz3 @ w3
            dz2 = dh2 * (1.0 - h2 * h2)
            gw2 = dz2.T @ h1
            gb2 = dz2.sum(axis=0)
            dh1 = dz2 @ w2
            dz1 = dh1 * (1.0 - h1 * h1)
            gw1 = dz1.T @ xb
            gb1 = dz1.sum(axis=0)

            grads = [gw1, gb1, gw2, gb2, gw3, gb3]
            t_step += 1
            for i, (p, g) in enumerate(zip(params, grads)):
                g = g + 1e-4 * p if p.ndim == 2 else g
                m_opt[i] = 0.9 * m_opt[i] + 0.1 * g
                v_opt[i] = 0.999 * v_opt[i] + 0.001 * (g * g)
                mh = m_opt[i] / (1.0 - 0.9**t_step)
                vh = v_opt[i] / (1.0 - 0.999**t_step)
                p -= lr * mh / (np.sqrt(vh) + 1e-8)

        # Validation MSE
        vh1 = np.tanh(X_va @ w1.T + b1)
        vh2 = np.tanh(vh1 @ w2.T + b2)
        vz3 = vh2 @ w3.T + b3
        vp = np.concatenate([np.tanh(vz3[:, 0:1]), sigmoid(vz3[:, 1:2]), sigmoid(vz3[:, 2:3])], axis=1)
        per_mse = np.mean((vp - Y_va) ** 2, axis=0)
        val_mse = float(np.mean(per_mse))
        if val_mse < best_val:
            best_val = val_mse
            best_params = [p.copy() for p in params]
            best_per = [float(x) for x in per_mse]

    w1, b1, w2, b2, w3, b3 = best_params
    return {
        "meta": {
            "method": "behavior_cloning_plus_dagger",
            "daggerRounds": 3,
            "samples": int(n),
            "valMse": round(best_val, 6),
            "perOutputMse": [round(x, 6) for x in best_per],
            "params": int(w1.size + b1.size + w2.size + b2.size + w3.size + b3.size),
        },
        "mean": [round(float(x), 5) for x in mean],
        "std": [round(float(x), 5) for x in std],
        "w1": [round(float(x), 5) for x in w1.ravel()],
        "b1": [round(float(x), 5) for x in b1.ravel()],
        "w2": [round(float(x), 5) for x in w2.ravel()],
        "b2": [round(float(x), 5) for x in b2.ravel()],
        "w3": [round(float(x), 5) for x in w3.ravel()],
        "b3": [round(float(x), 5) for x in b3.ravel()],
    }


def save_model(model: dict):
    MODEL_JSON.write_text(json.dumps(model, separators=(",", ":")), encoding="utf-8")
    WEIGHTS_JS.write_text(
        "// Auto-generated by scripts/train_police_ai.py (12->32->32->3 BC + 3-round DAgger MLP).\n"
        f"export const POLICE_AI_MODEL = {json.dumps(model, separators=(',', ':'))}\n",
        encoding="utf-8",
    )


def main():
    all_data = [run_collector("collect")]
    for r in range(1, 4):
        stacked = np.concatenate(all_data, axis=0)
        print(f"Training round {r} on {len(stacked)} samples...")
        model = train_mlp(stacked[:, :IN_DIM], stacked[:, IN_DIM:], seed=100 + r, epochs=32 if r < 3 else 45)
        save_model(model)
        print(f"Round {r} val_mse={model['meta']['valMse']} per={model['meta']['perOutputMse']}")
        if r < 3:
            all_data.append(run_collector("dagger", MODEL_JSON))
    # Final DAgger round + final fit
    all_data.append(run_collector("dagger", MODEL_JSON))
    stacked = np.concatenate(all_data, axis=0)
    print(f"Final training on {len(stacked)} samples...")
    model = train_mlp(stacked[:, :IN_DIM], stacked[:, IN_DIM:], seed=777, epochs=50)
    save_model(model)
    print(f"Final model saved: {model['meta']}")
    run_collector("eval", MODEL_JSON)
    if DATA_BIN.exists():
        DATA_BIN.unlink()


if __name__ == "__main__":
    main()
