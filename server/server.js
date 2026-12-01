require('dotenv').config();
const http = require('node:http');
const path = require('node:path');
const express = require('express');
const cors = require('cors');
const { WebSocketServer } = require('ws');

const {
  toDateKey,
  recordLocation,
  getMembers,
  getMemberById,
  getLocationsByMemberAndDate,
  getAvailableDates,
  getCachedGeocode,
  setCachedGeocode,
  clearSampleData,
  hasAnyLocations,
  getSavedPlaces,
  addSavedPlace,
  deleteSavedPlace,
  matchSavedPlace,
} = require('./db');
const { analyzeDay } = require('./tripAnalyzer');
const { seedSampleDay } = require('./seedSample');

const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || '0.0.0.0';
const FAMILY_CODE = process.env.FAMILY_CODE || 'S26FAMILY';
const GOOGLE_MAPS_API_KEY = process.env.GOOGLE_MAPS_API_KEY || '';

const app = express();
app.use(cors());
app.use(express.json({ limit: '1mb' }));
app.use(express.static(path.join(__dirname, '..', 'public')));

const server = http.createServer(app);
const wss = new WebSocketServer({ server, path: '/ws' });

function broadcastLive(member) {
  const msg = JSON.stringify({ type: 'location_update', member });
  for (const client of wss.clients) {
    if (client.readyState === 1) {
      client.send(msg);
    }
  }
}

let lastGeocodeAt = 0;

async function resolveAddress(lat, lng, providedAddress) {
  const matched = matchSavedPlace(lat, lng);
  if (matched) return matched.name;

  if (providedAddress && providedAddress.trim().length > 0) {
    return providedAddress.trim();
  }
  const cached = getCachedGeocode(lat, lng);
  if (cached) return cached;

  // Polite 1 req/sec rate limit for free OpenStreetMap Nominatim
  const now = Date.now();
  if (now - lastGeocodeAt < 1100) return '';
  lastGeocodeAt = now;

  try {
    const url = `https://nominatim.openstreetmap.org/reverse?format=jsonv2&lat=${lat}&lon=${lng}&zoom=16`;
    const res = await fetch(url, {
      headers: { 'User-Agent': 'FamilyTrackS26/1.0 (personal-family-tracker)' },
    });
    if (!res.ok) return '';
    const data = await res.json();
    const addr = data.address || {};
    const parts = [
      addr.road || addr.neighbourhood || addr.suburb || addr.village,
      addr.city || addr.town || addr.state,
    ].filter(Boolean);
    const concise = parts.join(', ') || (data.display_name ? data.display_name.split(',').slice(0, 2).join(', ') : '');
    if (concise) {
      setCachedGeocode(lat, lng, concise);
      return concise;
    }
  } catch {
    // Non-fatal: fallback to empty address
  }
  return '';
}

function checkFamilyCode(req) {
  const code = req.headers['x-family-code'] || req.query.code || (req.body && req.body.familyCode) || '';
  return !FAMILY_CODE || code === FAMILY_CODE;
}

// Config endpoint for client initialization (never leaks secret family code)
app.get('/api/config', (req, res) => {
  res.json({
    mapsApiKey: GOOGLE_MAPS_API_KEY,
    requiresCode: Boolean(FAMILY_CODE),
    today: toDateKey(),
  });
});

// List all family members with their latest live state
app.get('/api/members', (req, res) => {
  res.json({ members: getMembers() });
});

// Push 1-second location update via HTTP POST (supports single object or batch array)
app.post('/api/location', async (req, res) => {
  if (!checkFamilyCode(req)) {
    return res.status(401).json({ error: 'Invalid family code' });
  }
  try {
    const body = req.body;
    const items = Array.isArray(body.batch) ? body.batch : [body];
    let latestMember = null;

    for (const item of items) {
      const lat = Number(item.lat);
      const lng = Number(item.lng);
      if (!Number.isFinite(lat) || !Number.isFinite(lng)) continue;
      const address = await resolveAddress(lat, lng, item.address);
      latestMember = recordLocation({ ...item, address });
    }

    if (latestMember) {
      broadcastLive(latestMember);
    }
    res.json({ ok: true, member: latestMember });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// Get available dates with recorded points for a member
app.get('/api/history/:memberId/dates', (req, res) => {
  const memberId = req.params.memberId;
  res.json({ dates: getAvailableDates(memberId) });
});

// Get full day journey diagram, polylines, stops, trips, and replay points
app.get('/api/history/:memberId', (req, res) => {
  const memberId = req.params.memberId;
  const dateKey = req.query.date || toDateKey();
  const member = getMemberById(memberId);
  const points = getLocationsByMemberAndDate(memberId, dateKey);
  const analysis = analyzeDay(points, getSavedPlaces());
  res.json({
    member,
    dateKey,
    ...analysis,
  });
});

// Custom Saved Places (Home, Garage, Tuition, BusStop, etc.)
app.get('/api/places', (req, res) => {
  res.json({ places: getSavedPlaces() });
});

app.post('/api/places', (req, res) => {
  try {
    const place = addSavedPlace(req.body || {});
    res.json({ ok: true, place });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.delete('/api/places/:id', (req, res) => {
  deleteSavedPlace(req.params.id);
  res.json({ ok: true });
});

// Sample data controls for instant demo/testing
app.post('/api/sample/seed', (req, res) => {
  const dateKey = (req.body && req.body.dateKey) || toDateKey();
  seedSampleDay(dateKey);
  const members = getMembers();
  members.forEach(broadcastLive);
  res.json({ ok: true, dateKey, members });
});

app.post('/api/sample/clear', (req, res) => {
  clearSampleData();
  res.json({ ok: true });
});

// WebSocket handler: supports both viewers and 1-second S26 / parent trackers
wss.on('connection', (ws) => {
  ws.send(JSON.stringify({ type: 'init', members: getMembers() }));

  ws.on('message', async (raw) => {
    try {
      const msg = JSON.parse(raw.toString());
      if (msg.type === 'ping_location') {
        if (FAMILY_CODE && msg.familyCode && msg.familyCode !== FAMILY_CODE) {
          ws.send(JSON.stringify({ type: 'error', message: 'Invalid family code' }));
          return;
        }
        const lat = Number(msg.lat);
        const lng = Number(msg.lng);
        if (!Number.isFinite(lat) || !Number.isFinite(lng)) return;

        const address = await resolveAddress(lat, lng, msg.address);
        const member = recordLocation({ ...msg, address });
        broadcastLive(member);
      }
    } catch {
      // Ignore malformed frames
    }
  });
});

// Ensure no fake/sample data is present; only real-time GPS pings are stored
clearSampleData();

server.listen(PORT, HOST, () => {
  console.log(`FamilyTrack server running at http://localhost:${PORT}`);
});
