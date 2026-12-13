# Flosh Chess Analyse

Kostenlose Schachanalyse direkt im Browser, ohne Anmeldung und ohne Limit.

**Live:** https://ph1l59.github.io/flosh-chess-analyse/

## Funktionen

- **Stockfish 19** läuft lokal per WebAssembly: unbegrenzte Tiefe, 1–5 Linien, Eval-Leiste, Pfeil für den besten Zug
- **Human Moves** mit Maia 3: zeigt, welche Züge Menschen einer gewählten Elo (800–2600) in der Stellung spielen, mit Prozent und Pfeilen
- **PGN- und FEN-Import** (auch per Strg+V), Varianten, Zugliste, PGN-Export, Link zur Stellung (`?fen=`)
- **Game Review**: bewertet jeden Zug (Brillant, Großartig, Bester Zug, Exzellent, Gut, Ungenauigkeit, Fehler, Verpasst, Patzer), Genauigkeit pro Spieler, Bewertungsverlauf

Tastatur: ← → Züge, ↑ ↓ Anfang/Ende, F Brett drehen.

## Technik

Reine statische Seite (HTML, CSS, JavaScript-Module), kein Build-Schritt, kein Server.

| Teil | Quelle | Lizenz |
|---|---|---|
| Stockfish 19 (lite, single-threaded) | [nmrugg/stockfish.js](https://github.com/nmrugg/stockfish.js) | GPLv3 |
| Maia 3 Modell, Zugtabellen, ONNX Runtime Web | [CSSLab/maia-platform-frontend](https://github.com/CSSLab/maia-platform-frontend) | GPLv3 / MIT |
| Schachregeln | [chess.js 0.13.4](https://github.com/jhlywa/chess.js) | BSD-2 |
| Figuren (cburnett) | [lichess-org/lila](https://github.com/lichess-org/lila) | GPLv2+ |

Dieses Projekt steht deshalb unter der **GPLv3** (siehe `LICENSE`).

## Lokal starten

Die Seite braucht einen Webserver (Web Worker laufen nicht über `file://`), z.B.:

```
python -m http.server 8000
```

und dann http://localhost:8000 öffnen.
