# Ablation (draws2-discrete, 5023 buildings, 3 runs)

| View | Case | GPU ms (sd) | js render ms | frame mean ms (sd) | frame p95 ms (sd) | upload ms | upload MB | draw calls | triangles |
| ---- | ---- | ----------- | ------------ | ------------------ | ----------------- | --------- | --------- | ---------- | --------- |
| 1-street | base | 3.4 (0.3) | 9.3 | 9.9 (1.8) | 13.2 (4.0) | 0.5 | 2.23 | 483 | 8178422 |
| 1-street | fam-buildings | 3.4 (0.4) | 7.7 | 8.3 (1.3) | 11.7 (2.8) | 0.5 | 1.19 | 367 | 8062250 |
| 1-street | thin-buildings-2 | 3.5 (0.4) | 8.8 | 9.3 (3.8) | 12.2 (4.3) | 0.3 | 1.68 | 420 | 8117138 |
| 1-street | thin-buildings-4 | 3.6 (0.2) | 7.3 | 7.8 (0.8) | 10.7 (1.9) | 0.3 | 1.46 | 392 | 8092106 |
| 1-street | fam-buildingkit | 3.4 (0.3) | 7.1 | 7.6 (1.1) | 10.9 (2.6) | 0.4 | 2.23 | 381 | 7869226 |
| 1-street | thin-buildingkit-2 | 3.7 (0.3) | 7.5 | 8.1 (1.0) | 12.0 (2.8) | 0.4 | 2.23 | 432 | 8023822 |
| 1-street | thin-buildingkit-4 | 3.5 (0.4) | 8.2 | 8.8 (2.0) | 11.0 (3.8) | 0.5 | 2.23 | 408 | 7933582 |
| 1-street | fam-massing | 1.9 (0.1) | 8.1 | 9.0 (2.2) | 12.0 (5.9) | 0.4 | 2.23 | 452 | 4627742 |
| 1-street | fam-cellpool | 3.1 (0.5) | 9.6 | 10.1 (3.3) | 18.4 (13.5) | 0.5 | 2.23 | 417 | 6900146 |
| 1-street | fam-lots | 3.0 (0.3) | 8.7 | 9.3 (1.3) | 11.4 (2.4) | 0.5 | 2.23 | 461 | 7768720 |
| 1-street | fam-buildings+buildingkit+builtins+massing+houses+garages+props+utilitykits+lotgrounds+landmarks+farms+landfill | 1.5 (0.2) | 4.5 | 5.0 (1.3) | 6.5 (1.9) | 0.2 | 1.19 | 181 | 2851102 |
| 3-overview | base | 10.2 (1.0) | 15.6 | 16.2 (3.0) | 22.1 (8.3) | 1.3 | 2.52 | 1181 | 15126786 |
| 3-overview | fam-buildings | 10.2 (0.3) | 13.5 | 14.0 (0.7) | 22.0 (10.5) | 2.0 | 1.21 | 996 | 15000414 |
| 3-overview | thin-buildings-2 | 10.0 (0.5) | 14.7 | 15.8 (2.3) | 26.5 (9.2) | 1.4 | 1.83 | 1083 | 15059994 |
| 3-overview | thin-buildings-4 | 9.9 (1.0) | 14.1 | 14.7 (1.7) | 21.2 (10.5) | 0.7 | 1.54 | 1037 | 15032886 |
| 3-overview | fam-buildingkit | 10.2 (0.3) | 13.9 | 14.6 (1.7) | 22.0 (10.9) | 1.2 | 2.52 | 1001 | 14576550 |
| 3-overview | thin-buildingkit-2 | 10.3 (0.3) | 13.8 | 14.4 (1.2) | 20.4 (7.7) | 1.3 | 2.52 | 1094 | 14885642 |
| 3-overview | thin-buildingkit-4 | 10.1 (0.4) | 13.7 | 14.2 (0.9) | 21.5 (9.8) | 1.3 | 2.52 | 1049 | 14701018 |
| 3-overview | fam-massing | 8.6 (0.9) | 14.6 | 15.3 (4.3) | 19.9 (10.0) | 0.6 | 2.52 | 1147 | 11518710 |
| 3-overview | fam-cellpool | 7.3 (1.1) | 13.7 | 14.3 (4.6) | 19.8 (11.9) | 0.6 | 2.52 | 997 | 10216672 |
| 3-overview | fam-lots | 7.0 (0.4) | 13.0 | 13.6 (1.6) | 20.2 (10.2) | 0.5 | 2.52 | 1074 | 13095114 |
| 3-overview | fam-buildings+buildingkit+builtins+massing+houses+garages+props+utilitykits+lotgrounds+landmarks+farms+landfill | 8.8 (0.1) | 9.2 | 9.7 (0.4) | 11.5 (0.2) | 2.0 | 1.21 | 694 | 9395742 |
