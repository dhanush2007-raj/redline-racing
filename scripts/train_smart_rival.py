"""
Train the 18->32->32->3 traffic-aware Smart Rival MLP via Behavior Cloning + Closed-Loop DAgger
with honest whole-episode train/validation splitting (never splitting random frames across train/val).

Usage:
    uv run --with numpy --with nodejs-wheel python scripts/train_smart_rival.py
    uv run --with numpy --with nodejs-wheel python scripts/train_smart_rival.py --track=alpine --out-json=... --no-js
"""
import argparse
import json
import math
import os
import tempfile
import time
import numpy as np
import nodejs_wheel

REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
COLLECTOR = os.path.join(REPO, "scripts", "collect_rival_data.mjs")
DEFAULT_OUT_JSON = os.path.join(REPO, "assets", "smart-rival-model.json")
DEFAULT_OUT_JS = os.path.join(REPO, "smart-rival-weights.js")

IN_DIM = 18
HID = 32
OUT_DIM = 3


def run_collector(args):
    cp = nodejs_wheel.node(
        [COLLECTOR, *args],
        cwd=REPO,
        return_completed_process=True,
        capture_output=True,
        text=True,
    )
    if cp.returncode != 0:
        raise RuntimeError(f"Collector failed ({cp.returncode}):\n{cp.stdout}\n{cp.stderr}")
    return cp.stdout


def sigmoid(z):
    z = np.clip(z, -20.0, 20.0)
    return 1.0 / (1.0 + np.exp(-z))


def split_by_episode(ep_ids: np.ndarray, val_frac: float = 0.20, split_seed: int = 2026):
    """Hold out whole episodes strictly so temporal frames never leak between train and val."""
    unique_eps = np.unique(ep_ids)
    rng = np.random.default_rng(split_seed)
    perm_eps = rng.permutation(unique_eps)
    n_val = max(1, int(round(len(unique_eps) * val_frac)))
    val_eps = perm_eps[:n_val]
    tr_eps = perm_eps[n_val:]
    va_mask = np.isin(ep_ids, val_eps)
    tr_idx = np.flatnonzero(~va_mask)
    va_idx = np.flatnonzero(va_mask)
    return tr_idx, va_idx, len(tr_eps), len(val_eps)


