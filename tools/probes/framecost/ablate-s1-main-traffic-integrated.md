# Ablation (s1-main-traffic-integrated, 5023 buildings, 3 runs)

| View | Case | GPU ms (sd) | js render ms | frame mean ms (sd) | frame p95 ms (sd) | upload ms | upload MB | draw calls | triangles |
| ---- | ---- | ----------- | ------------ | ------------------ | ----------------- | --------- | --------- | ---------- | --------- |
| 1-street | base | 17.7 (0.2) | 30.6 | 31.9 (0.5) | 39.5 (6.0) | 12.5 | 2.39 | 447 | 24282254 |
| 3-overview | base | 32.0 (0.2) | 46.5 | 47.7 (0.9) | 59.7 (3.3) | 7.0 | 2.69 | 1029 | 27699180 |
| 4-oblique-night | base | 17.2 (0.2) | 31.0 | 32.2 (1.0) | 46.0 (1.1) | 15.6 | 2.66 | 628 | 24594011 |
