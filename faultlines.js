(function () {
  const THEME_KEY = 'fl-theme';
  const TURKEY_CENTER = [39.0, 35.2];
  const TURKEY_ZOOM = 6;
  const GEOJSON_URL = 'data/faultlines.min.geojson';

  let map;
  let faultLayer;
  let faultSegments = [];
  let faultsVisible = true;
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

  function findNearestFaultPoint(lat, lng) {
    if (!faultSegments.length) return null;

    const cosLat = Math.cos((lat * Math.PI) / 180);
    let bestDistSq = Infinity;
    let bestLat = 0;
    let bestLng = 0;

    for (let i = 0; i < faultSegments.length; i++) {
      const seg = faultSegments[i];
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
        }
      }
    }

    return {
      lat: bestLat,
      lng: bestLng,
      distanceKm: haversineKm(lat, lng, bestLat, bestLng)
    };
  }

  function formatDistance(km) {
    if (km < 1) return `~${Math.round(km * 1000)} m`;
    if (km < 10) return `~${km.toFixed(2)} km`;
    return `~${km.toFixed(1)} km`;
  }

  function showDistanceFor(lat, lng, sourceLabel) {
    const nearest = findNearestFaultPoint(lat, lng);
    if (!nearest) return;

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

    document.getElementById('distanceSource').textContent = sourceLabel;
    document.getElementById('distanceValue').textContent = formatDistance(nearest.distanceKm);
    document.getElementById('distanceCoords').textContent = `${lat.toFixed(5)}, ${lng.toFixed(5)}`;
    document.getElementById('distanceCard').classList.remove('hidden');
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

    function renderFaultLines(geojson) {
      faultSegments = geojson.features
        .filter((f) => f && f.geometry && f.geometry.type === 'LineString')
        .map((f) => f.geometry.coordinates);

      faultLayer = L.geoJSON(geojson, {
        renderer: canvasRenderer,
        interactive: false,
        style: {
          color: document.documentElement.getAttribute('data-theme') === 'dark' ? '#ff4d4d' : '#dc2626',
          weight: 2.2,
          opacity: 0.88
        }
      }).addTo(map);

      const countEl = document.getElementById('featureCount');
      if (countEl) {
        countEl.textContent = `${faultSegments.length.toLocaleString('tr-TR')} fay segmenti`;
      }
      loadingPill.classList.add('hidden');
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

    // Haritaya tıklanınca en yakın fay mesafesini göster
    map.on('click', (e) => {
      if (!faultSegments.length) return;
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
    });

    document.getElementById('closeDistanceBtn').addEventListener('click', () => {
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
