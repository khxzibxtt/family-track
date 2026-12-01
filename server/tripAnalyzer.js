/**
 * Analyzes raw 1-second GPS points for a given day into:
 * - Stops (places where the device stayed within ~50m for >= 2 minutes)
 * - Trips (moving segments between stops with polylines, distance, speed, travel mode)
 * - Daily summary metrics & structured journey diagram nodes/edges
 */

function haversineMeters(lat1, lon1, lat2, lon2) {
  const R = 6371000;
  const toRad = (deg) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function inferTravelMode(avgSpeedKmh, maxSpeedKmh) {
  if (maxSpeedKmh < 7 && avgSpeedKmh < 6) return 'Walking';
  if (maxSpeedKmh < 24 && avgSpeedKmh < 18) return 'Cycling';
  return 'Driving';
}

function downsamplePoints(points, maxPoints = 900) {
  if (points.length <= maxPoints) return points;
  const step = Math.ceil(points.length / maxPoints);
  const sampled = [];
  for (let i = 0; i < points.length; i += step) {
    sampled.push(points[i]);
  }
  const last = points[points.length - 1];
  if (sampled[sampled.length - 1] !== last) sampled.push(last);
  return sampled;
}

function findMatchedPlace(lat, lng, savedPlaces) {
  let best = null;
  let bestDist = Infinity;
  for (const p of savedPlaces || []) {
    const d = haversineMeters(lat, lng, p.lat, p.lng);
    if (d <= (p.radius_m || 120) && d < bestDist) {
      best = p;
      bestDist = d;
    }
  }
  return best;
}

function analyzeDay(points, savedPlaces = []) {
  if (!points || points.length === 0) {
    return {
      summary: {
        totalDistanceKm: 0,
        movingMinutes: 0,
        stoppedMinutes: 0,
        placesVisited: 0,
        tripCount: 0,
        maxSpeedKmh: 0,
        pointCount: 0,
      },
      stops: [],
      trips: [],
      diagram: [],
      placeBreakdown: [],
      fullTrail: [],
      currentStay: null,
      replayPoints: [],
    };
  }

  const STOP_RADIUS_M = 60;
  const MIN_STOP_SECONDS = 60;

  // Segment points into candidate stationary clusters vs moving runs
  const segments = [];
  let cluster = [points[0]];
  let anchorLat = points[0].lat;
  let anchorLng = points[0].lng;

  for (let i = 1; i < points.length; i++) {
    const pt = points[i];
    const dist = haversineMeters(anchorLat, anchorLng, pt.lat, pt.lng);
    const speedKmh = (pt.speed || 0) * 3.6;

    if (dist <= STOP_RADIUS_M && speedKmh < 8) {
      cluster.push(pt);
    } else {
      segments.push(cluster);
      cluster = [pt];
      anchorLat = pt.lat;
      anchorLng = pt.lng;
    }
  }
  if (cluster.length > 0) segments.push(cluster);

  // Merge tiny clusters into trips, keep genuine stops
  const rawNodes = [];
  let movingBuffer = [];

  const flushMoving = () => {
    if (movingBuffer.length > 0) {
      rawNodes.push({ type: 'trip', points: movingBuffer });
      movingBuffer = [];
    }
  };

  for (const seg of segments) {
    const startMs = new Date(seg[0].recorded_at).getTime();
    const endMs = new Date(seg[seg.length - 1].recorded_at).getTime();
    const durationSec = (endMs - startMs) / 1000;

    if (durationSec >= MIN_STOP_SECONDS || segments.length === 1) {
      flushMoving();
      rawNodes.push({ type: 'stop', points: seg });
    } else {
      movingBuffer.push(...seg);
    }
  }
  flushMoving();

  // Build final stops, trips, and unified diagram sequence
  const stops = [];
  const trips = [];
  const diagram = [];

  let totalDistanceM = 0;
  let totalMovingSec = 0;
  let totalStoppedSec = 0;
  let globalMaxSpeedKmh = 0;

  rawNodes.forEach((node, idx) => {
    const pts = node.points;
    const startIso = pts[0].recorded_at;
    const endIso = pts[pts.length - 1].recorded_at;
    const durationSec = Math.max(1, Math.round((new Date(endIso) - new Date(startIso)) / 1000));

    if (node.type === 'stop') {
      const avgLat = pts.reduce((s, p) => s + p.lat, 0) / pts.length;
      const avgLng = pts.reduce((s, p) => s + p.lng, 0) / pts.length;
      const matched = findMatchedPlace(avgLat, avgLng, savedPlaces);
      const named = pts.find((p) => p.address && p.address.trim().length > 0);
      const label = matched ? matched.name : (named ? named.address : `Place ${stops.length + 1}`);
      const batteryStart = pts[0].battery;
      const batteryEnd = pts[pts.length - 1].battery;

      const stopObj = {
        id: `stop-${stops.length + 1}`,
        order: stops.length + 1,
        lat: avgLat,
        lng: avgLng,
        label,
        arrivedAt: startIso,
        departedAt: endIso,
        durationMinutes: Math.max(1, Math.round(durationSec / 60)),
        batteryStart,
        batteryEnd,
      };
      stops.push(stopObj);
      totalStoppedSec += durationSec;
      diagram.push({ kind: 'stop', ...stopObj });
    } else {
      let distM = 0;
      let maxSpeedMs = 0;
      for (let i = 1; i < pts.length; i++) {
        distM += haversineMeters(pts[i - 1].lat, pts[i - 1].lng, pts[i].lat, pts[i].lng);
        if ((pts[i].speed || 0) > maxSpeedMs) maxSpeedMs = pts[i].speed || 0;
      }
      const avgSpeedKmh = durationSec > 0 ? (distM / 1000) / (durationSec / 3600) : 0;
      const maxSpeedKmh = Math.max(avgSpeedKmh, maxSpeedMs * 3.6);
      if (maxSpeedKmh > globalMaxSpeedKmh) globalMaxSpeedKmh = maxSpeedKmh;

      const mode = inferTravelMode(avgSpeedKmh, maxSpeedKmh);
      const pathPts = downsamplePoints(pts, 350).map((p) => ({
        lat: p.lat,
        lng: p.lng,
        t: p.recorded_at,
        speedKmh: Math.round((p.speed || 0) * 3.6),
      }));

      const tripObj = {
        id: `trip-${trips.length + 1}`,
        order: trips.length + 1,
        mode,
        startedAt: startIso,
        endedAt: endIso,
        durationMinutes: Math.max(1, Math.round(durationSec / 60)),
        distanceKm: Number((distM / 1000).toFixed(2)),
        avgSpeedKmh: Math.round(avgSpeedKmh),
        maxSpeedKmh: Math.round(maxSpeedKmh),
        fromLabel: stops.length > 0 ? stops[stops.length - 1].label : 'Start',
        toLabel: '',
        path: pathPts,
      };
      trips.push(tripObj);
      totalDistanceM += distM;
      totalMovingSec += durationSec;
      diagram.push({ kind: 'trip', ...tripObj, diagramIndex: idx });
    }
  });

  // Backfill toLabel on trips from the next stop in diagram
  for (let i = 0; i < diagram.length; i++) {
    if (diagram[i].kind === 'trip') {
      const nextStop = diagram[i + 1];
      const label = nextStop && nextStop.kind === 'stop' ? nextStop.label : 'Current Location';
      diagram[i].toLabel = label;
      const matchTrip = trips.find((t) => t.id === diagram[i].id);
      if (matchTrip) matchTrip.toLabel = label;
    }
  }

  const replayPoints = downsamplePoints(points, 1200).map((p) => ({
    lat: p.lat,
    lng: p.lng,
    speedKmh: Math.round((p.speed || 0) * 3.6),
    battery: p.battery,
    address: p.address || '',
    recordedAt: p.recorded_at,
  }));

  // Aggregate time spent per place for dashboard breakdown
  const placeMap = new Map();
  for (const s of stops) {
    const key = s.label || 'Unknown Place';
    const prev = placeMap.get(key) || { label: key, minutes: 0, visits: 0, lat: s.lat, lng: s.lng };
    prev.minutes += s.durationMinutes;
    prev.visits += 1;
    placeMap.set(key, prev);
  }
  const totalStopMin = Array.from(placeMap.values()).reduce((sum, p) => sum + p.minutes, 0) || 1;
  const placeBreakdown = Array.from(placeMap.values())
    .sort((a, b) => b.minutes - a.minutes)
    .map((p) => ({
      ...p,
      percent: Math.round((p.minutes / totalStopMin) * 100),
    }));

  const fullTrail = downsamplePoints(points, 1500).map((p) => [p.lat, p.lng]);
  const lastNode = diagram[diagram.length - 1];
  const currentStay = lastNode && lastNode.kind === 'stop'
    ? { label: lastNode.label, minutes: lastNode.durationMinutes, since: lastNode.arrivedAt }
    : null;

  return {
    summary: {
      totalDistanceKm: Number((totalDistanceM / 1000).toFixed(2)),
      movingMinutes: Math.round(totalMovingSec / 60),
      stoppedMinutes: Math.round(totalStoppedSec / 60),
      placesVisited: stops.length,
      tripCount: trips.length,
      maxSpeedKmh: Math.round(globalMaxSpeedKmh),
      pointCount: points.length,
    },
    stops,
    trips,
    diagram,
    placeBreakdown,
    fullTrail,
    currentStay,
    replayPoints,
  };
}

module.exports = { analyzeDay, haversineMeters };
