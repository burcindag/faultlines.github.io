(function () {
  const THEME_KEY = 'fl-theme';
  const TURKEY_CENTER = [39.0, 35.2];
  const TURKEY_ZOOM = 6;
  const GEOJSON_URL = 'data/faultlines.min.geojson';
  const GEM_URL = 'data/gem_turkey_active_faults.geojson';

  let map;
  let faultLayer;
  let gemLayer;
  let faultSegments = [];
  let gemSegments = [];
  let gemCount = 0;
  let faultsVisible = true;
  let gemVisible = true;
  let lastPoint = null;
  let currentBaseLayer;
  let userMarker = null;
  let userAccuracyCircle = null;
  let pinMarker = null;
  let distanceLine = null;
  let toastTimer = null;

  function showToast(msg) {
    const el = document.getElementById('toast');
    if (!el) return;
    el.textContent = msg;
    el.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove('show'), 2600);
  }

  function getPreferredTheme() {
    const saved = localStorage.getItem(THEME_KEY);
    if (saved === 'dark' || saved === 'light') return saved;
    return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  }

  // Basemaps (API anahtarı gerekmez, Referer engeli yok)
  const baseLayers = {
    'Açık Harita': L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Street_Map/MapServer/tile/{z}/{y}/{x}', {
      attribution: 'Tiles &copy; Esri &mdash; OpenStreetMap contributors',
      maxZoom: 19
    }),
    'Koyu Harita': L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Base/MapServer/tile/{z}/{y}/{x}', {
      attribution: 'Tiles &copy; Esri',
      maxZoom: 16
    }),
    'Açık Gri (Sade)': L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Light_Gray_Base/MapServer/tile/{z}/{y}/{x}', {
      attribution: 'Tiles &copy; Esri',
      maxZoom: 16
    }),
    'Arazi (Topo)': L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Topo_Map/MapServer/tile/{z}/{y}/{x}', {
      attribution: 'Tiles &copy; Esri',
      maxZoom: 19
    }),
    'Uydu (Esri)': L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}', {
      attribution: 'Tiles &copy; Esri',
      maxZoom: 19
    })
  };

  function updateThemeButton(theme) {
    const btn = document.getElementById('themeToggle');
    if (!btn) return;
    const isDark = theme === 'dark';
    btn.setAttribute('aria-label', isDark ? 'Açık temaya geç' : 'Koyu temaya geç');
    btn.setAttribute('title', isDark ? 'Açık tema' : 'Koyu tema');
    btn.innerHTML = isDark
      ? '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="4"/><path d="M12 2v2m0 16v2M4.93 4.93l1.41 1.41m11.32 11.32l1.41 1.41M2 12h2m16 0h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41"/></svg>'
      : '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z"/></svg>';
  }

  function applyTheme(theme, switchBasemap) {
    document.documentElement.setAttribute('data-theme', theme);
    updateThemeButton(theme);

    if (switchBasemap && map) {
      const target = theme === 'dark' ? baseLayers['Koyu Harita'] : baseLayers['Açık Harita'];
      if (currentBaseLayer && currentBaseLayer !== target) {
        map.removeLayer(currentBaseLayer);
      }
      target.addTo(map);
      currentBaseLayer = target;
    }

    if (faultLayer) {
      faultLayer.setStyle({
        color: theme === 'dark' ? '#ff4d4d' : '#dc2626'
      });
    }
  }

  // En yakın nokta-segment hesabı (yerel düzlem yaklaşımı + Haversine)
  function haversineKm(lat1, lng1, lat2, lng2) {
    const R = 6371;
    const dLat = ((lat2 - lat1) * Math.PI) / 180;
    const dLng = ((lng2 - lng1) * Math.PI) / 180;
    const a =
      Math.sin(dLat / 2) ** 2 +
      Math.cos((lat1 * Math.PI) / 180) *
        Math.cos((lat2 * Math.PI) / 180) *
        Math.sin(dLng / 2) ** 2;
    return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  }

  function findNearestInList(lat, lng, list) {
    const cosLat = Math.cos((lat * Math.PI) / 180);
    let bestDistSq = Infinity;
    let bestLat = 0;
    let bestLng = 0;
    let bestMeta = null;

    for (let i = 0; i < list.length; i++) {
      const item = list[i];
      const seg = item.coords;
      for (let j = 0; j < seg.length - 1; j++) {
        const ax = (seg[j][0] - lng) * cosLat;
        const ay = seg[j][1] - lat;
        const bx = (seg[j + 1][0] - lng) * cosLat;
        const by = seg[j + 1][1] - lat;

        const dx = bx - ax;
        const dy = by - ay;
        const lenSq = dx * dx + dy * dy;
        let t = 0;
        if (lenSq > 0) {
          t = Math.max(0, Math.min(1, -(ax * dx + ay * dy) / lenSq));
        }

        const cx = ax + t * dx;
        const cy = ay + t * dy;
        const dSq = cx * cx + cy * cy;

        if (dSq < bestDistSq) {
          bestDistSq = dSq;
          bestLng = seg[j][0] + t * (seg[j + 1][0] - seg[j][0]);
          bestLat = seg[j][1] + t * (seg[j + 1][1] - seg[j][1]);
          bestMeta = item.label || null;
        }
      }
    }

    if (bestDistSq === Infinity) return null;
    return {
      lat: bestLat,
      lng: bestLng,
      label: bestMeta,
      distanceKm: haversineKm(lat, lng, bestLat, bestLng)
    };
  }

  function findNearestFaultPoint(lat, lng) {
    const candidates = [];
    if (faultsVisible && faultSegments.length) {
      candidates.push(...faultSegments);
    }
    if (gemVisible && gemSegments.length) {
      candidates.push(...gemSegments);
    }
    if (!candidates.length) return null;
    return findNearestInList(lat, lng, candidates);
  }

  function formatDistance(km) {
    if (km < 1) return `~${Math.round(km * 1000)} m`;
    if (km < 10) return `~${km.toFixed(2)} km`;
    return `~${km.toFixed(1)} km`;
  }

  function showDistanceFor(lat, lng, sourceLabel) {
    lastPoint = { lat, lng, sourceLabel };
    const nearest = findNearestFaultPoint(lat, lng);
    if (!nearest) {
      if (distanceLine) {
        map.removeLayer(distanceLine);
        distanceLine = null;
      }
      document.getElementById('distanceCard').classList.add('hidden');
      return;
    }

    if (distanceLine) map.removeLayer(distanceLine);
    distanceLine = L.polyline(
      [
        [lat, lng],
        [nearest.lat, nearest.lng]
      ],
      {
        color: '#2563eb',
        weight: 2.5,
        dashArray: '6, 6',
        opacity: 0.9
      }
    ).addTo(map);

    const layerSuffix = nearest.label ? ` (${nearest.label})` : '';
    document.getElementById('distanceSource').textContent = sourceLabel + layerSuffix;
    document.getElementById('distanceValue').textContent = formatDistance(nearest.distanceKm);
    document.getElementById('distanceCoords').textContent = `${lat.toFixed(5)}, ${lng.toFixed(5)}`;
    document.getElementById('distanceCard').classList.remove('hidden');
  }

  function refreshActiveDistance() {
    if (lastPoint) {
      showDistanceFor(lastPoint.lat, lastPoint.lng, lastPoint.sourceLabel);
    }
  }

  function initMap() {
    const initialTheme = getPreferredTheme();
    document.documentElement.setAttribute('data-theme', initialTheme);
    updateThemeButton(initialTheme);

    map = L.map('map', {
      center: TURKEY_CENTER,
      zoom: TURKEY_ZOOM,
      zoomControl: false,
      preferCanvas: true
    });

    L.control.zoom({ position: 'topright' }).addTo(map);

    currentBaseLayer = initialTheme === 'dark' ? baseLayers['Koyu Harita'] : baseLayers['Açık Harita'];
    currentBaseLayer.addTo(map);

    L.control.layers(baseLayers, null, { position: 'topright' }).addTo(map);

    map.on('baselayerchange', (e) => {
      currentBaseLayer = e.layer;
    });

    // Canvas renderer: 4.760 çizgiyi mobilde bile akıcı çizer
    const canvasRenderer = L.canvas({ padding: 0.5 });
    const loadingPill = document.getElementById('loadingPill');

    function getSlipMeta(slipType) {
      const s = (slipType || '').toLowerCase();
      if (s.includes('dextral')) return { color: '#ea580c', label: 'Sağ yanal (' + slipType + ')' };
      if (s.includes('sinistral')) return { color: '#9333ea', label: 'Sol yanal (' + slipType + ')' };
      if (s.includes('normal')) return { color: '#0284c7', label: 'Normal (' + slipType + ')' };
      if (s.includes('reverse') || s.includes('subduction') || s.includes('thrust')) {
        return { color: '#16a34a', label: 'Ters / Bindirme (' + slipType + ')' };
      }
      return { color: '#ca8a04', label: slipType || 'Belirtilmemiş' };
    }

    function updateFeatureCount() {
      const countEl = document.getElementById('featureCount');
      if (!countEl) return;
      const parts = [];
      if (faultSegments.length) parts.push(`${faultSegments.length.toLocaleString('tr-TR')} temel`);
      if (gemCount) parts.push(`${gemCount.toLocaleString('tr-TR')} diri fay (GEM)`);
      countEl.textContent = parts.join(' · ');
    }

    function renderFaultLines(geojson) {
      faultSegments = geojson.features
        .filter((f) => f && f.geometry && f.geometry.type === 'LineString')
        .map((f) => ({ coords: f.geometry.coordinates, label: 'Temel fay' }));

      faultLayer = L.geoJSON(geojson, {
        renderer: canvasRenderer,
        interactive: false,
        style: {
          color: document.documentElement.getAttribute('data-theme') === 'dark' ? '#ff4d4d' : '#dc2626',
          weight: 1.8,
          opacity: 0.72
        }
      }).addTo(map);

      updateFeatureCount();
      loadingPill.classList.add('hidden');
      refreshActiveDistance();
    }

    function renderGemFaults(geojson) {
      gemCount = geojson.features.length;
      gemSegments = [];
      geojson.features.forEach((f) => {
        if (!f || !f.geometry) return;
        const meta = getSlipMeta(f.properties && f.properties.slip_type);
        const label = `Diri fay · ${meta.label.split(' (')[0]}`;
        if (f.geometry.type === 'LineString') {
          gemSegments.push({ coords: f.geometry.coordinates, label });
        } else if (f.geometry.type === 'MultiLineString') {
          f.geometry.coordinates.forEach((line) => {
            gemSegments.push({ coords: line, label });
          });
        }
      });

      gemLayer = L.geoJSON(geojson, {
        renderer: canvasRenderer,
        style: (feature) => {
          const meta = getSlipMeta(feature.properties && feature.properties.slip_type);
          return {
            color: meta.color,
            weight: 3,
            opacity: 0.92
          };
        },
        onEachFeature: (feature, layer) => {
          const p = feature.properties || {};
          const meta = getSlipMeta(p.slip_type);
          const rows = [];
          if (p.name) rows.push(`<div class="fault-popup-row"><span>Fay Adı</span><span>${p.name}</span></div>`);
          if (p.net_slip_rate) rows.push(`<div class="fault-popup-row"><span>Kayma Hızı</span><span>${p.net_slip_rate} mm/yıl</span></div>`);
          if (p.average_dip) rows.push(`<div class="fault-popup-row"><span>Eğim (Dip)</span><span>${p.average_dip}°</span></div>`);
          if (p.average_rake) rows.push(`<div class="fault-popup-row"><span>Rake</span><span>${p.average_rake}°</span></div>`);
          if (p.catalog_name) rows.push(`<div class="fault-popup-row"><span>Katalog</span><span>${p.catalog_name}</span></div>`);

          const html = `
            <div class="fault-popup">
              <div class="fault-popup-title">
                <span class="fault-popup-dot" style="background:${meta.color}"></span>
                <span>${meta.label}</span>
              </div>
              ${rows.join('')}
            </div>
          `;
          layer.bindPopup(html);
          layer.on('click', (e) => {
            L.DomEvent.stopPropagation(e);
            layer.openPopup(e.latlng);
          });
        }
      }).addTo(map);

      updateFeatureCount();
      refreshActiveDistance();
    }

    if (window.FAULTLINES_GEOJSON) {
      renderFaultLines(window.FAULTLINES_GEOJSON);
    } else {
      fetch(GEOJSON_URL)
        .then((res) => {
          if (!res.ok) throw new Error('GeoJSON yüklenemedi');
          return res.json();
        })
        .then(renderFaultLines)
        .catch(() => {
          loadingPill.innerHTML = '<span>Fay verisi yüklenemedi.</span>';
          showToast('Fay hatları verisi yüklenirken hata oluştu.');
        });
    }

    if (window.GEM_FAULTS_GEOJSON) {
      renderGemFaults(window.GEM_FAULTS_GEOJSON);
    } else {
      fetch(GEM_URL)
        .then((res) => (res.ok ? res.json() : null))
        .then((data) => {
          if (data) renderGemFaults(data);
        })
        .catch(() => {});
    }

    // Haritaya tıklanınca en yakın fay mesafesini göster
    map.on('click', (e) => {
      if (!faultsVisible && !gemVisible) return;
      if (!faultSegments.length && !gemSegments.length) return;
      const { lat, lng } = e.latlng;

      if (pinMarker) map.removeLayer(pinMarker);
      pinMarker = L.circleMarker([lat, lng], {
        radius: 6,
        color: '#2563eb',
        fillColor: '#ffffff',
        fillOpacity: 1,
        weight: 3
      }).addTo(map);

      showDistanceFor(lat, lng, 'Seçilen nokta → en yakın fay');
    });
  }

  function locateUser() {
    if (!navigator.geolocation) {
      showToast('Tarayıcınız konum özelliğini desteklemiyor.');
      return;
    }

    showToast('Konum alınıyor…');

    navigator.geolocation.getCurrentPosition(
      (position) => {
        const lat = position.coords.latitude;
        const lng = position.coords.longitude;
        const accuracy = position.coords.accuracy;

        if (userMarker) map.removeLayer(userMarker);
        if (userAccuracyCircle) map.removeLayer(userAccuracyCircle);

        userAccuracyCircle = L.circle([lat, lng], {
          radius: accuracy,
          color: '#2563eb',
          fillColor: '#2563eb',
          fillOpacity: 0.12,
          weight: 1.5
        }).addTo(map);

        userMarker = L.circleMarker([lat, lng], {
          radius: 8,
          color: '#ffffff',
          fillColor: '#2563eb',
          fillOpacity: 1,
          weight: 3
        })
          .bindPopup('<strong>Konumunuz</strong>')
          .addTo(map);

        map.flyTo([lat, lng], 12, { duration: 1.1 });
        showDistanceFor(lat, lng, 'Konumunuz → en yakın fay');
      },
      (err) => {
        if (err.code === err.PERMISSION_DENIED) {
          showToast('Konum izni reddedildi.');
        } else {
          showToast('Konum belirlenemedi. Lütfen tekrar deneyin.');
        }
      },
      { enableHighAccuracy: true, timeout: 10000 }
    );
  }

  function bindUI() {
    document.getElementById('themeToggle').addEventListener('click', () => {
      const next = document.documentElement.getAttribute('data-theme') === 'dark' ? 'light' : 'dark';
      localStorage.setItem(THEME_KEY, next);
      applyTheme(next, true);
    });

    document.getElementById('locateBtn').addEventListener('click', locateUser);

    document.getElementById('resetViewBtn').addEventListener('click', () => {
      map.flyTo(TURKEY_CENTER, TURKEY_ZOOM, { duration: 0.8 });
    });

    document.getElementById('toggleFaultsBtn').addEventListener('click', (e) => {
      if (!faultLayer) return;
      faultsVisible = !faultsVisible;
      const btn = e.currentTarget;
      btn.classList.toggle('active', faultsVisible);
      btn.setAttribute('aria-pressed', String(faultsVisible));
      if (faultsVisible) {
        faultLayer.addTo(map);
      } else {
        map.removeLayer(faultLayer);
      }
      refreshActiveDistance();
    });

    document.getElementById('toggleGemBtn').addEventListener('click', (e) => {
      if (!gemLayer) return;
      gemVisible = !gemVisible;
      const btn = e.currentTarget;
      btn.classList.toggle('active', gemVisible);
      btn.setAttribute('aria-pressed', String(gemVisible));
      document.getElementById('legendCard').classList.toggle('hidden', !gemVisible);
      if (gemVisible) {
        gemLayer.addTo(map);
      } else {
        map.removeLayer(gemLayer);
      }
      refreshActiveDistance();
    });

    document.getElementById('closeDistanceBtn').addEventListener('click', () => {
      lastPoint = null;
      document.getElementById('distanceCard').classList.add('hidden');
      if (distanceLine) {
        map.removeLayer(distanceLine);
        distanceLine = null;
      }
      if (pinMarker) {
        map.removeLayer(pinMarker);
        pinMarker = null;
      }
    });
  }

  document.addEventListener('DOMContentLoaded', () => {
    initMap();
    bindUI();
  });
})();
