const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const DB_PATH = path.join(__dirname, 'family_track.db');
const db = new DatabaseSync(DB_PATH);

db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA synchronous = NORMAL;

  CREATE TABLE IF NOT EXISTS members (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    role TEXT NOT NULL DEFAULT 'member',
    device_model TEXT DEFAULT '',
    color TEXT NOT NULL DEFAULT '#2563EB',
    last_lat REAL,
    last_lng REAL,
    last_speed REAL DEFAULT 0,
    last_bearing REAL DEFAULT 0,
    last_accuracy REAL DEFAULT 0,
    last_battery INTEGER DEFAULT -1,
    is_charging INTEGER DEFAULT 0,
    last_address TEXT DEFAULT '',
    last_seen_at TEXT
  );

  CREATE TABLE IF NOT EXISTS locations (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    member_id TEXT NOT NULL,
    lat REAL NOT NULL,
    lng REAL NOT NULL,
    speed REAL DEFAULT 0,
    bearing REAL DEFAULT 0,
    accuracy REAL DEFAULT 0,
    battery INTEGER DEFAULT -1,
    is_charging INTEGER DEFAULT 0,
    address TEXT DEFAULT '',
    recorded_at TEXT NOT NULL,
    date_key TEXT NOT NULL,
    is_sample INTEGER DEFAULT 0
  );

  CREATE INDEX IF NOT EXISTS idx_locations_member_date
    ON locations (member_id, date_key, recorded_at);

  CREATE TABLE IF NOT EXISTS geocode_cache (
    grid_key TEXT PRIMARY KEY,
    address TEXT NOT NULL,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS saved_places (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    lat REAL NOT NULL,
    lng REAL NOT NULL,
    radius_m INTEGER NOT NULL DEFAULT 120,
    created_at TEXT NOT NULL
  );
`);

const DEFAULT_MEMBERS = [
  { id: 's26', name: 'My S26', role: 'child', device_model: 'Samsung Galaxy S26', color: '#2563EB' },
  { id: 'dad', name: 'Dad', role: 'parent', device_model: 'iPhone', color: '#059669' },
];

const upsertDefaultMember = db.prepare(`
  INSERT OR IGNORE INTO members (id, name, role, device_model, color)
  VALUES (?, ?, ?, ?, ?)
`);

for (const m of DEFAULT_MEMBERS) {
  upsertDefaultMember.run(m.id, m.name, m.role, m.device_model, m.color);
}

const insertLocationStmt = db.prepare(`
  INSERT INTO locations (
    member_id, lat, lng, speed, bearing, accuracy, battery, is_charging, address, recorded_at, date_key, is_sample
  ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
`);

const updateMemberLiveStmt = db.prepare(`
  INSERT INTO members (
    id, name, role, device_model, color,
    last_lat, last_lng, last_speed, last_bearing, last_accuracy,
    last_battery, is_charging, last_address, last_seen_at
  ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  ON CONFLICT(id) DO UPDATE SET
    device_model = CASE WHEN excluded.device_model != '' THEN excluded.device_model ELSE members.device_model END,
    last_lat = excluded.last_lat,
    last_lng = excluded.last_lng,
    last_speed = excluded.last_speed,
    last_bearing = excluded.last_bearing,
    last_accuracy = excluded.last_accuracy,
    last_battery = CASE WHEN excluded.last_battery >= 0 THEN excluded.last_battery ELSE members.last_battery END,
    is_charging = excluded.is_charging,
    last_address = CASE WHEN excluded.last_address != '' THEN excluded.last_address ELSE members.last_address END,
    last_seen_at = excluded.last_seen_at
`);

function toDateKey(isoString) {
  const d = isoString ? new Date(isoString) : new Date();
  if (Number.isNaN(d.getTime())) {
    return new Date().toISOString().slice(0, 10);
  }
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}`;
}

function recordLocation(payload) {
  const memberId = String(payload.memberId || 's26').toLowerCase().replace(/[^a-z0-9_-]/g, '');
  const lat = Number(payload.lat);
  const lng = Number(payload.lng);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) {
    throw new Error('Invalid coordinates');
  }

  const speed = Number.isFinite(Number(payload.speed)) ? Math.max(0, Number(payload.speed)) : 0;
  const bearing = Number.isFinite(Number(payload.bearing)) ? Number(payload.bearing) : 0;
  const accuracy = Number.isFinite(Number(payload.accuracy)) ? Number(payload.accuracy) : 0;
  const battery = Number.isFinite(Number(payload.battery)) ? Math.round(Number(payload.battery)) : -1;
  const isCharging = payload.isCharging ? 1 : 0;
  const address = typeof payload.address === 'string' ? payload.address.trim() : '';
  const recordedAt = payload.recordedAt ? new Date(payload.recordedAt).toISOString() : new Date().toISOString();
  const dateKey = payload.dateKey || toDateKey(recordedAt);
  const isSample = payload.isSample ? 1 : 0;

  const displayName = payload.name || (memberId === 's26' ? 'My S26' : memberId.charAt(0).toUpperCase() + memberId.slice(1));
  const role = payload.role || (memberId === 'mom' || memberId === 'dad' ? 'parent' : 'child');
  const deviceModel = payload.deviceModel || '';
  const color = payload.color || '#7C3AED';

  insertLocationStmt.run(
    memberId, lat, lng, speed, bearing, accuracy, battery, isCharging, address, recordedAt, dateKey, isSample
  );

  updateMemberLiveStmt.run(
    memberId, displayName, role, deviceModel, color,
    lat, lng, speed, bearing, accuracy, battery, isCharging, address, recordedAt
  );

  return getMemberById(memberId);
}

function getMembers() {
  return db.prepare(`
    SELECT * FROM members
    WHERE last_lat IS NOT NULL AND last_lng IS NOT NULL
    ORDER BY CASE role WHEN 'child' THEN 0 ELSE 1 END, name ASC
  `).all();
}

function getMemberById(id) {
  return db.prepare(`SELECT * FROM members WHERE id = ?`).get(id);
}

function getLocationsByMemberAndDate(memberId, dateKey) {
  return db.prepare(`
    SELECT id, member_id, lat, lng, speed, bearing, accuracy, battery, is_charging, address, recorded_at, date_key, is_sample
    FROM locations
    WHERE member_id = ? AND date_key = ? AND is_sample = 0
    ORDER BY recorded_at ASC, id ASC
  `).all(memberId, dateKey);
}

function getAvailableDates(memberId) {
  return db.prepare(`
    SELECT date_key, COUNT(*) AS point_count
    FROM locations
    WHERE member_id = ? AND is_sample = 0
    GROUP BY date_key
    ORDER BY date_key DESC
    LIMIT 60
  `).all(memberId);
}

function getCachedGeocode(lat, lng) {
  const gridKey = `${lat.toFixed(4)},${lng.toFixed(4)}`;
  const row = db.prepare(`SELECT address, created_at FROM geocode_cache WHERE grid_key = ?`).get(gridKey);
  if (!row) return null;
  const ageDays = (Date.now() - new Date(row.created_at).getTime()) / (1000 * 60 * 60 * 24);
  if (ageDays > 29) {
    db.prepare(`DELETE FROM geocode_cache WHERE grid_key = ?`).run(gridKey);
    return null;
  }
  return row.address;
}

function setCachedGeocode(lat, lng, address) {
  const gridKey = `${lat.toFixed(4)},${lng.toFixed(4)}`;
  db.prepare(`
    INSERT OR REPLACE INTO geocode_cache (grid_key, address, created_at)
    VALUES (?, ?, ?)
  `).run(gridKey, address, new Date().toISOString());
}

function clearSampleData() {
  db.prepare(`DELETE FROM locations WHERE is_sample = 1`).run();
  // Reset any member whose only locations were sample data
  db.prepare(`
    UPDATE members
    SET last_lat = NULL, last_lng = NULL, last_speed = 0, last_bearing = 0,
        last_accuracy = 0, last_battery = -1, is_charging = 0, last_address = '', last_seen_at = NULL
    WHERE id NOT IN (SELECT DISTINCT member_id FROM locations WHERE is_sample = 0)
  `).run();
}

function hasAnyLocations() {
  const row = db.prepare(`SELECT COUNT(*) AS cnt FROM locations`).get();
  return row && row.cnt > 0;
}

function haversineM(lat1, lon1, lat2, lon2) {
  const R = 6371000;
  const toRad = (d) => (d * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function getSavedPlaces() {
  return db.prepare(`SELECT * FROM saved_places ORDER BY name ASC, id ASC`).all();
}

function addSavedPlace({ name, lat, lng, radius_m = 120 }) {
  const cleanName = String(name || '').trim();
  if (!cleanName || !Number.isFinite(Number(lat)) || !Number.isFinite(Number(lng))) {
    throw new Error('Valid name, lat, and lng required');
  }
  const radius = Math.max(30, Math.min(2000, Number(radius_m) || 120));
  const res = db.prepare(`
    INSERT INTO saved_places (name, lat, lng, radius_m, created_at)
    VALUES (?, ?, ?, ?, ?)
  `).run(cleanName, Number(lat), Number(lng), radius, new Date().toISOString());
  return db.prepare(`SELECT * FROM saved_places WHERE id = ?`).get(res.lastInsertRowid);
}

function deleteSavedPlace(id) {
  db.prepare(`DELETE FROM saved_places WHERE id = ?`).run(Number(id));
}

function matchSavedPlace(lat, lng, places = null) {
  const list = places || getSavedPlaces();
  let best = null;
  let bestDist = Infinity;
  for (const p of list) {
    const d = haversineM(lat, lng, p.lat, p.lng);
    if (d <= (p.radius_m || 120) && d < bestDist) {
      best = p;
      bestDist = d;
    }
  }
  return best;
}

module.exports = {
  db,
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
};
