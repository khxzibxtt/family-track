const { recordLocation, toDateKey } = require('./db');

/**
 * Generates realistic sample daily journeys for My S26, Mom, and Dad
 * so the user can immediately preview live tracking, Google Maps polyline
 * drawings, and the full journey diagram before connecting their S26 APK.
 */
function interpolateSegment(start, end, steps, startTimeMs, stepSec, speedMs, batteryStart, batteryEnd, address) {
  const rows = [];
  for (let i = 0; i < steps; i++) {
    const t = steps === 1 ? 0 : i / (steps - 1);
    const lat = start.lat + (end.lat - start.lat) * t + (speedMs > 0 ? Math.sin(t * Math.PI * 3) * 0.00025 : 0);
    const lng = start.lng + (end.lng - start.lng) * t + (speedMs > 0 ? Math.cos(t * Math.PI * 2) * 0.00025 : 0);
    const battery = Math.round(batteryStart + (batteryEnd - batteryStart) * t);
    const recordedAt = new Date(startTimeMs + i * stepSec * 1000).toISOString();
    rows.push({ lat, lng, speed: speedMs, battery, address, recordedAt });
  }
  return rows;
}

function seedSampleDay(targetDateKey) {
  const dateKey = targetDateKey || toDateKey();
  const baseMs = new Date(`${dateKey}T08:15:00.000Z`).getTime();

  const home = { lat: 23.5880, lng: 58.3829, name: 'Al Khuwair Home' };
  const campus = { lat: 23.5919, lng: 58.1725, name: 'University Campus' };
  const mall = { lat: 23.6004, lng: 58.2455, name: 'City Centre Mall' };
  const corniche = { lat: 23.6215, lng: 58.5678, name: 'Mutrah Corniche' };

  const timeline = [
    // Morning at home (40 min)
    ...interpolateSegment(home, home, 12, baseMs, 200, 0, 96, 95, home.name),
    // Drive to campus (22 min)
    ...interpolateSegment(home, campus, 66, baseMs + 40 * 60000, 20, 15.5, 95, 91, 'Sultan Qaboos St'),
    // Stay at campus (2h 10m)
    ...interpolateSegment(campus, campus, 20, baseMs + 65 * 60000, 390, 0, 91, 82, campus.name),
    // Drive to mall (15 min)
    ...interpolateSegment(campus, mall, 45, baseMs + 195 * 60000, 20, 11.2, 82, 79, 'Al Mawaleh Rd'),
    // Walk & lunch at mall (55 min)
    ...interpolateSegment(mall, mall, 15, baseMs + 212 * 60000, 220, 0, 79, 73, mall.name),
    // Drive to Corniche (28 min)
    ...interpolateSegment(mall, corniche, 70, baseMs + 270 * 60000, 24, 16.8, 73, 68, 'Darsait Coastal Rd'),
    // Walk at Corniche (35 min)
    ...interpolateSegment(corniche, corniche, 12, baseMs + 300 * 60000, 175, 0, 68, 64, corniche.name),
    // Drive back home (25 min)
    ...interpolateSegment(corniche, home, 65, baseMs + 340 * 60000, 23, 14.4, 64, 59, 'Al Khuwair Way'),
    // Evening at home
    ...interpolateSegment(home, home, 8, baseMs + 368 * 60000, 180, 0, 59, 58, home.name),
  ];

  for (const pt of timeline) {
    recordLocation({
      memberId: 's26',
      name: 'My S26',
      role: 'child',
      deviceModel: 'Samsung Galaxy S26',
      color: '#2563EB',
      lat: pt.lat,
      lng: pt.lng,
      speed: pt.speed,
      accuracy: 6,
      battery: pt.battery,
      isCharging: false,
      address: pt.address,
      recordedAt: pt.recordedAt,
      dateKey,
      isSample: true,
    });
  }

  // Dad's live position
  recordLocation({
    memberId: 'dad',
    name: 'Dad',
    role: 'parent',
    deviceModel: 'iPhone',
    color: '#059669',
    lat: 23.6051,
    lng: 58.4310,
    speed: 12.2,
    accuracy: 10,
    battery: 71,
    isCharging: false,
    address: 'Al Qurum Park Rd',
    recordedAt: new Date().toISOString(),
    dateKey: toDateKey(),
    isSample: true,
  });
}

module.exports = { seedSampleDay };
