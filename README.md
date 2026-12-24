# Redline

Redline is a 3D racing game for desktop and mobile browsers. Explore Tokyo and Miami in a Toyota Supra MK4, take on street races and drift challenges, or race a Formula 1 car on two circuits.

## Upgrades in this fork

- **Trained ML Smart Rival (2×32 MLP)**: Circuit rival #1 (highlighted in electric cyan on track and minimap) is driven by a real-physics 2×32 neural network trained via Behavior Cloning + 3-round Closed-Loop DAgger (`scripts/train_smart_rival.py`, exported to `assets/smart-rival-model.json` and `smart-rival-weights.js`).
- **Rival Settings**: Tune **Rival strength** (`50%–125%`), **Rival competitiveness** (`0%–100%`, controlling overtaking aggression, racing-line commitment, and rubber-banding), and toggle **Smart AI rival (ML)** in **Settings → Driving**.
- **Accurate Steering & Controls**: Full Gamepad API analog steering/throttle/brake support (with deadzone & non-linear steering curve), **Max steering angle** with per-vehicle **Auto** (`31°` Toyota Supra MK4 / `22°` Formula 1) and manual `16°–42°` override, **Steering wheel lock** (`270°–1080°` or Auto `1080° / 360°`), speed-dependent F1 Ackermann geometry, **Countersteer assist** toggle, live steering degree HUD indicator, and WASD + Arrow key overlap fix.
- **Bug-fixed AI & Traffic**: Hysteresis-stabilized circuit lane scoring (`pickCircuitLane`) with longitudinal braking, bumper-gap Intelligent Driver Model (`idmAccel`) for roaming traffic with heading projection, and 10 Hz throttling for far traffic beyond 250 m.
- **Performance & Visual Smoothness**:
  - **Shrunk assets (~18.5 MB saved)**: `assets/supra.glb` compressed with meshoptimizer + WebP (`13.36 MB → 3.03 MB`) and road textures resized to 1K WebP (`9.32 MB → 1.15 MB`).
  - **Spatial hash grids** on circuit and city `nearest()` lookups (~3× faster simulation).
  - **Instanced distant traffic** (`InstancedMesh`) reducing distant traffic to 4–5 draw calls total.
  - **Fixed-timestep rendering interpolation** (`alpha = acc / dt` with shortest-arc yaw interpolation) to eliminate micro-jitter across 60/90/120/144 Hz displays.
  - **Fog-coupled landscape chunk culling** in `landscape.js`.

## How to play

Choose a track and press **Drive**. On desktop, use keyboard or a standard gamepad; on mobile, use the on-screen controls. Adjust steering angle, wheel lock, sensitivity, countersteer assist, rival strength, rival competitiveness, and camera motion in **Settings → Driving**.

| Key | Action |
| --- | --- |
| W / S | Accelerate / brake, hold S to reverse |
| A / D | Steer left / right |
| Space | Handbrake |
| Q / E | Shift down / up in manual mode |
| C | Change camera |
| H | Open challenges and fast travel in free roam |
| R | Recover and repair |
| Esc | Pause and open settings |

## Tests & ML training

```sh
node --test simulation.test.mjs upgrades.test.mjs
uv run --with numpy --with nodejs-wheel python scripts/train_smart_rival.py
```

## GitHub Pages

Upload the game files with `index.html` at the repository root. In **Settings → Pages**, choose **Deploy from a branch**, select `main` and `/ (root)`, then click **Save**.

[Asset credits and licenses](CREDITS.md)
