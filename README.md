# FamilyTrack · Live 1-Second S26 & Family Map

Real-time family location sharing platform with Google Maps route drawings, stop/trip segmentation, journey diagrams by date, and a 1-second Android Foreground Service companion app.

## Structure

- `server/` — Node.js + Express + WebSocket (`ws`) + SQLite (`node:sqlite`) backend
  - `server.js` — HTTP/WebSocket server (`PORT=3000` by default)
  - `db.js` — SQLite storage for 1-second location pings, live member state, and geocode cache
  - `tripAnalyzer.js` — Segments 1-second GPS points into Stops, Trips, Polylines, and Journey Diagrams
  - `seedSample.js` — Sample day generator for instant map & diagram preview
- `public/` — Mobile-first web dashboard (`index.html`, `styles.css`, `app.js`, `icons.js`)
  - Live family map (`My S26`, `Mom`, `Dad`) with 1-second WebSocket updates
  - Date-based Google Maps polyline drawings with directional arrows & numbered stop pins
  - Interactive Journey Diagram & Route Replay scrubber (`1x / 2x / 5x / 10x`)
  - Built-in browser GPS sharing for quick use on any phone
- `android/` — Kotlin Android companion app (`com.familytrack.s26`)
  - `LocationTrackingService.kt` — Foreground Location Service with `1000ms` updates, `PARTIAL_WAKE_LOCK`, battery reporting, and WebSocket + HTTP fallback
  - `BootReceiver.kt` — Auto-resumes tracking after device reboot

## Quick Start

```bash
cd server
cp .env.example .env
npm install
npm start
```

Open `http://localhost:3000` in your browser.
