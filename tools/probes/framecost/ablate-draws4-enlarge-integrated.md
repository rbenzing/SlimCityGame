# Ablation (draws4-enlarge-integrated, 5023 buildings, 3 runs)

| View | Case | GPU ms (sd) | js render ms | frame mean ms (sd) | frame p95 ms (sd) | upload ms | upload MB | draw calls | triangles |
| ---- | ---- | ----------- | ------------ | ------------------ | ----------------- | --------- | --------- | ---------- | --------- |
| 1-street | base | 8.6 (0.1) | 17.4 | 17.9 (0.4) | 34.8 (0.3) | 9.3 | 2.23 | 483 | 8178422 |
| 1-street | enlarge-buildings | 8.7 (0.1) | 17.5 | 18.0 (0.3) | 34.9 (0.2) | 9.5 | 2.23 | 483 | 8178422 |
| 3-overview | base | 24.5 (0.4) | 33.8 | 34.4 (0.7) | 51.3 (1.0) | 21.0 | 2.52 | 1181 | 15126786 |
| 3-overview | enlarge-buildings | 24.9 (0.9) | 33.6 | 34.2 (0.3) | 51.0 (0.7) | 21.5 | 2.52 | 1181 | 15126786 |
