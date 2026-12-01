(() => {
  const params = new URLSearchParams(window.location.search);
  const viewMode = params.get('view') === 'me' ? 'me' : 'dad';

  const state = {
    viewMode,
    familyCode: localStorage.getItem('ft_family_code') || 'S26FAMILY',
    members: new Map(),
    selectedMemberId: 's26',
    today: new Date().toISOString().slice(0, 10),
    selectedDate: new Date().toISOString().slice(0, 10),
    historyData: null,
    ws: null,
    map: null,
    tileLayer: null,
    isSatellite: false,
    liveMarkers: new Map(),
    historyLayerGroup: null,
    replayMarker: null,
    replayPlaying: false,
    replayIndex: 0,
    replaySpeed: 2,
    replayTimer: null,
    browserShareWatchId: null,
    browserShareTimer: null,
    latestBrowserPos: null,
    simTimer: null,
    simStep: 0,
  };

  document.getElementById('btn-replay-toggle').innerHTML = window.ICONS.play;

  const membersListEl = document.getElementById('members-list');
  const diagramContainer = document.getElementById('diagram-container');
  const breakdownListEl = document.getElementById('breakdown-list');
  const dateInput = document.getElementById('history-date-input');
  const dateChipsEl = document.getElementById('date-chips');
  const historyMemberSelect = document.getElementById('history-member-select');

  if (state.viewMode === 'dad') {
    document.getElementById('brand-title').textContent = 'My S26 Live';
    historyMemberSelect.innerHTML = '<option value="s26">My S26</option>';
  } else {
    document.getElementById('brand-title').textContent = 'FamilyTrack · S26 & Dad';
    document.getElementById('dad-share-card').style.display = 'none';
  }

  function isMemberVisible(memberId) {
    if (state.viewMode === 'dad') return memberId === 's26';
    return memberId === 's26' || memberId === 'dad';
  }

  function formatTime(iso) {
    if (!iso) return '--:--';
    return new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  }

  function formatDuration(mins) {
    const m = Math.round(mins || 0);
    if (m < 60) return `${m}m`;
    const h = Math.floor(m / 60);
    const rem = m % 60;
    return rem > 0 ? `${h}h ${rem}m` : `${h}h`;
  }

  function formatAgo(iso) {
    if (!iso) return 'Offline';
    const sec = Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 1000));
    if (sec < 5) return 'Live now';
    if (sec < 60) return `${sec}s ago`;
    const min = Math.floor(sec / 60);
    if (min < 60) return `${min}m ago`;
    return `${Math.floor(min / 60)}h ago`;
  }

  function formatActivity(m) {
    const kmh = Math.round((m.last_speed || 0) * 3.6);
    if (kmh >= 20) return `Driving · ${kmh} km/h`;
    if (kmh >= 3) return `Moving · ${kmh} km/h`;
    return 'Stationary';
  }

  function renderMembersList() {
    const members = Array.from(state.members.values()).filter((m) => isMemberVisible(m.id));
    membersListEl.innerHTML = '';

    for (const m of members) {
      const card = document.createElement('div');
      card.className = `member-card ${m.id === state.selectedMemberId ? 'selected' : ''}`;
      const initial = (m.name || m.id).charAt(0).toUpperCase();
      const batteryText = m.last_battery >= 0 ? `${m.last_battery}%${m.is_charging ? ' ⚡' : ''}` : '—';
      const place = m.last_address || (m.last_lat ? 'Location active' : 'Waiting for signal');

      card.innerHTML = `
        <div class="avatar-circle" style="background:${m.color || '#2563EB'}">${initial}</div>
        <div class="member-info">
          <div class="member-top">
            <span class="member-name">${m.name}</span>
            <span class="status-chip">${formatAgo(m.last_seen_at)}</span>
          </div>
          <div class="member-place">${place}</div>
          <div class="member-meta">
            <span>${formatActivity(m)}</span>
            <span>·</span>
            <span style="display:inline-flex;align-items:center;gap:4px;">${window.ICONS.battery} ${batteryText}</span>
          </div>
        </div>
      `;

      card.addEventListener('click', () => {
        state.selectedMemberId = m.id;
        historyMemberSelect.value = m.id;
        renderMembersList();
        focusMemberOnMap(m);
        loadAvailableDates(m.id);
        loadHistory(m.id, state.selectedDate);
      });

      membersListEl.appendChild(card);
    }
  }

  setInterval(renderMembersList, 1000);

  // Esri World Street Map / Satellite (Zero API Key, works reliably in mobile WebViews)
  const STREET_URL = 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Street_Map/MapServer/tile/{z}/{y}/{x}';
  const SAT_URL = 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}';

  function initMap() {
    state.map = L.map('map', {
      zoomControl: true,
      attributionControl: true,
    }).setView([23.5880, 58.3829], 13);

    state.tileLayer = L.tileLayer(STREET_URL, {
      maxZoom: 19,
      attribution: '&copy; Esri &amp; OpenStreetMap',
    }).addTo(state.map);

    state.historyLayerGroup = L.layerGroup().addTo(state.map);

    for (const m of state.members.values()) {
      if (isMemberVisible(m.id)) updateLiveMarker(m);
    }
  }

  document.getElementById('btn-map-style').addEventListener('click', (e) => {
    state.isSatellite = !state.isSatellite;
    e.target.textContent = state.isSatellite ? 'Street' : 'Satellite';
    if (state.tileLayer) {
      state.tileLayer.setUrl(state.isSatellite ? SAT_URL : STREET_URL);
    }
  });

  document.getElementById('btn-expand-map').addEventListener('click', (e) => {
    const mapBox = document.getElementById('map');
    const expanded = mapBox.classList.toggle('fullscreen');
    e.target.textContent = expanded ? 'Shrink' : 'Expand';
    setTimeout(() => state.map && state.map.invalidateSize(), 220);
  });

  document.getElementById('btn-fit-trail').addEventListener('click', () => {
    if (state.historyData) drawHistoryOnMap(state.historyData);
  });

  function createMemberPinHtml(m) {
    const initial = (m.name || m.id).charAt(0).toUpperCase();
    const kmh = Math.round((m.last_speed || 0) * 3.6);
    const badge = kmh >= 3 ? ` · ${kmh} km/h` : '';
    const color = m.color || '#2563EB';
    return `
      <div class="map-avatar-pin" style="--pin-color:${color}">
        <div class="pin-bubble">
          <div class="pin-circle">${initial}</div>
          <span>${m.name}${badge}</span>
        </div>
        <div class="pin-stem"></div>
      </div>
    `;
  }

  function updateLiveMarker(m) {
    if (!state.map || !isMemberVisible(m.id)) return;
    if (typeof m.last_lat !== 'number' || typeof m.last_lng !== 'number') return;

    const icon = L.divIcon({
      className: '',
      html: createMemberPinHtml(m),
      iconSize: [120, 44],
      iconAnchor: [60, 44],
    });

    let marker = state.liveMarkers.get(m.id);
    if (!marker) {
      marker = L.marker([m.last_lat, m.last_lng], { icon }).addTo(state.map);
      state.liveMarkers.set(m.id, marker);
    } else {
      marker.setLatLng([m.last_lat, m.last_lng]);
      marker.setIcon(icon);
    }
  }

  function focusMemberOnMap(m) {
    if (!state.map || typeof m.last_lat !== 'number') return;
    state.map.setView([m.last_lat, m.last_lng], Math.max(state.map.getZoom(), 15), { animate: true });
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  // History, Trail Drawings & Dashboard Breakdown
  async function loadAvailableDates(memberId) {
    const res = await fetch(`/api/history/${encodeURIComponent(memberId)}/dates`);
    const data = await res.json();
    const dates = data.dates || [];

    if (!dateInput.value) dateInput.value = state.selectedDate;
    dateChipsEl.innerHTML = '';

    const quickDates = new Set([state.today]);
    dates.forEach((d) => quickDates.add(d.date_key));

    for (const dk of Array.from(quickDates).slice(0, 7)) {
      const btn = document.createElement('button');
      btn.className = `date-chip ${dk === state.selectedDate ? 'active' : ''}`;
      btn.textContent = dk === state.today ? 'Today' : dk;
      btn.addEventListener('click', () => {
        state.selectedDate = dk;
        dateInput.value = dk;
        loadHistory(memberId, dk);
        dateChipsEl.querySelectorAll('.date-chip').forEach((c) => c.classList.toggle('active', c === btn));
      });
      dateChipsEl.appendChild(btn);
    }
  }

  dateInput.addEventListener('change', () => {
    if (!dateInput.value) return;
    state.selectedDate = dateInput.value;
    loadHistory(historyMemberSelect.value, state.selectedDate);
  });

  historyMemberSelect.addEventListener('change', () => {
    state.selectedMemberId = historyMemberSelect.value;
    renderMembersList();
    loadAvailableDates(historyMemberSelect.value);
    loadHistory(historyMemberSelect.value, state.selectedDate);
  });

  async function loadHistory(memberId, dateKey) {
    stopReplay();
    const res = await fetch(`/api/history/${encodeURIComponent(memberId)}?date=${encodeURIComponent(dateKey)}`);
    const data = await res.json();
    state.historyData = data;

    document.getElementById('stat-dist').textContent = `${data.summary.totalDistanceKm} km`;
    document.getElementById('stat-moving').textContent = formatDuration(data.summary.movingMinutes);
    document.getElementById('stat-stopped').textContent = formatDuration(data.summary.stoppedMinutes);
    document.getElementById('stat-speed').textContent = `${data.summary.maxSpeedKmh}`;

    renderBreakdown(data.placeBreakdown || []);
    renderDiagram(data);
    drawHistoryOnMap(data);
    setupReplay(data.replayPoints || []);
  }

  function renderBreakdown(items) {
    breakdownListEl.innerHTML = '';
    if (items.length === 0) {
      breakdownListEl.innerHTML = '<div class="hint-text">No stops recorded for this date yet.</div>';
      return;
    }

    for (const item of items) {
      const row = document.createElement('div');
      row.className = 'breakdown-item';
      row.innerHTML = `
        <div class="breakdown-top">
          <span>${item.label}</span>
          <span>${formatDuration(item.minutes)} (${item.percent}%)</span>
        </div>
        <div class="breakdown-bar-bg">
          <div class="breakdown-bar-fill" style="width:${Math.max(4, item.percent)}%;"></div>
        </div>
      `;
      row.addEventListener('click', () => {
        if (state.map) state.map.setView([item.lat, item.lng], 16, { animate: true });
        window.scrollTo({ top: 0, behavior: 'smooth' });
      });
      breakdownListEl.appendChild(row);
    }
  }

  function renderDiagram(data) {
    diagramContainer.innerHTML = '';
    const items = data.diagram || [];

    if (items.length === 0) {
      diagramContainer.innerHTML = '<div class="hint-text">No trips recorded for this date yet.</div>';
      return;
    }

    items.forEach((item, index) => {
      const isLast = index === items.length - 1;
      if (item.kind === 'stop') {
        const row = document.createElement('div');
        row.className = 'diagram-stop';
        row.innerHTML = `
          <div class="diagram-rail">
            <div class="stop-node">${item.order}</div>
            ${!isLast ? '<div class="rail-line"></div>' : ''}
          </div>
          <div class="stop-card">
            <div class="stop-title">${item.label}</div>
            <div class="stop-time">${formatTime(item.arrivedAt)} – ${formatTime(item.departedAt)} · Stayed ${formatDuration(item.durationMinutes)}</div>
          </div>
        `;
        row.addEventListener('click', () => {
          if (state.map) state.map.setView([item.lat, item.lng], 16, { animate: true });
          window.scrollTo({ top: 0, behavior: 'smooth' });
        });
        diagramContainer.appendChild(row);
      } else {
        const isWalk = item.mode === 'Walking';
        const row = document.createElement('div');
        row.className = 'diagram-trip';
        row.innerHTML = `
          <div class="diagram-rail">
            <div class="rail-line ${isWalk ? 'walking' : 'driving'}"></div>
          </div>
          <div class="trip-pill ${isWalk ? 'walking' : ''}">
            <div class="trip-left">
              ${isWalk ? window.ICONS.footprints : window.ICONS.car}
              <span>${item.mode} · ${item.distanceKm} km</span>
            </div>
            <span>${formatDuration(item.durationMinutes)} · max ${item.maxSpeedKmh} km/h</span>
          </div>
        `;
        row.addEventListener('click', () => {
          focusTripOnMap(item);
          window.scrollTo({ top: 0, behavior: 'smooth' });
        });
        diagramContainer.appendChild(row);
      }
    });
  }

  function clearHistoryDrawings() {
    if (state.historyLayerGroup) state.historyLayerGroup.clearLayers();
    if (state.replayMarker && state.map) {
      state.map.removeLayer(state.replayMarker);
      state.replayMarker = null;
    }
  }

  function bearingDeg(a, b) {
    return (Math.atan2(b.lng - a.lng, b.lat - a.lat) * 180) / Math.PI;
  }

  function drawHistoryOnMap(data) {
    clearHistoryDrawings();
    if (!state.map || !state.historyLayerGroup) return;

    const allPts = [];

    for (const trip of data.trips || []) {
      if (!trip.path || trip.path.length < 2) continue;
      const color = trip.mode === 'Walking' ? '#059669' : trip.mode === 'Cycling' ? '#D97706' : '#2563EB';
      const latLngs = trip.path.map((p) => {
        allPts.push([p.lat, p.lng]);
        return [p.lat, p.lng];
      });

      L.polyline(latLngs, { color, weight: 5, opacity: 0.9, lineJoin: 'round' }).addTo(state.historyLayerGroup);

      const step = Math.max(8, Math.floor(trip.path.length / 4));
      for (let i = step; i < trip.path.length - 1; i += step) {
        const a = trip.path[i];
        const b = trip.path[i + 1];
        const arrowIcon = L.divIcon({
          className: '',
          html: `<div style="transform:rotate(${bearingDeg(a, b)}deg);color:${color};font-size:15px;font-weight:900;text-shadow:0 0 3px #fff;">▲</div>`,
          iconSize: [16, 16],
          iconAnchor: [8, 8],
        });
        L.marker([a.lat, a.lng], { icon: arrowIcon, interactive: false }).addTo(state.historyLayerGroup);
      }
    }

    for (const stop of data.stops || []) {
      allPts.push([stop.lat, stop.lng]);
      const stopIcon = L.divIcon({
        className: '',
        html: `<div class="stop-pin-badge">${stop.order}</div>`,
        iconSize: [26, 26],
        iconAnchor: [13, 13],
      });
      L.marker([stop.lat, stop.lng], { icon: stopIcon })
        .bindPopup(`<b>${stop.label}</b><br>${formatTime(stop.arrivedAt)} – ${formatTime(stop.departedAt)}`)
        .addTo(state.historyLayerGroup);
    }

    if (allPts.length > 1) {
      state.map.fitBounds(L.latLngBounds(allPts), { padding: [30, 30] });
    } else if (allPts.length === 1) {
      state.map.setView(allPts[0], 15);
    }
  }

  function focusTripOnMap(trip) {
    if (!state.map || !trip.path || trip.path.length === 0) return;
    const pts = trip.path.map((p) => [p.lat, p.lng]);
    state.map.fitBounds(L.latLngBounds(pts), { padding: [30, 30] });
  }

  // Trail Replay
  const replayBox = document.getElementById('replay-box');
  const replaySlider = document.getElementById('replay-slider');
  const replayToggle = document.getElementById('btn-replay-toggle');
  const replaySpeedBtn = document.getElementById('btn-replay-speed');

  function setupReplay(points) {
    if (!points || points.length < 2) {
      replayBox.style.display = 'none';
      return;
    }
    replayBox.style.display = 'flex';
    state.replayIndex = 0;
    replaySlider.max = String(points.length - 1);
    replaySlider.value = '0';
    updateReplayFrame(0);
  }

  function updateReplayFrame(idx) {
    const pts = (state.historyData && state.historyData.replayPoints) || [];
    const pt = pts[idx];
    if (!pt) return;

    document.getElementById('replay-time-lbl').textContent = formatTime(pt.recordedAt);
    document.getElementById('replay-place-lbl').textContent = pt.address || 'Moving';
    document.getElementById('replay-speed-lbl').textContent = `${pt.speedKmh} km/h`;

    if (state.map) {
      if (!state.replayMarker) {
        const dotIcon = L.divIcon({
          className: '',
          html: '<div style="width:18px;height:18px;border-radius:50%;background:#2563EB;border:3px solid #fff;box-shadow:0 2px 8px rgba(0,0,0,0.35);"></div>',
          iconSize: [18, 18],
          iconAnchor: [9, 9],
        });
        state.replayMarker = L.marker([pt.lat, pt.lng], { icon: dotIcon }).addTo(state.map);
      } else {
        state.replayMarker.setLatLng([pt.lat, pt.lng]);
      }
    }
  }

  function stopReplay() {
    state.replayPlaying = false;
    clearInterval(state.replayTimer);
    replayToggle.innerHTML = window.ICONS.play;
  }

  replayToggle.addEventListener('click', () => {
    const pts = (state.historyData && state.historyData.replayPoints) || [];
    if (pts.length < 2) return;
    if (state.replayPlaying) {
      stopReplay();
      return;
    }
    state.replayPlaying = true;
    replayToggle.innerHTML = window.ICONS.pause;
    state.replayTimer = setInterval(() => {
      state.replayIndex = (state.replayIndex + 1) % pts.length;
      replaySlider.value = String(state.replayIndex);
      updateReplayFrame(state.replayIndex);
    }, Math.max(40, 300 / state.replaySpeed));
  });

  replaySlider.addEventListener('input', () => {
    state.replayIndex = Number(replaySlider.value);
    updateReplayFrame(state.replayIndex);
  });

  const speeds = [1, 2, 5, 10];
  replaySpeedBtn.addEventListener('click', () => {
    state.replaySpeed = speeds[(speeds.indexOf(state.replaySpeed) + 1) % speeds.length];
    replaySpeedBtn.textContent = `${state.replaySpeed}x`;
  });

  // WebSocket 1s Live Stream
  function connectWebSocket() {
    const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    const ws = new WebSocket(`${proto}//${location.host}/ws`);
    state.ws = ws;

    ws.onmessage = (event) => {
      try {
        const msg = JSON.parse(event.data);
        if (msg.type === 'init' && Array.isArray(msg.members)) {
          msg.members.forEach((m) => {
            if (isMemberVisible(m.id)) {
              state.members.set(m.id, m);
              updateLiveMarker(m);
            }
          });
          renderMembersList();
        } else if (msg.type === 'location_update' && msg.member) {
          if (isMemberVisible(msg.member.id)) {
            state.members.set(msg.member.id, msg.member);
            updateLiveMarker(msg.member);
            renderMembersList();
          }
        }
      } catch {}
    };

    ws.onclose = () => setTimeout(connectWebSocket, 1500);
  }

  // Dad Browser Share
  const shareBtn = document.getElementById('btn-browser-share');
  shareBtn.addEventListener('click', () => {
    if (state.browserShareTimer) {
      clearInterval(state.browserShareTimer);
      state.browserShareTimer = null;
      if (state.browserShareWatchId !== null) {
        navigator.geolocation.clearWatch(state.browserShareWatchId);
        state.browserShareWatchId = null;
      }
      shareBtn.textContent = 'Start';
      return;
    }

    if (!navigator.geolocation) return alert('Geolocation not supported.');
    shareBtn.textContent = 'Sharing...';
    state.browserShareWatchId = navigator.geolocation.watchPosition(
      (pos) => { state.latestBrowserPos = pos; },
      () => {},
      { enableHighAccuracy: true, maximumAge: 1000, timeout: 5000 }
    );

    state.browserShareTimer = setInterval(() => {
      if (!state.latestBrowserPos || !state.ws || state.ws.readyState !== 1) return;
      const c = state.latestBrowserPos.coords;
      state.ws.send(JSON.stringify({
        type: 'ping_location',
        familyCode: state.familyCode,
        memberId: 'dad',
        name: 'Dad',
        role: 'parent',
        deviceModel: 'iPhone',
        color: '#059669',
        lat: c.latitude,
        lng: c.longitude,
        speed: c.speed || 0,
        bearing: c.heading || 0,
        accuracy: c.accuracy || 0,
        recordedAt: new Date().toISOString(),
      }));
    }, 1000);
  });

  // Simulation & Sample Data
  const simBtn = document.getElementById('btn-sim-live');
  simBtn.addEventListener('click', () => {
    if (state.simTimer) {
      clearInterval(state.simTimer);
      state.simTimer = null;
      simBtn.textContent = 'Simulate Live S26';
      return;
    }
    simBtn.textContent = 'Stop Simulation';
    state.simTimer = setInterval(() => {
      if (!state.ws || state.ws.readyState !== 1) return;
      state.simStep += 1;
      const angle = state.simStep * 0.04;
      state.ws.send(JSON.stringify({
        type: 'ping_location',
        familyCode: state.familyCode,
        memberId: 's26',
        name: 'My S26',
        role: 'child',
        lat: 23.5905 + Math.sin(angle) * 0.008,
        lng: 58.3829 + Math.cos(angle) * 0.012,
        speed: 13.8,
        battery: 88,
        address: 'Sultan Qaboos St',
        recordedAt: new Date().toISOString(),
      }));
    }, 1000);
  });

  document.getElementById('btn-seed-sample').addEventListener('click', async () => {
    await fetch('/api/sample/seed', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    loadAvailableDates(historyMemberSelect.value);
    loadHistory(historyMemberSelect.value, state.selectedDate);
  });

  document.getElementById('btn-clear-sample').addEventListener('click', async () => {
    await fetch('/api/sample/clear', { method: 'POST' });
    loadAvailableDates(historyMemberSelect.value);
    loadHistory(historyMemberSelect.value, state.selectedDate);
  });

  async function boot() {
    const cfg = await fetch('/api/config').then((r) => r.json());
    state.today = cfg.today;
    state.selectedDate = cfg.today;
    dateInput.value = cfg.today;
    initMap();
    connectWebSocket();
    await loadAvailableDates(historyMemberSelect.value);
    await loadHistory(historyMemberSelect.value, state.selectedDate);
  }

  boot();
})();
