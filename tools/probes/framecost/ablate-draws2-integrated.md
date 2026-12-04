# Ablation (draws2-integrated, 5023 buildings, 3 runs)

| View | Case | GPU ms (sd) | js render ms | frame mean ms (sd) | frame p95 ms (sd) | upload ms | upload MB | draw calls | triangles |
| ---- | ---- | ----------- | ------------ | ------------------ | ----------------- | --------- | --------- | ---------- | --------- |
| 1-street | base | 8.5 (0.2) | 17.0 | 17.5 (0.6) | 34.6 (0.4) | 8.0 | 2.23 | 483 | 8178422 |
| 1-street | fam-buildings | 8.2 (0.2) | 15.8 | 16.3 (0.3) | 33.6 (0.5) | 10.5 | 1.19 | 367 | 8062250 |
| 1-street | thin-buildings-2 | 8.5 (0.2) | 16.2 | 16.7 (0.4) | 33.8 (1.2) | 0.3 | 1.68 | 420 | 8117138 |
| 1-street | thin-buildings-4 | 8.4 (0.1) | 15.7 | 16.4 (0.6) | 33.7 (0.8) | 6.2 | 1.46 | 392 | 8092106 |
| 1-street | fam-buildingkit | 8.4 (0.0) | 16.7 | 17.2 (0.4) | 34.4 (0.2) | 1.3 | 2.23 | 381 | 7869226 |
| 1-street | thin-buildingkit-2 | 8.3 (0.0) | 16.9 | 17.4 (0.1) | 34.5 (0.1) | 9.1 | 2.23 | 432 | 8023822 |
| 1-street | thin-buildingkit-4 | 8.5 (0.2) | 16.8 | 17.3 (0.2) | 34.4 (0.3) | 7.2 | 2.23 | 408 | 7933582 |
| 1-street | fam-massing | 6.7 (0.1) | 13.6 | 14.2 (0.1) | 16.3 (0.3) | 3.5 | 2.23 | 452 | 4627742 |
| 1-street | fam-cellpool | 7.8 (0.2) | 15.9 | 16.4 (0.3) | 33.4 (0.5) | 7.9 | 2.23 | 417 | 6900146 |
| 1-street | fam-lots | 6.6 (0.1) | 14.8 | 15.4 (0.2) | 17.9 (0.7) | 2.0 | 2.23 | 461 | 7768720 |
| 1-street | fam-buildings+buildingkit+builtins+massing+houses+garages+props+utilitykits+lotgrounds+landmarks+farms+landfill | 5.8 (0.1) | 11.1 | 11.7 (0.1) | 13.4 (0.5) | 7.8 | 1.19 | 181 | 2851102 |
| 3-overview | base | 24.7 (0.9) | 33.4 | 34.0 (0.5) | 50.8 (1.0) | 20.9 | 2.52 | 1181 | 15126786 |
| 3-overview | fam-buildings | 23.5 (0.2) | 31.2 | 32.4 (0.3) | 39.5 (7.1) | 20.9 | 1.21 | 996 | 15000414 |
| 3-overview | thin-buildings-2 | 23.5 (0.1) | 32.1 | 32.7 (0.1) | 40.2 (8.7) | 20.7 | 1.83 | 1083 | 15059994 |
| 3-overview | thin-buildings-4 | 23.7 (0.3) | 31.6 | 32.2 (0.1) | 34.2 (0.2) | 1.0 | 1.55 | 1037 | 15032886 |
| 3-overview | fam-buildingkit | 23.7 (0.2) | 32.8 | 33.4 (0.1) | 49.9 (0.3) | 9.3 | 2.52 | 1001 | 14576550 |
| 3-overview | thin-buildingkit-2 | 24.0 (0.4) | 33.0 | 33.6 (0.2) | 50.1 (0.2) | 21.0 | 2.52 | 1094 | 14885642 |
| 3-overview | thin-buildingkit-4 | 23.9 (0.5) | 32.6 | 33.3 (0.2) | 49.6 (0.2) | 15.2 | 2.52 | 1049 | 14701018 |
| 3-overview | fam-massing | 22.6 (0.4) | 30.5 | 31.1 (0.1) | 34.3 (0.4) | 18.1 | 2.52 | 1147 | 11518710 |
| 3-overview | fam-cellpool | 20.4 (0.3) | 29.0 | 29.6 (0.2) | 32.5 (0.1) | 11.8 | 2.52 | 997 | 10216672 |
| 3-overview | fam-lots | 17.1 (1.0) | 26.4 | 27.1 (0.9) | 30.3 (0.9) | 14.1 | 2.52 | 1074 | 13095114 |
| 3-overview | fam-buildings+buildingkit+builtins+massing+houses+garages+props+utilitykits+lotgrounds+landmarks+farms+landfill | 22.1 (1.1) | 28.0 | 28.6 (1.5) | 30.9 (1.2) | 19.6 | 1.21 | 694 | 9395742 |