class MLP2x32:
    def __init__(self, seed=42):
        rng = np.random.default_rng(seed)
        self.w1 = rng.normal(0.0, math.sqrt(1.0 / IN_DIM), (HID, IN_DIM)).astype(np.float32)
        self.b1 = np.zeros(HID, dtype=np.float32)
        self.w2 = rng.normal(0.0, math.sqrt(1.0 / HID), (HID, HID)).astype(np.float32)
        self.b2 = np.zeros(HID, dtype=np.float32)
        self.w3 = rng.normal(0.0, math.sqrt(1.0 / HID), (OUT_DIM, HID)).astype(np.float32)
        self.b3 = np.zeros(OUT_DIM, dtype=np.float32)
        self.mean = np.zeros(IN_DIM, dtype=np.float32)
        self.std = np.ones(IN_DIM, dtype=np.float32)

    def params(self):
        return [self.w1, self.b1, self.w2, self.b2, self.w3, self.b3]

    def forward(self, Xn):
        z1 = Xn @ self.w1.T + self.b1
        h1 = np.tanh(z1)
        z2 = h1 @ self.w2.T + self.b2
        h2 = np.tanh(z2)
        z3 = h2 @ self.w3.T + self.b3
        out = np.empty_like(z3)
        out[:, 0] = np.tanh(z3[:, 0])
        out[:, 1] = sigmoid(z3[:, 1])
        out[:, 2] = sigmoid(z3[:, 2])
        return out, (Xn, h1, h2, out)

    def fit(self, X, Y, ep_ids, epochs=45, batch_size=256, lr=3e-3, wd=1e-4, seed=42):
        rng = np.random.default_rng(seed)
        tr_idx, va_idx, n_tr_eps, n_va_eps = split_by_episode(ep_ids)

        self.mean = X[tr_idx].mean(axis=0).astype(np.float32)
        self.std = np.maximum(X[tr_idx].std(axis=0), 1e-3).astype(np.float32)

        Xtr = ((X[tr_idx] - self.mean) / self.std).astype(np.float32)
        Ytr = Y[tr_idx].astype(np.float32)
        Xva = ((X[va_idx] - self.mean) / self.std).astype(np.float32)
        Yva = Y[va_idx].astype(np.float32)

        loss_w = np.array([2.2, 1.0, 1.2], dtype=np.float32)

        params = self.params()
        m = [np.zeros_like(p) for p in params]
        v = [np.zeros_like(p) for p in params]
        t = 0
        best_val = float("inf")
        best_state = None

        for ep in range(epochs):
            cur_lr = lr * (0.08 + 0.92 * 0.5 * (1.0 + math.cos(math.pi * ep / epochs)))
            order = rng.permutation(len(Xtr))
            for start in range(0, len(Xtr), batch_size):
                idx = order[start : start + batch_size]
                xb = Xtr[idx]
                yb = Ytr[idx]
                bs = len(idx)

                pred, (Xn, h1, h2, out) = self.forward(xb)
                diff = (pred - yb) * loss_w * (2.0 / (bs * OUT_DIM))

                dz3 = np.empty_like(diff)
                dz3[:, 0] = diff[:, 0] * (1.0 - out[:, 0] ** 2)
                dz3[:, 1] = diff[:, 1] * out[:, 1] * (1.0 - out[:, 1])
                dz3[:, 2] = diff[:, 2] * out[:, 2] * (1.0 - out[:, 2])

                gw3 = dz3.T @ h2 + wd * self.w3
                gb3 = dz3.sum(axis=0)

                dh2 = dz3 @ self.w3
                dz2 = dh2 * (1.0 - h2 ** 2)
                gw2 = dz2.T @ h1 + wd * self.w2
                gb2 = dz2.sum(axis=0)

                dh1 = dz2 @ self.w2
                dz1 = dh1 * (1.0 - h1 ** 2)
                gw1 = dz1.T @ Xn + wd * self.w1
                gb1 = dz1.sum(axis=0)

                grads = [gw1, gb1, gw2, gb2, gw3, gb3]
                t += 1
                bc1 = 1.0 - 0.9 ** t
                bc2 = 1.0 - 0.999 ** t
                for i, (p, g) in enumerate(zip(params, grads)):
                    m[i] = 0.9 * m[i] + 0.1 * g
                    v[i] = 0.999 * v[i] + 0.001 * (g * g)
                    m_hat = m[i] / bc1
                    v_hat = v[i] / bc2
                    p -= cur_lr * m_hat / (np.sqrt(v_hat) + 1e-8)

            va_pred, _ = self.forward(Xva)
            va_mse = float(np.mean((va_pred - Yva) ** 2))
            if va_mse < best_val:
                best_val = va_mse
                best_state = [p.copy() for p in params]

        for p, s in zip(params, best_state):
            p[:] = s
        va_pred, _ = self.forward(Xva)
        per_out = np.mean((va_pred - Yva) ** 2, axis=0)
        return best_val, per_out.tolist(), n_tr_eps, n_va_eps

    def export_dict(self, meta):
        r = lambda arr: [round(float(x), 6) for x in arr.ravel()]
        return {
            "arch": [IN_DIM, HID, HID, OUT_DIM],
            "activations": ["tanh", "tanh", "tanh_sig_sig"],
            "meta": meta,
            "mean": r(self.mean),
            "std": r(self.std),
            "w1": r(self.w1),
            "b1": r(self.b1),
            "w2": r(self.w2),
            "b2": r(self.b2),
            "w3": r(self.w3),
            "b3": r(self.b3),
        }


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--track", default="all", choices=["all", "alpine", "marina"])
    parser.add_argument("--out-json", default=DEFAULT_OUT_JSON)
    parser.add_argument("--out-js", default=DEFAULT_OUT_JS)
    parser.add_argument("--no-js", action="store_true")
    parser.add_argument("--dagger-rounds", type=int, default=3)
    args = parser.parse_args()

    t0 = time.time()
    tmp_dir = tempfile.mkdtemp(prefix="redline_dagger_")
    expert_path = os.path.join(tmp_dir, "expert.json")

    print(f"[Stage 0] Collecting expert trajectories (track={args.track}, traffic enabled)...")
    print(run_collector(["--mode=expert", f"--track={args.track}", f"--out={expert_path}", "--epOffset=0"]))
    data = json.load(open(expert_path))
    X = np.array(data["X"], dtype=np.float32)
    Y = np.array(data["Y"], dtype=np.float32)
    ep_ids = np.array(data["ep"], dtype=np.int32)
    next_ep = int(ep_ids.max()) + 1
    print(f"Initial dataset: {X.shape[0]} samples across {len(np.unique(ep_ids))} episodes")

    model = MLP2x32(seed=7)
    val_mse, per_out, n_tr_eps, n_va_eps = model.fit(X, Y, ep_ids, epochs=45, lr=3.5e-3, seed=7)
    print(f"[BC] episode val_mse={val_mse:.6f} per_out={[round(x, 6) for x in per_out]} (eps={n_tr_eps}/{n_va_eps})")

    for r in range(1, args.dagger_rounds + 1):
        cand_path = os.path.join(tmp_dir, f"model_r{r}.json")
        dag_path = os.path.join(tmp_dir, f"dagger_r{r}.json")
        with open(cand_path, "w") as f:
            json.dump(model.export_dict({"round": r}), f)

        print(f"\n[DAgger Round {r}/{args.dagger_rounds}] Rolling out NN policy in closed-loop physics (with traffic)...")
        print(
            run_collector([
                "--mode=dagger",
                f"--track={args.track}",
                f"--model={cand_path}",
                f"--out={dag_path}",
                f"--seed={100 * r}",
                f"--epOffset={next_ep}",
            ])
        )
        dag = json.load(open(dag_path))
        X_new = np.array(dag["X"], dtype=np.float32)
        Y_new = np.array(dag["Y"], dtype=np.float32)
        ep_new = np.array(dag["ep"], dtype=np.int32)
        next_ep = int(ep_new.max()) + 1
        X = np.concatenate([X, X_new], axis=0)
        Y = np.concatenate([Y, Y_new], axis=0)
        ep_ids = np.concatenate([ep_ids, ep_new], axis=0)
        print(f"Aggregated dataset: {X.shape[0]} samples across {len(np.unique(ep_ids))} episodes")

        model = MLP2x32(seed=7 + r)
        val_mse, per_out, n_tr_eps, n_va_eps = model.fit(X, Y, ep_ids, epochs=50, lr=3.0e-3, seed=7 + r)
        print(f"[DAgger Round {r}] episode val_mse={val_mse:.6f} per_out={[round(x, 6) for x in per_out]} (eps={n_tr_eps}/{n_va_eps})")

    meta = {
        "method": "behavior_cloning_plus_dagger",
        "arch": [IN_DIM, HID, HID, OUT_DIM],
        "trainTrack": args.track,
        "valSplit": "by_episode",
        "trainEpisodes": int(n_tr_eps),
        "valEpisodes": int(n_va_eps),
        "daggerRounds": args.dagger_rounds,
        "samples": int(X.shape[0]),
        "valMse": round(val_mse, 6),
        "perOutputMse": [round(x, 6) for x in per_out],
        "params": IN_DIM * HID + HID + HID * HID + HID + HID * OUT_DIM + OUT_DIM,
    }
    exported = model.export_dict(meta)
    with open(args.out_json, "w") as f:
        json.dump(exported, f, separators=(",", ":"))

    if not args.no_js:
        js_src = (
            f"// Auto-generated by scripts/train_smart_rival.py ({IN_DIM}->{HID}->{HID}->{OUT_DIM} BC + DAgger)\n"
            f"export const SMART_RIVAL_MODEL = {json.dumps(exported, separators=(',', ':'))}\n"
        )
        with open(args.out_js, "w") as f:
            f.write(js_src)
        print(f"\nSaved {args.out_json} ({os.path.getsize(args.out_json)} bytes) and {args.out_js} ({os.path.getsize(args.out_js)} bytes)")
    else:
        print(f"\nSaved {args.out_json} ({os.path.getsize(args.out_json)} bytes)")

    print("\n[Final Solo 3-Lap Benchmark Evaluation]")
    print(run_collector(["--mode=eval", "--track=all", f"--model={args.out_json}"]))
    print("\n[Final Traffic 3-Lap Evaluation (Dry, Wet, 125% Strength / 100% Comp)]")
    print(run_collector(["--mode=eval-traffic", "--track=all", f"--model={args.out_json}"]))
    print(f"Total training + evaluation time: {time.time() - t0:.1f}s")


if __name__ == "__main__":
    main()
