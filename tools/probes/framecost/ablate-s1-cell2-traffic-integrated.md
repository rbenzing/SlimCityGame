# Ablation (s1-cell2-traffic-integrated, 5023 buildings, 3 runs)

| View | Case | GPU ms (sd) | js render ms | frame mean ms (sd) | frame p95 ms (sd) | upload ms | upload MB | draw calls | triangles |
| ---- | ---- | ----------- | ------------ | ------------------ | ----------------- | --------- | --------- | ---------- | --------- |
| 1-street | base | 9.5 (0.1) | 18.4 | 19.6 (0.3) | 34.9 (0.4) | 6.5 | 2.30 | 489 | 8588022 |
| 3-overview | base | 28.2 (0.3) | 38.0 | 39.2 (0.9) | 50.7 (2.1) | 19.0 | 2.59 | 1187 | 15536386 |
| 4-oblique-night | base | 9.1 (0.1) | 18.9 | 20.1 (0.6) | 34.6 (0.7) | 2.0 | 2.56 | 677 | 8810515 |
