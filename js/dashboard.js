document.addEventListener('DOMContentLoaded', async () => {
    let currentUser;
    try {
        const response = await window.shewayApiFetch('/api/auth/me');
        if (!response.ok) {
            window.location.replace('auth.html?mode=login');
            return;
        }
        currentUser = (await response.json()).user;
    } catch {
        window.location.replace('auth.html?mode=login');
        return;
    }

    document.getElementById('currentUserName').textContent = currentUser.fullName || currentUser.username;
    document.getElementById('currentUsername').textContent = `@${currentUser.username}`;
    document.getElementById('profileFullName').value = currentUser.fullName || '';
    document.getElementById('profileUsername').value = `@${currentUser.username}`;
    document.getElementById('profileEmail').value = currentUser.email;
    document.getElementById('profilePhone').value = currentUser.phone || '';
    document.getElementById('bloodTypeSelect').value = currentUser.bloodGroup || '';
    document.getElementById('shareBloodGroup').checked = Boolean(currentUser.shareBloodGroup);
    function refreshProfileIdentity() {
        const displayName = currentUser.fullName || currentUser.username;
        const firstName = displayName.trim().split(/\s+/)[0] || currentUser.username;
        const initial = displayName.trim().charAt(0).toLocaleUpperCase('tr-TR') || 'S';
        document.getElementById('profileDisplayName').textContent = displayName;
        document.getElementById('profileDisplayHandle').textContent = `@${currentUser.username}`;
        document.getElementById('profileAvatar').textContent = initial;
        const sidebarAvatar = document.getElementById('sidebarAvatar');
        if (sidebarAvatar) sidebarAvatar.textContent = initial;
        const overviewGreeting = document.getElementById('overviewGreeting');
        if (overviewGreeting) overviewGreeting.textContent = `Merhaba, ${firstName}.`;
    }
    refreshProfileIdentity();

    document.getElementById('logoutBtn').addEventListener('click', async () => {
        await window.shewayApiFetch('/api/auth/logout', { method: 'POST' });
        sessionStorage.removeItem(`sheway.emergencyContacts.${currentUser.userId}`);
        sessionStorage.removeItem('sheway.lastRoute');
        window.location.replace('auth.html?mode=login');
    });

    const preferenceKey = `sheway.preferences.${currentUser.userId}`;
    let preferences = {};
    try { preferences = JSON.parse(localStorage.getItem(preferenceKey) || '{}'); } catch { preferences = {}; }
    function savePreferences() { localStorage.setItem(preferenceKey, JSON.stringify(preferences)); }
    async function syncOnlineStatusPreference(visible) {
        try {
            await window.shewayApiFetch('/api/settings/online-status', {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ visible: Boolean(visible) })
            });
        } catch { /* Çevrimiçiyken bir sonraki değişiklikte tekrar eşitlenir. */ }
    }
    document.querySelectorAll('[data-setting]').forEach((input) => {
        input.checked = preferences[input.dataset.setting] ?? (input.dataset.setting === 'notifications' || input.dataset.setting === 'readReceipts');
        input.addEventListener('change', () => {
            preferences[input.dataset.setting] = input.checked;
            savePreferences();
            if (input.dataset.setting === 'notifications' && typeof loadNotifications === 'function') loadNotifications();
            if (input.dataset.setting === 'onlineStatus') syncOnlineStatusPreference(input.checked);
        });
    });
    syncOnlineStatusPreference(preferences.onlineStatus ?? false);
    if ('serviceWorker' in navigator && window.isSecureContext) {
        navigator.serviceWorker.register('./service-worker.js').catch(() => {});
    }
    const themeToggleBtn = document.getElementById('themeToggleBtn');
    function setDashboardTheme(theme) {
        const isDark = theme === 'dark';
        document.documentElement.dataset.theme = isDark ? 'dark' : 'light';
        themeToggleBtn.setAttribute('aria-pressed', String(isDark));
        themeToggleBtn.textContent = isDark ? 'Gündüz görünümü' : 'Gece görünümü';
        preferences.theme = isDark ? 'dark' : 'light';
        savePreferences();
    }
    setDashboardTheme(preferences.theme || 'light');
    themeToggleBtn.addEventListener('click', () => {
        setDashboardTheme(document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark');
    });
    document.getElementById('checkLocationPermissionBtn').addEventListener('click', async () => {
        const status = document.getElementById('locationPermissionStatus');
        if (!navigator.permissions?.query) {
            status.textContent = 'Bu tarayıcı izin durumunu göstermiyor. Harita veya rota açıldığında konum isteği çıkar.';
            return;
        }
        try {
            const permission = await navigator.permissions.query({ name: 'geolocation' });
            const labels = { granted: 'Konum izni verilmiş.', denied: 'Konum izni engellenmiş; tarayıcı ayarlarından açabilirsin.', prompt: 'Henüz izin verilmemiş; harita veya rota kullanırken sorulacak.' };
            status.textContent = labels[permission.state] || 'Konum izni durumu okunamadı.';
        } catch {
            status.textContent = 'Konum izni durumu okunamadı. Harita veya rota açıldığında tarayıcıdan isteyebilirsin.';
        }
    });

    async function apiRequest(url, options = {}) {
        const response = await window.shewayApiFetch(url, options);
        const result = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(result.error || 'İstek tamamlanamadı.');
        return result;
    }

    const notificationsBtn = document.getElementById('notificationsBtn');
    const notificationsPanel = document.getElementById('notificationsPanel');
    const notificationsList = document.getElementById('notificationsList');
    const notificationBadge = document.getElementById('notificationBadge');
    function positionNotificationsPanel() {
        const buttonRect = notificationsBtn.getBoundingClientRect();
        const estimatedHeight = Math.min(notificationsPanel.scrollHeight || 260, window.innerHeight * 0.65);
        const below = buttonRect.bottom + 8;
        const top = below + estimatedHeight <= window.innerHeight - 12
            ? below : Math.max(12, buttonRect.top - estimatedHeight - 8);
        notificationsPanel.style.top = `${top}px`;
        notificationsPanel.style.right = `${Math.max(12, window.innerWidth - buttonRect.right)}px`;
    }
    async function loadNotifications() {
        if (!(preferences.notifications ?? true)) {
            notificationBadge.hidden = true;
            notificationsList.textContent = 'Bildirim tercihi bu cihazda kapalı.';
            return;
        }
        try {
            const result = await apiRequest('/api/notifications');
            notificationBadge.textContent = result.unreadCount > 99 ? '99+' : String(result.unreadCount);
            notificationBadge.hidden = result.unreadCount === 0;
            notificationsList.replaceChildren();
            if (!result.notifications.length) {
                notificationsList.textContent = 'Henüz bildirim yok.';
                return;
            }
            result.notifications.forEach((notification) => {
                const item = document.createElement('div');
                item.className = 'notification-item';
                const text = notification.notificationText;
                const locationLink = text.match(/https:\/\/maps\.google\.com\/\?q=-?\d+(?:\.\d+)?,-?\d+(?:\.\d+)?/);
                if (locationLink) {
                    item.append(document.createTextNode(text.replace(locationLink[0], '')));
                    const link = document.createElement('a');
                    link.href = locationLink[0];
                    link.target = '_blank';
                    link.rel = 'noopener';
                    link.textContent = 'Konumu aç';
                    item.appendChild(link);
                } else item.textContent = text;
                const time = document.createElement('time');
                time.dateTime = new Date(notification.createdAt).toISOString();
                time.textContent = new Date(notification.createdAt).toLocaleString('tr-TR');
                item.appendChild(time);
                notificationsList.appendChild(item);
            });
        } catch (error) {
            notificationsList.textContent = error.message;
        }
    }
    notificationsBtn.addEventListener('click', async () => {
        const isOpen = notificationsPanel.hidden;
        notificationsPanel.hidden = !isOpen;
        notificationsBtn.setAttribute('aria-expanded', String(isOpen));
        if (isOpen) {
            positionNotificationsPanel();
            await loadNotifications();
            positionNotificationsPanel();
        }
    });
    document.addEventListener('pointerdown', (event) => {
        if (!notificationsPanel.hidden && !notificationsPanel.contains(event.target)
            && !notificationsBtn.contains(event.target)) {
            notificationsPanel.hidden = true;
            notificationsBtn.setAttribute('aria-expanded', 'false');
        }
    });
    window.addEventListener('resize', () => {
        if (!notificationsPanel.hidden) positionNotificationsPanel();
    });
    document.addEventListener('keydown', (event) => {
        if (event.key === 'Escape' && !notificationsPanel.hidden) {
            notificationsPanel.hidden = true;
            notificationsBtn.setAttribute('aria-expanded', 'false');
        }
    });
    document.getElementById('markNotificationsReadBtn').addEventListener('click', async () => {
        try {
            await apiRequest('/api/notifications/read', { method: 'POST' });
            await loadNotifications();
        } catch (error) {
            notificationsList.textContent = error.message;
        }
    });
    loadNotifications();
    window.setInterval(loadNotifications, 30000);

    const navButtons = document.querySelectorAll('[data-view]');
    const views = document.querySelectorAll('.view-section');
    const sidebar = document.getElementById('primarySidebar');
    const menuToggle = document.getElementById('mobileMenuToggle');
    const navScrim = document.getElementById('navScrim');

    function setSidebarOpen(isOpen) {
        sidebar.classList.toggle('mobile-open', isOpen);
        menuToggle.setAttribute('aria-expanded', String(isOpen));
        menuToggle.setAttribute('aria-label', isOpen ? 'Menüyü kapat' : 'Menüyü aç');
        navScrim.hidden = !isOpen;
    }

    menuToggle.addEventListener('click', () => {
        setSidebarOpen(menuToggle.getAttribute('aria-expanded') !== 'true');
    });
    navScrim.addEventListener('click', () => setSidebarOpen(false));
    document.addEventListener('keydown', (event) => {
        if (event.key === 'Escape') setSidebarOpen(false);
    });

    function openView(viewName) {
        views.forEach((v) => v.classList.remove('active'));
        const targetView = document.getElementById(`view-${viewName}`);
        if (targetView) targetView.classList.add('active');
        if (viewName === 'emergency') loadSosHistory();
        if (viewName === 'contacts') loadEmergencyContacts();
        if (viewName === 'map' || viewName === 'route') {
            window.requestAnimationFrame(() => maps.forEach((map) => map.invalidateSize()));
        }

        document.querySelectorAll('.nav-item-btn').forEach((btn) => {
            btn.classList.toggle('active', btn.dataset.view === viewName);
        });
        document.querySelectorAll('.mobile-nav-btn').forEach((btn) => {
            btn.classList.toggle('active', btn.dataset.view === viewName);
        });
    }

    navButtons.forEach((btn) => {
        btn.addEventListener('click', () => {
            openView(btn.dataset.view);
            if (btn.closest('#primarySidebar')) setSidebarOpen(false);
        });
    });

    // Tarih & Saat
    const clockEl = document.getElementById('liveClock');
    function updateClock() {
        if (!clockEl) return;
        const now = new Date();
        clockEl.textContent = now.toLocaleString('tr-TR', {
            day: '2-digit',
            month: 'long',
            hour: '2-digit',
            minute: '2-digit'
        });
    }
    updateClock();
    setInterval(updateClock, 30000);
    const networkStatus = document.getElementById('networkStatus');
    function updateNetworkStatus() {
        networkStatus.textContent = navigator.onLine ? '' : 'Çevrimdışı • kayıtlı rota güncel olmayabilir';
        networkStatus.classList.toggle('offline', !navigator.onLine);
    }
    updateNetworkStatus();
    window.addEventListener('online', updateNetworkStatus);
    window.addEventListener('offline', updateNetworkStatus);

    // Canlı OpenStreetMap görünümü ve isteğe bağlı cihaz konumu.
    const mapCenter = [41.0082, 28.9784];
    const mapStatusElements = [
        document.getElementById('overviewMapStatus'),
        document.getElementById('fullMapStatus'),
        document.getElementById('routeMapStatus')
    ].filter(Boolean);
    const maps = [];
    const currentPositionMarkers = [];
    const accuracyCircles = [];
    const placeLabels = {
        hospital: 'Hastane / klinik', police: 'Karakol', pharmacy: 'Eczane',
        mosque: 'Cami', business: 'İşletme'
    };
    const placeLayers = [];
    const riskLayers = [];
    let nearbyPlaces = [];
    let riskZones = [];
    let latestKnownPoint = null;
    let activePlaceFilter = 'all';
    let nearbyRadiusMeters = 1200;

    function selectPlace(place) {
        const detail = document.getElementById('nearbyPlaceDetail');
        detail.hidden = false;
        document.getElementById('nearbyPlaceCategory').textContent = placeLabels[place.category] || 'Yer';
        document.getElementById('nearbyPlaceName').textContent = place.name || placeLabels[place.category] || 'İsimsiz yer';
        document.getElementById('nearbyPlaceAddress').textContent = place.address || 'Adres bilgisi OpenStreetMap kaydında yok.';
        document.getElementById('nearbyPlacePhone').textContent = place.phone ? `Telefon: ${place.phone}` : 'Telefon bilgisi yok.';
        document.getElementById('nearbyPlaceHours').textContent = place.category !== 'business'
            ? ''
            : place.openingStatus === 'listed_24_7'
                ? 'Açılış saati: OpenStreetMap kaydında 24/7 (doğrulanmamış topluluk verisi).'
                : place.openingHours
                    ? `Açılış saati kaydı: ${place.openingHours}. Canlı açık/kapalı durumu doğrulanmıyor.`
                    : 'Açık/kapalı durumu bilinmiyor; saat bilgisi kaydı yok.';
    }

    function renderNearbyPlaces() {
        const visiblePlaces = nearbyPlaces.filter((place) => activePlaceFilter === 'all' || place.category === activePlaceFilter);
        placeLayers.forEach((layer) => layer.clearLayers());
        maps.forEach((map, mapIndex) => {
            visiblePlaces.forEach((place) => {
                const point = [place.latitude, place.longitude];
                const marker = window.L.circleMarker(point, {
                    radius: place.category === 'hospital' || place.category === 'police' ? 8 : 6,
                    color: '#fff', weight: 2,
                    fillColor: ({ hospital: '#b65c56', police: '#315c8c', pharmacy: '#65845f', mosque: '#9a7a4f', business: '#77736a' })[place.category],
                    fillOpacity: 0.95
                });
                marker.bindPopup(place.name || placeLabels[place.category] || 'İsimsiz yer');
                marker.on('click', () => selectPlace(place));
                marker.addTo(placeLayers[mapIndex]);
            });
        });

        const count = document.getElementById('nearbyPlacesCount');
        if (count) count.textContent = `${visiblePlaces.length} yer • ${(nearbyRadiusMeters / 1000).toLocaleString('tr-TR')} km içinde`;
        const list = document.getElementById('nearbyPlacesList');
        if (list) {
            list.replaceChildren();
            if (!visiblePlaces.length) {
                list.textContent = nearbyPlaces.length ? 'Bu kategoride yakında kayıt bulunamadı.' : 'Bu çevrede OpenStreetMap kaydı bulunamadı.';
            } else {
                visiblePlaces.slice(0, 60).forEach((place) => {
                    const button = document.createElement('button');
                    button.type = 'button';
                    button.className = 'place-result';
                    const title = document.createElement('strong');
                    title.textContent = place.name || placeLabels[place.category] || 'İsimsiz yer';
                    const meta = document.createElement('span');
                    meta.textContent = `${placeLabels[place.category] || 'Yer'} • ${place.address || 'Adres bilgisi yok'}`;
                    button.append(title, meta);
                    button.addEventListener('click', () => {
                        selectPlace(place);
                        maps[1]?.setView([place.latitude, place.longitude], 17);
                        document.getElementById('nearbyPlaceDetail').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
                    });
                    list.appendChild(button);
                });
                if (visiblePlaces.length > 60) {
                    const remaining = document.createElement('p');
                    remaining.textContent = `Haritada ${visiblePlaces.length} kayıt var; listede ilk 60’ı gösteriliyor.`;
                    list.appendChild(remaining);
                }
            }
        }
        const overview = document.getElementById('nearbyPlacesOverviewSummary');
        if (overview) overview.textContent = nearbyPlaces.length
            ? `${nearbyPlaces.length} OpenStreetMap kaydı bulundu. Kategorileri Harita sekmesinde filtrele.`
            : 'Bu çevrede gösterilecek OpenStreetMap kaydı bulunamadı.';
    }

    async function loadNearbyPlaces(point) {
        const overview = document.getElementById('nearbyPlacesOverviewSummary');
        const list = document.getElementById('nearbyPlacesList');
        const count = document.getElementById('nearbyPlacesCount');
        const updatedAt = document.getElementById('placesDataTimestamp');
        if (updatedAt) updatedAt.textContent = '';
        if (overview) overview.textContent = 'Yakındaki OpenStreetMap kayıtları aranıyor…';
        if (count) count.textContent = 'Yükleniyor…';
        if (list) list.textContent = 'Yakındaki noktalar aranıyor…';
        try {
            const query = new URLSearchParams({ latitude: String(point[0]), longitude: String(point[1]), radius: String(nearbyRadiusMeters) });
            const result = await apiRequest(`/api/maps/places?${query}`);
            nearbyPlaces = result.places;
            nearbyRadiusMeters = result.radiusMeters;
            if (updatedAt) updatedAt.textContent = result.dataTimestamp
                ? `OSM veri anı: ${new Date(result.dataTimestamp).toLocaleString('tr-TR')}`
                : 'OSM veri güncelleme zamanı sağlanmadı.';
            renderNearbyPlaces();
        } catch (error) {
            if (overview) overview.textContent = error.message;
            if (count) count.textContent = 'Veri alınamadı';
            if (list) list.textContent = error.message;
        }
    }

    function renderRiskZones() {
        riskLayers.forEach((layer) => layer.clearLayers());
        riskZones.forEach((zone) => maps.forEach((map, index) => {
            const elevated = zone.level === 'elevated';
            window.L.circle([zone.latitude, zone.longitude], {
                radius: zone.radiusMeters || 220,
                color: elevated ? '#b64c46' : '#b38a3e',
                weight: 2,
                fillColor: elevated ? '#d46d63' : '#e2bd69',
                fillOpacity: 0.22
            }).bindPopup(elevated
                ? 'Bu saat diliminde daha fazla dikkat bildirimi var; bu bir güvenlik tahmini değildir.'
                : 'Bu bölgede sınırlı sayıda dikkat bildirimi var; bu bir güvenlik tahmini değildir.')
                .addTo(riskLayers[index]);
        }));
        const summary = document.getElementById('riskZonesSummary');
        if (summary) summary.textContent = riskZones.length
            ? `${riskZones.length} dikkat alanı • saat dilimi ve son 30 gündeki topluluk bildirimleri. Bildirim olmaması güvenli olduğu anlamına gelmez.`
            : 'Bu saat dilimi için yeterli bildirim bulunamadı; bu bölgenin güvenli olduğu anlamına gelmez.';
    }

    async function loadRiskZones(point) {
        try {
            const query = new URLSearchParams({ latitude: String(point[0]), longitude: String(point[1]), radius: '2000' });
            const result = await apiRequest(`/api/maps/risk?${query}`);
            riskZones = result.zones;
            renderRiskZones();
        } catch (error) {
            const summary = document.getElementById('riskZonesSummary');
            if (summary) summary.textContent = `${error.message} Dikkat alanları yüklenemedi.`;
        }
    }

    function setMapStatus(message) {
        mapStatusElements.forEach((element) => { element.textContent = message; });
    }

    ['overviewMap', 'fullMap', 'routeMap'].forEach((mapId) => {
        const element = document.getElementById(mapId);
        if (!element || !window.L) return;
        const map = window.L.map(element).setView(mapCenter, 13);
        const routeAttribution = mapId === 'routeMap'
            ? ' | Rota: <a href="https://routing.openstreetmap.de/about.html">FOSSGIS/OSRM</a>'
            : '';
        window.L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
            maxZoom: 19,
            attribution: `&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap katkıda bulunanlar</a>${routeAttribution}`
        }).addTo(map);
        maps.push(map);
        placeLayers.push(window.L.layerGroup().addTo(map));
        riskLayers.push(window.L.layerGroup().addTo(map));
        currentPositionMarkers.push(null);
        accuracyCircles.push(null);
    });

    if (!maps.length) {
        setMapStatus('Harita yüklenemedi. İnternet bağlantını kontrol edip sayfayı yenile.');
    }

    document.querySelectorAll('[data-place-filter]').forEach((button) => {
        button.addEventListener('click', () => {
            activePlaceFilter = button.dataset.placeFilter;
            document.querySelectorAll('[data-place-filter]').forEach((item) => {
                const active = item.dataset.placeFilter === activePlaceFilter;
                item.classList.toggle('active', active);
                item.setAttribute('aria-pressed', String(active));
            });
            renderNearbyPlaces();
        });
    });

    function showCurrentPosition(point, accuracy, focusAllMaps = true, refreshPlaces = true) {
        latestKnownPoint = point;
        maps.forEach((map, index) => {
            if (focusAllMaps) map.setView(point, 16);
            if (currentPositionMarkers[index]) currentPositionMarkers[index].setLatLng(point);
            else currentPositionMarkers[index] = window.L.circleMarker(point, {
                radius: 8, color: '#fff', weight: 3, fillColor: '#315c8c', fillOpacity: 1
            }).bindPopup('Cihaz konumun').addTo(map);
            if (accuracyCircles[index]) accuracyCircles[index].setLatLng(point).setRadius(accuracy);
            else accuracyCircles[index] = window.L.circle(point, {
                radius: accuracy, color: '#315c8c', weight: 1,
                fillColor: '#315c8c', fillOpacity: 0.1
            }).addTo(map);
        });
        const locationLabel = document.getElementById('currentLocationLabel');
        if (locationLabel) locationLabel.textContent = 'Konum: cihaz konumu';
        if (refreshPlaces) {
            loadNearbyPlaces(point);
            loadRiskZones(point);
        }
    }

    document.querySelectorAll('[data-locate-me]').forEach((button) => {
        button.addEventListener('click', () => {
            if (!navigator.geolocation) {
                setMapStatus('Bu tarayıcı cihaz konumunu desteklemiyor.');
                return;
            }
            button.disabled = true;
            setMapStatus('Konum izni bekleniyor…');
            navigator.geolocation.getCurrentPosition((position) => {
                const point = [position.coords.latitude, position.coords.longitude];
                showCurrentPosition(point, position.coords.accuracy);
                setMapStatus('Cihaz konumun haritada gösteriliyor. Konum SheWay sunucusuna kaydedilmiyor.');
                document.querySelectorAll('[data-locate-me]').forEach((item) => { item.disabled = false; });
            }, (error) => {
                const message = error.code === error.PERMISSION_DENIED
                    ? 'Konum izni verilmedi. İstersen tarayıcı ayarlarından izin verip yeniden deneyebilirsin.'
                    : error.code === error.TIMEOUT
                        ? 'Konum alınamadı; zaman aşımına uğradı. Yeniden deneyebilirsin.'
                        : 'Cihaz konumu alınamadı. Konum ayarlarını kontrol edip yeniden dene.';
                setMapStatus(message);
                document.querySelectorAll('[data-locate-me]').forEach((item) => { item.disabled = false; });
            }, { enableHighAccuracy: true, timeout: 15000, maximumAge: 0 });
        });
    });

    const riskReportForm = document.getElementById('riskReportForm');
    if (riskReportForm) {
        riskReportForm.addEventListener('submit', async (event) => {
            event.preventDefault();
            const feedback = document.getElementById('riskReportFeedback');
            const submitButton = document.getElementById('submitRiskReportBtn');
            if (!latestKnownPoint) {
                feedback.textContent = 'Önce harita bölümünden Konumumu Bul’a bas.';
                return;
            }
            submitButton.disabled = true;
            feedback.textContent = 'Bildirim gönderiliyor…';
            try {
                const result = await apiRequest('/api/reports', {
                    method: 'POST', headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        latitude: latestKnownPoint[0], longitude: latestKnownPoint[1],
                        reportType: document.getElementById('riskReportType').value
                    })
                });
                feedback.textContent = result.message;
                loadRiskZones(latestKnownPoint);
            } catch (error) {
                feedback.textContent = error.message;
            } finally {
                submitButton.disabled = false;
            }
        });
    }

    const routeForm = document.getElementById('routeForm');
    const routeStartInput = document.getElementById('routeStartInput');
    const routeDestinationInput = document.getElementById('routeDestinationInput');
    const routeStatus = document.getElementById('routeStatus');
    const routeMapStatus = document.getElementById('routeMapStatus');
    const routeResult = document.getElementById('routeResult');
    const routeStartSummary = document.getElementById('routeStartSummary');
    const routeSafetySummary = document.getElementById('routeSafetySummary');
    const calculateRouteBtn = document.getElementById('calculateRouteBtn');
    const routeMap = maps[2];
    let routeGeometryLayer = null;
    let routeStartMarker = null;
    let destinationMarker = null;
    let latestRoute = null;
    let journey = null;
    let locationWatchId = null;
    let lastOptimizedPoint = null;
    let lastRouteRefreshAt = 0;
    let lastLocationSentAt = 0;
    let locationUpdatePending = false;
    let routeRefreshPending = false;
    let journeyFinishing = false;
    let journeyReminderTimeout = null;
    let batteryManager = null;
    let currentWatchedPoint = null;
    const journeyStatus = document.getElementById('journeyStatus');
    const journeyActions = document.getElementById('journeyActions');
    const startJourneyBtn = document.getElementById('startJourneyBtn');
    const shareJourneyBtn = document.getElementById('shareJourneyBtn');
    const checkInJourneyBtn = document.getElementById('checkInJourneyBtn');
    const stopJourneyBtn = document.getElementById('stopJourneyBtn');
    const routeDistanceLabel = document.getElementById('routeDistance');
    const routeDurationLabel = document.getElementById('routeDuration');

    function isValidRouteGeometry(geometry) {
        return geometry?.type === 'LineString'
            && Array.isArray(geometry.coordinates)
            && geometry.coordinates.length >= 2
            && geometry.coordinates.every((pair) => (
                Array.isArray(pair) && pair.length >= 2
                && Number.isFinite(Number(pair[0])) && Number(pair[0]) >= -180 && Number(pair[0]) <= 180
                && Number.isFinite(Number(pair[1])) && Number(pair[1]) >= -90 && Number(pair[1]) <= 90
            ));
    }

    function drawRoute(result, shouldFit = true) {
        if (!isValidRouteGeometry(result?.route?.geometry)) {
            throw new Error('Alınan rota geometrisi geçersiz.');
        }
        if (routeGeometryLayer) routeMap.removeLayer(routeGeometryLayer);
        if (routeStartMarker) routeMap.removeLayer(routeStartMarker);
        if (destinationMarker) routeMap.removeLayer(destinationMarker);
        routeGeometryLayer = window.L.geoJSON(result.route.geometry, {
            // GeoJSON [longitude, latitude] sırasını Leaflet [latitude, longitude] sırasına açıkça dönüştür.
            coordsToLatLng: (coords) => window.L.latLng(Number(coords[1]), Number(coords[0])),
            style: { color: '#315c46', weight: 6, opacity: 0.9 }
        }).addTo(routeMap);
        const startCoords = result.startPoint
            ? [Number(result.startPoint.latitude), Number(result.startPoint.longitude)]
            : [Number(result.route.geometry.coordinates[0][1]), Number(result.route.geometry.coordinates[0][0])];
        const destinationPoint = [Number(result.destinationPoint.latitude), Number(result.destinationPoint.longitude)];
        routeStartMarker = window.L.circleMarker(startCoords, {
            radius: 8, color: '#fff', weight: 3, fillColor: '#315c46', fillOpacity: 1
        }).bindPopup(`Başlangıç: ${result.startLabel || 'Seçilen konum'}`).addTo(routeMap);
        destinationMarker = window.L.marker(destinationPoint).bindPopup(`Varış: ${result.destination}`).addTo(routeMap);
        if (shouldFit) {
            routeMap.invalidateSize();
            const boundsGroup = window.L.featureGroup([routeGeometryLayer, routeStartMarker, destinationMarker]);
            routeMap.fitBounds(boundsGroup.getBounds(), { padding: [32, 32], maxZoom: 17 });
        }
        routeDistanceLabel.textContent = `${(result.route.distanceMeters / 1000).toFixed(1)} km`;
        routeDurationLabel.textContent = `${Math.max(1, Math.round(result.route.durationSeconds / 60))} dk (tahmini)`;
        document.getElementById('routeDestinationName').textContent = result.destination;
        if (routeStartSummary) {
            const label = result.startLabel || 'Cihaz konumu';
            routeStartSummary.textContent = `Başlangıç: ${label} (${startCoords[0].toFixed(4)}, ${startCoords[1].toFixed(4)})`;
        }
        if (routeSafetySummary) {
            const altCount = Number(result.alternativesEvaluated || 1);
            if (result.selectionReason === 'lowest_risk_alternative') {
                routeSafetySummary.textContent = `${altCount} yürüyüş alternatifi incelendi; ${result.avoidedZoneCount || 1} dikkat bölgesinden kaçınan rota seçildi.`;
            } else if (altCount > 1) {
                routeSafetySummary.textContent = `${altCount} yürüyüş alternatifi incelendi; en uygun yaya rotası seçildi.`;
            } else {
                routeSafetySummary.textContent = 'Yaya yol ağına göre en uygun rota seçildi (güvenlik garantisi değildir).';
            }
        }
        routeResult.hidden = false;
        latestRoute = result;
        try {
            sessionStorage.setItem('sheway.lastRoute', JSON.stringify({
                destinationQuery: routeDestinationInput.value.trim(),
                startPoint: { latitude: startCoords[0], longitude: startCoords[1] },
                result,
                savedAt: new Date().toISOString()
            }));
        } catch { /* Depolama kapalıysa rota yine haritada gösterilir. */ }
    }

    function distanceMeters(first, second) {
        const radians = (value) => value * Math.PI / 180;
        const deltaLatitude = radians(second[0] - first[0]);
        const deltaLongitude = radians(second[1] - first[1]);
        const value = Math.sin(deltaLatitude / 2) ** 2
            + Math.cos(radians(first[0])) * Math.cos(radians(second[0])) * Math.sin(deltaLongitude / 2) ** 2;
        return 6371000 * 2 * Math.atan2(Math.sqrt(value), Math.sqrt(1 - value));
    }

    async function updateJourneyLocation(point, accuracyMeters) {
        if (!journey || locationUpdatePending || Date.now() - lastLocationSentAt < 20000) return;
        const activeJourneyId = journey.journeyId;
        locationUpdatePending = true;
        lastLocationSentAt = Date.now();
        try {
            await apiRequest(`/api/journeys/${journey.journeyId}/location`, {
                method: 'PATCH', headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    latitude: point[0], longitude: point[1], accuracyMeters,
                    durationSeconds: latestRoute?.route?.durationSeconds
                        ? Math.max(1, Math.round(Number(latestRoute.route.durationSeconds)))
                        : undefined,
                    batteryPercent: document.getElementById('shareBatteryToggle').checked && batteryManager
                        ? Math.round(batteryManager.level * 100) : null
                })
            });
        } catch (error) {
            if (journey?.journeyId === activeJourneyId) journeyStatus.textContent = `${error.message} Konum güncellemesi durdu.`;
        } finally {
            locationUpdatePending = false;
        }
    }

    async function optimizeJourneyRoute(point) {
        if (!journey || !latestRoute || routeRefreshPending || Date.now() - lastRouteRefreshAt < 90000) return;
        const activeJourneyId = journey.journeyId;
        routeRefreshPending = true;
        lastRouteRefreshAt = Date.now();
        try {
            const result = await apiRequest('/api/maps/route', {
                method: 'POST', headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ destination: routeDestinationInput.value.trim(), latitude: point[0], longitude: point[1] })
            });
            if (journey?.journeyId !== activeJourneyId) return;
            drawRoute(result, false);
            lastOptimizedPoint = point;
            journeyStatus.textContent = `Konumuna göre rota yenilendi • tahmini ${Math.max(1, Math.round(result.route.durationSeconds / 60))} dk kaldı.`;
        } catch (error) {
            if (journey?.journeyId === activeJourneyId) journeyStatus.textContent = `Güncel rota alınamadı; önceki rota gösteriliyor. ${error.message}`;
        } finally {
            routeRefreshPending = false;
        }
    }

    function stopLocationWatch() {
        if (locationWatchId !== null) navigator.geolocation.clearWatch(locationWatchId);
        locationWatchId = null;
    }

    async function finishJourney(action) {
        if (!journey || journeyFinishing) return;
        journeyFinishing = true;
        const activeJourney = journey;
        stopLocationWatch();
        try {
            if (action === 'check-in') {
                await apiRequest(`/api/journeys/${activeJourney.journeyId}/check-in`, { method: 'PATCH' });
                journeyStatus.textContent = 'Varışın kaydedildi; canlı konum paylaşımı durduruldu.';
            } else {
                await apiRequest(`/api/journeys/${activeJourney.journeyId}`, { method: 'DELETE' });
                journeyStatus.textContent = 'Yolculuk paylaşımı durduruldu.';
            }
            journey = null;
            clearTimeout(journeyReminderTimeout);
            shareJourneyBtn.disabled = true;
            checkInJourneyBtn.disabled = true;
            stopJourneyBtn.hidden = true;
            startJourneyBtn.hidden = false;
            startJourneyBtn.disabled = false;
        } catch (error) {
            journeyStatus.textContent = error.message;
        } finally {
            journeyFinishing = false;
        }
    }

    function openRoutePlanner(destination = '') {
        routeDestinationInput.value = destination;
        openView('route');
        routeDestinationInput.focus();
    }

    const overviewDestinationInput = document.getElementById('overviewDestinationInput');
    document.getElementById('overviewRouteStartBtn').addEventListener('click', () => {
        openRoutePlanner(overviewDestinationInput.value.trim());
    });
    overviewDestinationInput.addEventListener('keydown', (event) => {
        if (event.key === 'Enter') {
            event.preventDefault();
            openRoutePlanner(overviewDestinationInput.value.trim());
        }
    });

    if (routeForm && routeMap) {
        async function requestAndDrawRoute(payload, destination, startCoordsForCache, accuracyMeters = null) {
            try {
                const result = await apiRequest('/api/maps/route', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify(payload)
                });
                if (result.startPoint && !payload.startAddress) {
                    lastOptimizedPoint = [Number(result.startPoint.latitude), Number(result.startPoint.longitude)];
                } else if (result.startPoint) {
                    lastOptimizedPoint = [Number(result.startPoint.latitude), Number(result.startPoint.longitude)];
                }
                drawRoute(result);
                journeyActions.hidden = false;
                startJourneyBtn.hidden = false;
                journeyStatus.textContent = 'Rotan hazır. Canlı optimizasyon ve paylaşım yolculuk boyunca isteğe bağlıdır.';
                const warnings = [];
                if (accuracyMeters !== null && accuracyMeters > 500) {
                    warnings.push(`Cihaz konum doğruluğu düşük (~${Math.round(accuracyMeters)} m). Yanlış semt görünüyorsa başlangıç noktasını elle yaz.`);
                }
                if (result.snapWarning) warnings.push(result.snapWarning);
                routeStatus.textContent = warnings.length
                    ? `Yaya rotası çizildi. Uyarı: ${warnings.join(' ')}`
                    : 'Yaya yol ağına göre rota çizildi.';
                routeMapStatus.textContent = warnings.length
                    ? warnings.join(' ')
                    : 'Rotan haritada gösteriliyor. Bu aşamada konum paylaşılmıyor.';
            } catch (error) {
                let cached = null;
                try { cached = JSON.parse(sessionStorage.getItem('sheway.lastRoute') || 'null'); } catch { cached = null; }
                const sameDestination = cached?.destinationQuery?.toLocaleLowerCase('tr-TR') === destination.toLocaleLowerCase('tr-TR');
                const cachedStart = cached?.startPoint;
                const sameStart = !startCoordsForCache || (
                    cachedStart
                    && distanceMeters(startCoordsForCache, [Number(cachedStart.latitude), Number(cachedStart.longitude)]) <= 300
                );
                if (sameDestination && sameStart && cached?.result?.route?.geometry) {
                    drawRoute(cached.result);
                    journeyActions.hidden = false;
                    journeyStatus.textContent = 'Bağlantı yok. Bu sekmede saklanan önceki rota gösteriliyor; canlı değil.';
                    routeStatus.textContent = `${error.message} Son kayıtlı rota çevrimdışı önbellekten açıldı.`;
                    routeMapStatus.textContent = `Son rota ${new Date(cached.savedAt).toLocaleString('tr-TR')} tarihinde kaydedildi; konum güncel olmayabilir.`;
                } else {
                    routeStatus.textContent = error.message;
                    routeMapStatus.textContent = 'Rota çizilemedi. Başlangıç/varış yerini veya bağlantını kontrol edip yeniden dene.';
                }
            } finally {
                calculateRouteBtn.disabled = false;
            }
        }

        routeForm.addEventListener('submit', async (event) => {
            event.preventDefault();
            if (journey) {
                routeStatus.textContent = 'Etkin yolculuk varken yeni rota çizilemez. Önce check-in yap veya paylaşımı durdur.';
                return;
            }
            const startAddress = routeStartInput ? routeStartInput.value.trim() : '';
            const destination = routeDestinationInput.value.trim();
            if (destination.length < 2) {
                routeStatus.textContent = 'Bir varış noktası yaz.';
                return;
            }
            if (startAddress && startAddress.length < 2) {
                routeStatus.textContent = 'Başlangıç noktası en az 2 karakter olmalı veya boş bırakılmalı.';
                return;
            }

            calculateRouteBtn.disabled = true;
            routeResult.hidden = true;
            journeyActions.hidden = true;

            if (startAddress) {
                routeStatus.textContent = 'Başlangıç ve varış noktaları aranıyor…';
                routeMapStatus.textContent = 'Rota hazırlanıyor…';
                const payload = { destination, startAddress };
                if (latestKnownPoint) {
                    payload.latitude = latestKnownPoint[0];
                    payload.longitude = latestKnownPoint[1];
                }
                await requestAndDrawRoute(payload, destination, null, null);
                return;
            }

            if (!navigator.geolocation) {
                routeStatus.textContent = 'Bu tarayıcı cihaz konumunu desteklemiyor. Başlangıç noktasını elle yazabilirsin.';
                calculateRouteBtn.disabled = false;
                return;
            }

            routeStatus.textContent = 'Cihaz konumu alınıyor…';
            routeMapStatus.textContent = 'Rota hazırlanıyor…';
            navigator.geolocation.getCurrentPosition(async (position) => {
                const start = [position.coords.latitude, position.coords.longitude];
                lastOptimizedPoint = start;
                showCurrentPosition(start, position.coords.accuracy, false);
                await requestAndDrawRoute(
                    { destination, latitude: position.coords.latitude, longitude: position.coords.longitude },
                    destination,
                    start,
                    position.coords.accuracy
                );
            }, (error) => {
                routeStatus.textContent = error.code === error.PERMISSION_DENIED
                    ? 'Konum izni verilmedi. Başlangıç noktasını elle yazarak da rota çizebilirsin.'
                    : 'Cihaz konumu alınamadı. Başlangıç noktasını elle yazarak tekrar dene.';
                routeMapStatus.textContent = routeStatus.textContent;
                calculateRouteBtn.disabled = false;
            }, { enableHighAccuracy: true, timeout: 15000, maximumAge: 0 });
        });
    }

    startJourneyBtn.addEventListener('click', () => {
        if (!latestRoute || !navigator.geolocation) {
            journeyStatus.textContent = 'Canlı yolculuk için önce rota çiz ve konum izni ver.';
            return;
        }
        startJourneyBtn.disabled = true;
        journeyStatus.textContent = 'Canlı yolculuk başlatılıyor…';
        navigator.geolocation.getCurrentPosition(async (position) => {
            const point = [position.coords.latitude, position.coords.longitude];
            try {
                batteryManager = null;
                if (document.getElementById('shareBatteryToggle').checked && typeof navigator.getBattery === 'function') {
                    batteryManager = await navigator.getBattery().catch(() => null);
                }
                const created = await apiRequest('/api/journeys', {
                    method: 'POST', headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        destination: routeDestinationInput.value.trim(), latitude: point[0], longitude: point[1],
                        accuracyMeters: position.coords.accuracy,
                        durationSeconds: Math.max(1, Math.round(Number(latestRoute.route.durationSeconds))),
                        batteryPercent: document.getElementById('shareBatteryToggle').checked && batteryManager
                            ? Math.round(batteryManager.level * 100) : null
                    })
                });
                journey = created;
                currentWatchedPoint = point;
                shareJourneyBtn.disabled = false;
                checkInJourneyBtn.disabled = false;
                stopJourneyBtn.hidden = false;
                startJourneyBtn.hidden = true;
                journeyStatus.textContent = 'Canlı takip açık. Rota, konumun yaklaşık 150 m değiştiğinde yeniden hesaplanır.';
                lastOptimizedPoint = point;
                lastLocationSentAt = Date.now();
                lastRouteRefreshAt = 0;
                const placesRefreshState = { point, at: Date.now() };
                const destinationPoint = [latestRoute.destinationPoint.latitude, latestRoute.destinationPoint.longitude];
                journeyReminderTimeout = window.setTimeout(() => {
                    if (!journey) return;
                    journeyStatus.textContent = 'Tahmini varış zamanı geçti. Güvendeysen check-in yap; bağlantıyı alanlar gecikme durumunu görebilir.';
                    if (typeof Notification !== 'undefined' && Notification.permission === 'granted') {
                        new Notification('SheWay varış hatırlatması', { body: 'Güvendeysen yolculuk ekranından check-in yap.' });
                    }
                }, Math.min(Math.max(latestRoute.route.durationSeconds * 1000 + 300000, 300000), 24 * 60 * 60 * 1000));
                locationWatchId = navigator.geolocation.watchPosition((nextPosition) => {
                    const nextPoint = [nextPosition.coords.latitude, nextPosition.coords.longitude];
                    currentWatchedPoint = nextPoint;
                    showCurrentPosition(nextPoint, nextPosition.coords.accuracy, false, false);
                    updateJourneyLocation(nextPoint, nextPosition.coords.accuracy);
                    const movement = lastOptimizedPoint ? distanceMeters(lastOptimizedPoint, nextPoint) : Infinity;
                    if (movement >= 150) optimizeJourneyRoute(nextPoint);
                    if (document.getElementById('autoCheckInToggle').checked && distanceMeters(destinationPoint, nextPoint) <= 100) {
                        finishJourney('check-in');
                        journeyStatus.textContent = 'Varış noktasına ulaştığın algılandı; güvenli varış bildirimi gönderiliyor.';
                        return;
                    }
                    if (distanceMeters(placesRefreshState.point, nextPoint) >= 500 && Date.now() - placesRefreshState.at >= 120000) {
                        placesRefreshState.point = nextPoint;
                        placesRefreshState.at = Date.now();
                        loadNearbyPlaces(nextPoint);
                        loadRiskZones(nextPoint);
                    }
                }, (error) => {
                    journeyStatus.textContent = error.code === error.PERMISSION_DENIED
                        ? 'Konum izni kaldırıldı. Check-in yap veya paylaşımı durdur.'
                        : 'Canlı konum alınamadı. Önceki konum bağlantıda görünür.';
                }, { enableHighAccuracy: true, timeout: 20000, maximumAge: 5000 });
                journeyFinishing = false;
            } catch (error) {
                journeyStatus.textContent = error.message;
                startJourneyBtn.disabled = false;
            }
        }, (error) => {
            journeyStatus.textContent = error.code === error.PERMISSION_DENIED
                ? 'Canlı paylaşım için konum izni gerekli.'
                : 'Konum alınamadı; canlı yolculuk başlatılamadı.';
            startJourneyBtn.disabled = false;
        }, { enableHighAccuracy: true, timeout: 15000, maximumAge: 0 });
    });

    shareJourneyBtn.addEventListener('click', async () => {
        if (!journey?.shareUrl) return;
        if (['localhost', '127.0.0.1', '::1'].includes(window.location.hostname)) {
            journeyStatus.textContent = 'Bu geliştirme adresi yalnızca bu bilgisayardan açılır. Başka birinin izlemesi için uygulamanın herkese açık HTTPS adresinde yayımlanması gerekir.';
            return;
        }
        try {
            if (navigator.share) {
                await navigator.share({ title: 'SheWay canlı yolculuk', text: 'Canlı yolculuğumu buradan takip edebilirsin.', url: journey.shareUrl });
            } else {
                await navigator.clipboard.writeText(journey.shareUrl);
                journeyStatus.textContent = 'Güvenli paylaşım bağlantısı panoya kopyalandı.';
            }
        } catch (error) {
            if (error.name !== 'AbortError') journeyStatus.textContent = 'Bağlantı paylaşılamadı. Tarayıcı izinlerini kontrol et.';
        }
    });
    checkInJourneyBtn.addEventListener('click', () => finishJourney('check-in'));
    stopJourneyBtn.addEventListener('click', () => finishJourney('stop'));

    async function restoreActiveJourney() {
        try {
            const result = await apiRequest('/api/journeys/active');
            const active = result.journey;
            if (!active || journey) return;
            journey = { journeyId: active.journeyId, shareUrl: null };
            routeDestinationInput.value = active.destination || '';
            journeyActions.hidden = false;
            startJourneyBtn.hidden = true;
            shareJourneyBtn.disabled = true;
            checkInJourneyBtn.disabled = false;
            stopJourneyBtn.hidden = false;
            const statusNote = active.status === 'overdue'
                ? 'Tahmini varış zamanı geçti.'
                : 'Devam eden canlı yolculuğun bulundu.';
            journeyStatus.textContent = `${statusNote} Güvenlik nedeniyle önceki paylaşım bağlantısı tekrar gösterilemez; buradan check-in yapabilir veya paylaşımı durdurabilirsin.`;
            if (navigator.geolocation && navigator.permissions?.query) {
                const permission = await navigator.permissions.query({ name: 'geolocation' }).catch(() => null);
                if (permission?.state === 'granted' && locationWatchId === null && journey?.journeyId === active.journeyId) {
                    locationWatchId = navigator.geolocation.watchPosition((nextPosition) => {
                        const nextPoint = [nextPosition.coords.latitude, nextPosition.coords.longitude];
                        currentWatchedPoint = nextPoint;
                        showCurrentPosition(nextPoint, nextPosition.coords.accuracy, false, false);
                        updateJourneyLocation(nextPoint, nextPosition.coords.accuracy);
                    }, () => {}, { enableHighAccuracy: true, timeout: 20000, maximumAge: 5000 });
                }
            }
        } catch {
            // Aktif yolculuk bilgisi alınamazsa rota ekranı normal açılır.
        }
    }
    restoreActiveJourney();

    // Gerçek kullanıcı araması ve arkadaşlık istekleri.
    const userSearchBtn = document.getElementById('usernameSearchBtn');
    const userSearchInput = document.getElementById('usernameSearchInput');
    const searchResultBox = document.getElementById('usernameSearchResult');
    const incomingRequests = document.getElementById('incomingFriendRequests');
    const friendsList = document.getElementById('friendsList');
    const outgoingRequests = document.getElementById('outgoingFriendRequests');
    let selectedRecipient = null;
    let selectedConversationId = null;
    let conversations = [];
    const conversationsList = document.getElementById('conversationsList');
    const chatPartnerName = document.getElementById('chatPartnerName');
    const chatPartnerHandle = document.getElementById('chatPartnerHandle');
    const chatSendBtn = document.getElementById('chatSendBtn');
    const unreadMessageBadge = document.getElementById('unreadMessageBadge');

    function openConversationWithUser(person) {
        selectedRecipient = person;
        selectedConversationId = null;
        const existing = conversations.find((item) => item.otherUsername === person.username);
        if (existing) selectedConversationId = existing.conversationId;
        chatPartnerName.textContent = person.fullName || person.username;
        chatPartnerHandle.textContent = `@${person.username}`;
        chatInput.disabled = false;
        chatSendBtn.disabled = false;
        chatMessages.replaceChildren();
        if (selectedConversationId) loadConversation(selectedConversationId);
        else {
            const empty = document.createElement('div');
            empty.className = 'chat-empty-state';
            empty.textContent = 'Henüz mesaj yok. İlk mesajı sen gönderebilirsin.';
            chatMessages.appendChild(empty);
        }
        openView('messages');
    }

    function renderConversationList() {
        const query = (document.getElementById('conversationSearchInput')?.value || '').trim().toLocaleLowerCase('tr-TR');
        conversationsList.replaceChildren();
        const visible = conversations.filter((item) => `${item.otherFullName || ''} ${item.otherUsername} ${item.lastMessage}`
            .toLocaleLowerCase('tr-TR').includes(query));
        if (!visible.length) {
            const empty = document.createElement('div');
            empty.className = 'chat-empty-state';
            empty.textContent = conversations.length ? 'Aramana uygun sohbet yok.' : 'Henüz gerçek bir mesajlaşma yok.';
            conversationsList.appendChild(empty);
        }
        visible.forEach((item) => {
            const button = document.createElement('button');
            button.type = 'button';
            button.className = 'conversation-item';
            button.setAttribute('aria-label', `${item.otherFullName || item.otherUsername} ile sohbeti aç`);
            const title = document.createElement('strong');
            title.textContent = item.otherFullName || item.otherUsername;
            const preview = document.createElement('span');
            preview.textContent = item.lastMessage;
            button.append(title, preview);
            if (Number(item.unreadCount) > 0) {
                const unread = document.createElement('span');
                unread.className = 'nav-badge';
                unread.textContent = String(item.unreadCount);
                button.appendChild(unread);
            }
            button.addEventListener('click', () => openConversationWithUser({
                username: item.otherUsername, fullName: item.otherFullName
            }));
            conversationsList.appendChild(button);
        });
        const unreadCount = conversations.reduce((sum, item) => sum + Number(item.unreadCount || 0), 0);
        unreadMessageBadge.textContent = String(unreadCount);
        unreadMessageBadge.hidden = unreadCount === 0;
    }

    async function refreshConversations() {
        const result = await apiRequest('/api/conversations');
        conversations = result.conversations;
        renderConversationList();
        if (selectedRecipient) {
            const current = conversations.find((item) => item.otherUsername === selectedRecipient.username);
            if (current) selectedConversationId = current.conversationId;
        }
    }

    async function loadConversation(conversationId) {
        const markReadParam = (preferences.readReceipts ?? true) ? '' : '?markRead=0';
        const result = await apiRequest(`/api/conversations/${conversationId}/messages${markReadParam}`);
        if (selectedConversationId !== conversationId) return;
        chatMessages.replaceChildren();
        result.messages.forEach((message) => {
            const bubble = document.createElement('div');
            bubble.className = `bubble ${message.senderId === currentUser.userId ? 'outgoing' : 'incoming'}`;
            bubble.appendChild(document.createTextNode(message.messageText));
            const meta = document.createElement('span');
            meta.className = 'bubble-meta';
            meta.textContent = new Date(message.sentAt).toLocaleString('tr-TR', { dateStyle: 'short', timeStyle: 'short' });
            bubble.appendChild(meta);
            chatMessages.appendChild(bubble);
        });
        if (!result.messages.length) {
            const empty = document.createElement('div');
            empty.className = 'chat-empty-state';
            empty.textContent = 'Henüz mesaj yok. İlk mesajı sen gönderebilirsin.';
            chatMessages.appendChild(empty);
        }
        chatMessages.scrollTop = chatMessages.scrollHeight;
        await refreshConversations();
    }

    function renderRelationshipRow(container, person, label, actions = []) {
        const card = document.createElement('div');
        card.className = 'surface-card';
        card.style.cssText = 'display:flex;justify-content:space-between;align-items:center;gap:1rem;margin-top:0.75rem;';
        const details = document.createElement('div');
        const name = document.createElement('strong');
        name.textContent = person.fullName || person.username;
        const handle = document.createElement('div');
        handle.style.cssText = 'font-size:0.84rem;color:var(--text-secondary);';
        const statusText = person.status ? ` • ${({ on_route: 'Yoldayım', home_safe: 'Güvendeyim', at_campus: 'Kampüsteyim', busy: 'Meşgulüm' })[person.status] || ''}` : '';
        const onlineText = person.isOnline ? ' • Çevrimiçi' : '';
        handle.textContent = `@${person.username}${label ? ` • ${label}` : ''}${statusText}${onlineText}`;
        details.append(name, handle);
        const controls = document.createElement('div');
        controls.style.cssText = 'display:flex;gap:0.4rem;flex-wrap:wrap;';
        actions.forEach((action) => {
            const button = document.createElement('button');
            button.type = 'button';
            button.className = action.primary ? 'btn btn-primary' : 'btn btn-secondary';
            button.style.cssText = 'padding:0.4rem 0.8rem;font-size:0.82rem;';
            button.textContent = action.label;
            button.addEventListener('click', async () => {
                button.disabled = true;
                try {
                    await action.run();
                    await refreshFriendships();
                } catch (error) {
                    button.disabled = false;
                    window.alert(error.message);
                }
            });
            controls.appendChild(button);
        });
        card.append(details, controls);
        container.appendChild(card);
    }

    async function refreshFriendships() {
        try {
            const result = await apiRequest('/api/friendships');
            const statusResult = await apiRequest('/api/friend-statuses');
            const friendStatuses = new Map(statusResult.statuses.map((status) => [status.username, status]));
            const records = result.friendships;
            incomingRequests.replaceChildren();
            friendsList.replaceChildren();
            outgoingRequests.replaceChildren();

            const incoming = records.filter((item) => item.status === 'pending' && item.addresseeId === currentUser.userId);
            const outgoing = records.filter((item) => item.status === 'pending' && item.requesterId === currentUser.userId);
            const accepted = records.filter((item) => item.status === 'accepted');

            if (!incoming.length) incomingRequests.textContent = 'Bekleyen arkadaşlık isteği yok.';
            incoming.forEach((item) => renderRelationshipRow(incomingRequests, {
                fullName: item.requesterFullName,
                username: item.requesterUsername
            }, 'istek gönderdi', [
                { label: 'Kabul Et', primary: true, run: () => apiRequest(`/api/friendships/${item.friendshipId}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'accept' }) }) },
                { label: 'Reddet', run: () => apiRequest(`/api/friendships/${item.friendshipId}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'reject' }) }) }
            ]));

            if (!accepted.length) friendsList.textContent = 'Henüz arkadaş eklenmemiş.';
            accepted.forEach((item) => {
                const isRequester = item.requesterId === currentUser.userId;
                const otherPerson = isRequester
                    ? { fullName: item.addresseeFullName, username: item.addresseeUsername }
                    : { fullName: item.requesterFullName, username: item.requesterUsername };
                const statusInfo = friendStatuses.get(otherPerson.username);
                otherPerson.status = statusInfo?.status;
                otherPerson.isOnline = Boolean(statusInfo?.isOnline);
                renderRelationshipRow(friendsList, otherPerson, 'arkadaş', [
                    { label: 'Mesaj Gönder', primary: true, run: async () => openConversationWithUser(otherPerson) },
                    { label: 'Arkadaşlıktan Çıkar', run: () => apiRequest(`/api/friendships/${item.friendshipId}`, { method: 'DELETE' }) }
                ]);
            });

            if (!outgoing.length) outgoingRequests.textContent = 'Gönderilmiş bekleyen istek yok.';
            outgoing.forEach((item) => renderRelationshipRow(outgoingRequests, {
                fullName: item.addresseeFullName,
                username: item.addresseeUsername
            }, 'istek bekliyor', [
                { label: 'İsteği Geri Çek', run: () => apiRequest(`/api/friendships/${item.friendshipId}`, { method: 'DELETE' }) }
            ]));
        } catch (error) {
            [incomingRequests, friendsList, outgoingRequests].forEach((container) => {
                container.textContent = error.message;
            });
        }
    }

    if (userSearchBtn && userSearchInput && searchResultBox) {
        userSearchInput.addEventListener('keydown', (event) => {
            if (event.key === 'Enter') {
                event.preventDefault();
                userSearchBtn.click();
            }
        });
        userSearchBtn.addEventListener('click', async () => {
            const username = userSearchInput.value.trim();
            searchResultBox.replaceChildren();
            if (!username) {
                searchResultBox.textContent = 'Aramak için kullanıcı adını gir.';
                return;
            }
            userSearchBtn.disabled = true;
            try {
                const result = await apiRequest(`/api/users/search?username=${encodeURIComponent(username)}`);
                if (!result.users.length) {
                    searchResultBox.textContent = 'Bu kullanıcı bulunamadı.';
                    return;
                }
                const person = result.users[0];
                const card = document.createElement('div');
                card.className = 'surface-card';
                card.style.cssText = 'display:flex;justify-content:space-between;align-items:center;gap:1rem;';
                const info = document.createElement('div');
                const name = document.createElement('strong');
                name.textContent = person.fullName || person.username;
                const handle = document.createElement('div');
                handle.style.cssText = 'font-size:0.84rem;color:var(--text-secondary);';
                handle.textContent = `@${person.username}`;
                info.append(name, handle);
                const addButton = document.createElement('button');
                addButton.type = 'button';
                addButton.className = 'btn btn-primary';
                addButton.textContent = 'Arkadaş Ekle';
                addButton.addEventListener('click', async () => {
                    addButton.disabled = true;
                    try {
                        await apiRequest('/api/friendships', {
                            method: 'POST',
                            headers: { 'Content-Type': 'application/json' },
                            body: JSON.stringify({ username: person.username })
                        });
                        addButton.textContent = 'İstek Gönderildi';
                        await refreshFriendships();
                    } catch (error) {
                        addButton.disabled = false;
                        addButton.textContent = error.message;
                    }
                });
                card.append(info, addButton);
                searchResultBox.appendChild(card);
            } catch (error) {
                searchResultBox.textContent = error.message;
            } finally {
                userSearchBtn.disabled = false;
            }
        });
    }
    refreshFriendships();

    document.getElementById('saveFriendStatusBtn')?.addEventListener('click', async (event) => {
        const button = event.currentTarget;
        const feedback = document.getElementById('friendStatusFeedback');
        button.disabled = true;
        try {
            const result = await apiRequest('/api/friend-status', {
                method: 'PUT', headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ status: document.getElementById('friendStatusSelect').value })
            });
            feedback.textContent = `Durum paylaşıldı; ${result.expiresInHours} saat sonra otomatik kalkar.`;
            await refreshFriendships();
        } catch (error) {
            feedback.textContent = error.message;
        } finally {
            button.disabled = false;
        }
    });

    // Özel Mesajlaşma (DM)
    const chatForm = document.getElementById('chatForm');
    const chatInput = document.getElementById('chatInput');
    const chatMessages = document.getElementById('chatMessages');

    if (chatForm && chatInput && chatMessages) {
        refreshConversations().catch((error) => { conversationsList.textContent = error.message; });
        let messageSocket = null;
        let refreshingMessages = false;
        let refreshPending = false;
        async function syncMessages() {
            if (document.hidden) return;
            if (refreshingMessages) { refreshPending = true; return; }
            refreshingMessages = true;
            try {
                await refreshConversations();
                if (selectedConversationId && document.getElementById('view-messages').classList.contains('active')) {
                    await loadConversation(selectedConversationId);
                }
            } catch (error) {
                conversationsList.textContent = error.message;
            } finally {
                refreshingMessages = false;
                if (refreshPending) {
                    refreshPending = false;
                    syncMessages();
                }
            }
        }
        const socketUrl = new URL(window.shewayApiUrl('/socket.io/socket.io.js'), window.location.href);
        if (socketUrl.origin === window.location.origin) {
            const script = document.createElement('script');
            script.src = socketUrl.href;
            script.onload = () => {
                if (typeof window.io !== 'function') return;
                messageSocket = window.io();
                messageSocket.on('conversations:changed', syncMessages);
                messageSocket.on('notifications:changed', loadNotifications);
                messageSocket.on('friendships:changed', refreshFriendships);
                messageSocket.on('connect', syncMessages);
            };
            document.head.appendChild(script);
        }
        // Ayrı bir geliştirme adresinde veya bağlantı kesildiğinde listeyi aralıklarla yenile.
        window.setInterval(() => { if (!messageSocket?.connected) syncMessages(); }, 15000);
        document.addEventListener('visibilitychange', () => { if (!document.hidden) syncMessages(); });
        document.getElementById('conversationSearchInput')?.addEventListener('input', renderConversationList);
        chatForm.addEventListener('submit', async (e) => {
            e.preventDefault();
            const text = chatInput.value.trim();
            if (!text || !selectedRecipient) return;
            chatSendBtn.disabled = true;
            try {
                const result = await apiRequest('/api/messages', {
                    method: 'POST', headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ recipientUsername: selectedRecipient.username, messageText: text })
                });
                chatInput.value = '';
                selectedConversationId = result.conversationId;
                await refreshConversations();
                await loadConversation(result.conversationId);
            } catch (error) {
                window.alert(error.message);
            } finally {
                chatSendBtn.disabled = false;
            }
        });
    }

    // Acil Durum (YARDIM ET) & Onay
    const sosBtn = document.getElementById('triggerSosBtn');
    const sosActivePanel = document.getElementById('sosActivePanel');
    const cancelSosBtn = document.getElementById('cancelSosBtn');
    const sosSmsContact = document.getElementById('sosSmsContact');
    const smsFallbackBtn = document.getElementById('smsFallbackBtn');
    const retrySosLocationBtn = document.getElementById('retrySosLocationBtn');
    let activeSosId = null;
    let activeSosPoint = null;
    let sosCreating = false;
    let sosAttempt = 0;

    function getSosPosition() {
        return new Promise((resolve) => {
            if (!navigator.geolocation) { resolve(null); return; }
            try {
                navigator.geolocation.getCurrentPosition(
                    (position) => resolve([position.coords.latitude, position.coords.longitude]),
                    () => resolve(null),
                    { enableHighAccuracy: true, timeout: 10000, maximumAge: 0 }
                );
            } catch { resolve(null); }
        });
    }

    async function updateSosLocation(sosId, initialNotificationFailed = false, positionPromise = getSosPosition()) {
        const feedback = document.getElementById('sosCoords');
        retrySosLocationBtn.hidden = true;
        feedback.textContent = 'SOS kaydedildi. Güncel konum alınıyor. 112 otomatik aranmadı.';
        const point = await positionPromise;
        if (activeSosId !== sosId) return;
        if (!point) {
            feedback.textContent = initialNotificationFailed
                ? 'SOS kaydedildi ancak bildirim gönderilemedi ve konum alınamadı. 112 otomatik aranmadı.'
                : 'SOS kaydedildi. Konum alınamadı. 112 otomatik aranmadı.';
            retrySosLocationBtn.hidden = false;
            return;
        }
        activeSosPoint = point;
        try {
            const result = await apiRequest(`/api/sos/${sosId}/location`, {
                method: 'PATCH', headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ latitude: point[0], longitude: point[1] })
            });
            feedback.textContent = result.notificationFailed
                ? 'Konum kaydedildi ancak bildirim gönderilemedi. SMS ile paylaşabilirsin.'
                : result.notifiedCount
                ? 'SOS konumu kaydedildi ve bağlı acil kişilerine bildirildi. 112 otomatik aranmadı.'
                : 'SOS konumu kaydedildi. SMS ile paylaşabilirsin. 112 otomatik aranmadı.';
            loadSosHistory();
        } catch {
            feedback.textContent = 'SOS kaydedildi, konum sunucuya iletilemedi. SMS ile paylaşabilirsin.';
            retrySosLocationBtn.hidden = false;
        }
    }
    retrySosLocationBtn?.addEventListener('click', async () => {
        if (activeSosId) { updateSosLocation(activeSosId); return; }
        const attempt = sosAttempt;
        const point = await getSosPosition();
        if (attempt !== sosAttempt) return;
        activeSosPoint = point;
        document.getElementById('sosCoords').textContent = point
            ? 'Konum alındı. SMS ile paylaşabilirsin. SOS sunucuya kaydedilmedi.'
            : 'Konum alınamadı. SOS sunucuya kaydedilmedi.';
        retrySosLocationBtn.hidden = Boolean(point);
    });

    async function loadSosSmsContacts() {
        if (!sosSmsContact || !smsFallbackBtn) return;
        sosSmsContact.disabled = true;
        smsFallbackBtn.disabled = true;
        try {
            let contacts;
            try {
                contacts = (await apiRequest('/api/emergency-contacts')).contacts;
            } catch {
                contacts = JSON.parse(sessionStorage.getItem(`sheway.emergencyContacts.${currentUser.userId}`) || '[]');
            }
            contacts.sort((a, b) => a.priorityOrder - b.priorityOrder);
            sosSmsContact.replaceChildren();
            contacts.forEach((contact) => {
                const option = document.createElement('option');
                option.value = contact.phone;
                option.textContent = `${contact.priorityOrder}. ${contact.contactName}`;
                sosSmsContact.appendChild(option);
            });
            if (!contacts.length) sosSmsContact.add(new Option('Önce acil durum kişisi ekle', ''));
            sosSmsContact.disabled = !contacts.length;
            smsFallbackBtn.disabled = !contacts.length;
        } catch (error) {
            sosSmsContact.replaceChildren(new Option(error.message, ''));
        }
    }

    const sosHistoryList = document.getElementById('sosHistoryList');
    const refreshSosHistoryBtn = document.getElementById('refreshSosHistoryBtn');
    async function loadSosHistory() {
        if (!sosHistoryList) return;
        sosHistoryList.textContent = 'Geçmiş yükleniyor…';
        if (refreshSosHistoryBtn) refreshSosHistoryBtn.disabled = true;
        try {
            const result = await apiRequest('/api/sos/history');
            sosHistoryList.replaceChildren();
            if (!result.history.length) {
                sosHistoryList.textContent = 'Henüz acil durum kaydın yok.';
                return;
            }
            const triggers = { button: 'Yardım Et düğmesi', shake: 'Sallama', voice: 'Sesli algılama' };
            const statuses = { active: 'Etkin', cancelled: 'İptal edildi', resolved: 'Sonlandırıldı' };
            result.history.forEach((entry) => {
                const card = document.createElement('article');
                card.className = 'sos-history-item';
                const title = document.createElement('strong');
                title.textContent = `${triggers[entry.triggerType] || 'SOS'} · ${statuses[entry.status] || entry.status}`;
                const details = document.createElement('p');
                const date = new Date(entry.triggeredAt).toLocaleString('tr-TR');
                details.textContent = `${date} · ${entry.latitude == null || entry.longitude == null ? 'Konum kaydı yok' : 'Konum kaydedildi'}`;
                card.append(title, details);
                sosHistoryList.appendChild(card);
            });
        } catch (error) {
            sosHistoryList.textContent = error.message;
        } finally {
            if (refreshSosHistoryBtn) refreshSosHistoryBtn.disabled = false;
        }
    }
    refreshSosHistoryBtn?.addEventListener('click', loadSosHistory);

    async function createSosRecord(triggerType) {
        const feedback = document.getElementById('sosCoords');
        if (sosCreating || activeSosId) return;
        sosCreating = true;
        const attempt = ++sosAttempt;
        activeSosPoint = null;
        const positionPromise = getSosPosition().then((point) => {
            if (attempt === sosAttempt) activeSosPoint = point;
            return point;
        });
        if (sosBtn) sosBtn.disabled = true;
        if (cancelSosBtn) cancelSosBtn.disabled = true;
        feedback.textContent = 'SOS kaydı oluşturuluyor…';
        loadSosSmsContacts();
        try {
            const result = await apiRequest('/api/sos/trigger', {
                method: 'POST', headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    triggerType,
                    latitude: null,
                    longitude: null
                })
            });
            activeSosId = result.sosId;
            const sosId = activeSosId;
            loadSosHistory();
            updateSosLocation(sosId, result.notificationFailed, positionPromise);
        } catch (error) {
            feedback.textContent = `${error.message} SOS sunucuya kaydedilmedi. SMS yedeğini kullanabilirsin.`;
            retrySosLocationBtn.hidden = false;
            if (sosBtn) sosBtn.disabled = false;
        } finally {
            sosCreating = false;
            if (cancelSosBtn) cancelSosBtn.disabled = false;
        }
    }

    if (sosBtn && sosActivePanel) {
        sosBtn.addEventListener('click', () => {
            sosActivePanel.style.display = 'block';
            createSosRecord('button');
        });
    }

    if (cancelSosBtn && sosActivePanel) {
        cancelSosBtn.addEventListener('click', async () => {
            if (sosCreating) return;
            cancelSosBtn.disabled = true;
            try {
                if (activeSosId) await apiRequest(`/api/sos/${activeSosId}/cancel`, { method: 'PATCH' });
            } catch (error) {
                document.getElementById('sosCoords').textContent = error.message;
                cancelSosBtn.disabled = false;
                return;
            }
            activeSosId = null;
            activeSosPoint = null;
            sosAttempt += 1;
            if (sosBtn) sosBtn.disabled = false;
            sosActivePanel.style.display = 'none';
            loadSosHistory();
        });
    }

    smsFallbackBtn?.addEventListener('click', () => {
        const phone = sosSmsContact?.value.replace(/[^\d+]/g, '');
        if (!phone) return;
        smsFallbackBtn.disabled = true;
        const point = activeSosPoint;
        const mapLink = point ? `https://maps.google.com/?q=${point[0]},${point[1]}` : 'Konum alınamadı';
        const message = `YARDIM! Konumumu paylaşmak istiyorum: ${mapLink}`;
        window.location.href = `sms:${phone}?body=${encodeURIComponent(message)}`;
        smsFallbackBtn.disabled = false;
    });

    const armShakeSosBtn = document.getElementById('armShakeSosBtn');
    const disableShakeSosBtn = document.getElementById('disableShakeSosBtn');
    const shakeSosStatus = document.getElementById('shakeSosStatus');
    let shakeSosArmed = false;
    let shakeTimes = [];
    let previousAcceleration = null;
    let lastShakeAt = 0;
    function onDeviceMotion(event) {
        const acceleration = event.acceleration;
        let impulse = 0;
        if (acceleration && [acceleration.x, acceleration.y, acceleration.z].every(Number.isFinite)) {
            impulse = Math.hypot(acceleration.x, acceleration.y, acceleration.z);
        } else {
            const gravity = event.accelerationIncludingGravity;
            if (!gravity || ![gravity.x, gravity.y, gravity.z].every(Number.isFinite)) return;
            const current = [gravity.x, gravity.y, gravity.z];
            if (previousAcceleration) impulse = Math.hypot(...current.map((value, index) => value - previousAcceleration[index]));
            previousAcceleration = current;
        }
        const now = Date.now();
        if (impulse < 13 || now - lastShakeAt < 350) return;
        lastShakeAt = now;
        shakeTimes = shakeTimes.filter((time) => now - time < 2500);
        shakeTimes.push(now);
        if (shakeTimes.length >= 3 && shakeSosArmed) {
            shakeSosArmed = false;
            window.removeEventListener('devicemotion', onDeviceMotion);
            disableShakeSosBtn.disabled = true;
            armShakeSosBtn.disabled = false;
            shakeSosStatus.textContent = 'Üç hareket algılandı. Sessiz SOS kaydı gönderiliyor.';
            sosActivePanel.style.display = 'block';
            createSosRecord('shake');
        }
    }
    armShakeSosBtn?.addEventListener('click', async () => {
        try {
            if (!('DeviceMotionEvent' in window)) throw new Error('Bu tarayıcı hareket algılayıcısını desteklemiyor.');
            if (typeof DeviceMotionEvent.requestPermission === 'function') {
                const permission = await DeviceMotionEvent.requestPermission();
                if (permission !== 'granted') throw new Error('Hareket algılayıcısı izni verilmedi.');
            }
            shakeSosArmed = true;
            shakeTimes = [];
            window.addEventListener('devicemotion', onDeviceMotion);
            armShakeSosBtn.disabled = true;
            disableShakeSosBtn.disabled = false;
            shakeSosStatus.textContent = 'Salla SOS açık. Üç belirgin sallama sessiz SOS kaydı oluşturur; telefon kilitliyken çalışmaz.';
        } catch (error) {
            shakeSosStatus.textContent = error.message;
        }
    });
    disableShakeSosBtn?.addEventListener('click', () => {
        shakeSosArmed = false;
        shakeTimes = [];
        window.removeEventListener('devicemotion', onDeviceMotion);
        disableShakeSosBtn.disabled = true;
        armShakeSosBtn.disabled = false;
        shakeSosStatus.textContent = 'Salla SOS kapatıldı.';
    });

    const decoyOverlay = document.getElementById('decoyOverlay');
    const decoyDisplay = document.getElementById('decoyDisplay');
    const decoyTitle = document.getElementById('decoyTitle');
    const decoyKeys = document.getElementById('decoyKeys');
    let decoyValue = '0';
    let decoyStored = null;
    let decoyOperator = null;
    let decoyExitTaps = 0;
    let decoyExitTimer = null;
    const calculatorButtons = [
        ['C', 'clear'], ['±', 'sign'], ['%', 'percent'], ['÷', 'operator'],
        ['7', 'digit'], ['8', 'digit'], ['9', 'digit'], ['×', 'operator'],
        ['4', 'digit'], ['5', 'digit'], ['6', 'digit'], ['−', 'operator'],
        ['1', 'digit'], ['2', 'digit'], ['3', 'digit'], ['+', 'operator'],
        ['0', 'digit'], ['.', 'decimal'], ['=', 'equals']
    ];
    calculatorButtons.forEach(([label, action]) => {
        const button = document.createElement('button');
        button.type = 'button';
        button.textContent = label;
        button.dataset.action = action;
        button.addEventListener('click', () => {
            if (action === 'clear') { decoyValue = '0'; decoyStored = null; decoyOperator = null; }
            else if (action === 'digit') decoyValue = decoyValue === '0' ? label : `${decoyValue}${label}`;
            else if (action === 'decimal' && !decoyValue.includes('.')) decoyValue += '.';
            else if (action === 'sign') decoyValue = String(-Number(decoyValue));
            else if (action === 'percent') decoyValue = String(Number(decoyValue) / 100);
            else if (action === 'operator') { decoyStored = Number(decoyValue); decoyOperator = label; decoyValue = '0'; }
            else if (action === 'equals' && decoyStored !== null) {
                const right = Number(decoyValue);
                const operations = { '+': (a, b) => a + b, '−': (a, b) => a - b, '×': (a, b) => a * b, '÷': (a, b) => b === 0 ? 0 : a / b };
                decoyValue = String(operations[decoyOperator]?.(decoyStored, right) ?? right);
                decoyStored = null;
                decoyOperator = null;
            }
            decoyDisplay.textContent = decoyValue.slice(0, 16);
        });
        decoyKeys.appendChild(button);
    });
    document.getElementById('openDecoyBtn')?.addEventListener('click', () => { decoyOverlay.hidden = false; });
    decoyTitle.addEventListener('click', () => {
        decoyExitTaps += 1;
        clearTimeout(decoyExitTimer);
        decoyExitTimer = setTimeout(() => { decoyExitTaps = 0; }, 1800);
        if (decoyExitTaps >= 3) {
            decoyOverlay.hidden = true;
            decoyExitTaps = 0;
        }
    });
    document.addEventListener('keydown', (event) => {
        if (event.key === 'Escape' && !decoyOverlay.hidden) decoyOverlay.hidden = true;
    });

    const startSirenBtn = document.getElementById('startSirenBtn');
    const stopSirenBtn = document.getElementById('stopSirenBtn');
    let sirenContext = null;
    let sirenInterval = null;
    function stopSiren() {
        clearInterval(sirenInterval);
        sirenInterval = null;
        document.body.classList.remove('siren-active');
        startSirenBtn.disabled = false;
        stopSirenBtn.disabled = true;
        sirenContext?.close().catch(() => {});
        sirenContext = null;
    }
    startSirenBtn?.addEventListener('click', async () => {
        const AudioContextClass = window.AudioContext || window.webkitAudioContext;
        if (!AudioContextClass) {
            shakeSosStatus.textContent = 'Bu tarayıcı sesli uyarıyı desteklemiyor.';
            return;
        }
        sirenContext = new AudioContextClass();
        await sirenContext.resume();
        const tones = [740, 980];
        let toneIndex = 0;
        sirenInterval = window.setInterval(() => {
            const oscillator = sirenContext.createOscillator();
            const gain = sirenContext.createGain();
            oscillator.type = 'sawtooth';
            oscillator.frequency.value = tones[toneIndex++ % tones.length];
            gain.gain.value = 0.16;
            oscillator.connect(gain);
            gain.connect(sirenContext.destination);
            oscillator.start();
            oscillator.stop(sirenContext.currentTime + 0.28);
        }, 420);
        document.body.classList.add('siren-active');
        startSirenBtn.disabled = true;
        stopSirenBtn.disabled = false;
    });
    stopSirenBtn?.addEventListener('click', stopSiren);
    document.addEventListener('visibilitychange', () => { if (document.hidden) stopSiren(); });

    // Sesli Acil Durum Algılama (YARDIM / İMDAT)
    const startVoiceBtn = document.getElementById('startVoiceBtn');
    const stopVoiceBtn = document.getElementById('stopVoiceBtn');
    const micStatusLabel = document.getElementById('micStatusLabel');
    const voiceAlertBox = document.getElementById('voiceAlertBox');
    const voiceHistoryList = document.getElementById('voiceHistoryList');

    const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
    let recognition = null;
    let voiceRequested = false;
    let voiceRestartTimer = null;

    function stopVoiceListening() {
        voiceRequested = false;
        clearTimeout(voiceRestartTimer);
        if (recognition) {
            try { recognition.stop(); } catch { /* Dinleme zaten durmuş olabilir. */ }
            recognition = null;
        }
        micStatusLabel.textContent = 'Mikrofon Kapalı';
        startVoiceBtn.disabled = false;
        stopVoiceBtn.disabled = true;
    }

    let lastVoiceSosAt = 0;
    function triggerKeywordDetected(word, isSimulation = false) {
        if (!voiceAlertBox) return;
        voiceAlertBox.style.display = 'block';
        document.getElementById('detectedWordText').textContent = word;
        const item = document.createElement('li');
        item.textContent = `${new Date().toLocaleTimeString('tr-TR')} — "${word}" algılandı`;
        if (isSimulation) item.textContent += ' (ekran testi)';
        if (voiceHistoryList.firstElementChild?.textContent === 'Henüz kayıtlı algılama yok.') voiceHistoryList.replaceChildren();
        voiceHistoryList.prepend(item);
        while (voiceHistoryList.children.length > 30) voiceHistoryList.lastElementChild.remove();
        if (!isSimulation && Date.now() - lastVoiceSosAt > 60000) {
            lastVoiceSosAt = Date.now();
            sosActivePanel.style.display = 'block';
            createSosRecord('voice');
        }
    }

    if (startVoiceBtn) {
        startVoiceBtn.addEventListener('click', () => {
            if (!SpeechRecognition) {
                micStatusLabel.textContent = 'Bu tarayıcı ses tanımayı desteklemiyor.';
                return;
            }
            if (voiceRequested) return;
            voiceRequested = true;
            startVoiceBtn.disabled = true;
            stopVoiceBtn.disabled = false;
            micStatusLabel.textContent = 'Mikrofon izni bekleniyor…';
            const session = new SpeechRecognition();
            recognition = session;
            session.lang = 'tr-TR';
            session.continuous = true;
            session.interimResults = false;
            session.onstart = () => {
                if (recognition === session) micStatusLabel.textContent = 'Dinleme aktif';
            };
            session.onresult = (event) => {
                for (let index = event.resultIndex; index < event.results.length; index += 1) {
                    if (!event.results[index].isFinal) continue;
                    const transcript = event.results[index][0].transcript.toLocaleUpperCase('tr-TR');
                    if (transcript.includes('YARDIM')) triggerKeywordDetected('YARDIM');
                    if (transcript.includes('İMDAT') || transcript.includes('IMDAT')) triggerKeywordDetected('İMDAT');
                }
            };
            session.onerror = (event) => {
                if (recognition !== session) return;
                if (event.error === 'not-allowed' || event.error === 'audio-capture' || event.error === 'service-not-allowed') {
                    stopVoiceListening();
                    micStatusLabel.textContent = 'Mikrofon izni veya ses tanıma hizmeti kullanılamıyor.';
                }
            };
            session.onend = () => {
                if (!voiceRequested || recognition !== session || document.hidden) return;
                micStatusLabel.textContent = 'Dinleme yeniden başlatılıyor…';
                voiceRestartTimer = setTimeout(() => {
                    if (!voiceRequested || recognition !== session) return;
                    try { session.start(); } catch { stopVoiceListening(); }
                }, 700);
            };
            try { session.start(); } catch {
                stopVoiceListening();
                micStatusLabel.textContent = 'Sesli dinleme başlatılamadı.';
            }
        });
    }

    if (stopVoiceBtn) {
        stopVoiceBtn.addEventListener('click', stopVoiceListening);
    }
    const dismissVoiceAlertBtn = document.getElementById('dismissVoiceAlertBtn');
    if (dismissVoiceAlertBtn && voiceAlertBox) {
        dismissVoiceAlertBtn.addEventListener('click', () => {
            voiceAlertBox.style.display = 'none';
        });
    }
    document.addEventListener('visibilitychange', () => { if (document.hidden && voiceRequested) stopVoiceListening(); });

    const simKeywordBtn = document.getElementById('simulateKeywordBtn');
    if (simKeywordBtn) {
        simKeywordBtn.addEventListener('click', () => triggerKeywordDetected('YARDIM', true));
    }

    // Simüle Edilmiş Sahte Arama
    const startFakeCallBtn = document.getElementById('startFakeCallBtn');
    const incomingCallBox = document.getElementById('incomingCallBox');
    const activeCallBox = document.getElementById('activeCallBox');
    const answerFakeCallBtn = document.getElementById('answerFakeCallBtn');
    const declineFakeCallBtn = document.getElementById('declineFakeCallBtn');
    const endFakeCallBtn = document.getElementById('endFakeCallBtn');
    let callTimerInterval = null;
    let callDelayTimeout = null;
    let callCountdownInterval = null;
    const callUserAgent = `${navigator.userAgent} ${navigator.platform || ''}`;
    const callPlatform = /iPhone|iPad|iPod/i.test(callUserAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)
        ? 'ios' : /Android/i.test(callUserAgent) ? 'android' : 'web';
    [incomingCallBox, activeCallBox].filter(Boolean).forEach((box) => box.classList.add(`call-platform-${callPlatform}`));
    if (callPlatform !== 'web') {
        document.querySelector('#view-fakecall .view-header p').textContent =
            `Bu cihaz için ${callPlatform === 'ios' ? 'iPhone' : 'Android'} tarzı arama simülasyonu hazır.`;
    }

    function closeCallScreens() {
        clearTimeout(callDelayTimeout);
        clearInterval(callTimerInterval);
        clearInterval(callCountdownInterval);
        incomingCallBox.style.display = 'none';
        activeCallBox.style.display = 'none';
        startFakeCallBtn.disabled = false;
        document.getElementById('fakeCallFeedback').textContent = '';
    }

    if (startFakeCallBtn) {
        const fakeCallerInput = document.getElementById('fakeCallerName');
        const fakeCallerPreview = document.getElementById('fakeCallerPreview');
        const fakeCallFeedback = document.getElementById('fakeCallFeedback');
        fakeCallerInput.addEventListener('input', () => {
            fakeCallerPreview.textContent = fakeCallerInput.value.trim() || 'Anne';
        });
        startFakeCallBtn.addEventListener('click', () => {
            const callerName = fakeCallerInput.value.trim() || 'Anne';
            const delaySec = 3;
            clearTimeout(callDelayTimeout);
            clearInterval(callTimerInterval);
            clearInterval(callCountdownInterval);
            startFakeCallBtn.disabled = true;
            let remaining = delaySec;
            fakeCallFeedback.textContent = `Sahte arama hazırlanıyor… ${remaining}`;
            document.getElementById('incomingCallerDisplay').textContent = callerName;
            document.getElementById('activeCallerDisplay').textContent = callerName;

            callDelayTimeout = setTimeout(() => {
                clearInterval(callCountdownInterval);
                fakeCallFeedback.textContent = '';
                incomingCallBox.style.display = 'flex';
                activeCallBox.style.display = 'none';
            }, delaySec * 1000);
            callCountdownInterval = setInterval(() => {
                remaining -= 1;
                if (remaining > 0) fakeCallFeedback.textContent = `Sahte arama hazırlanıyor… ${remaining}`;
            }, 1000);
        });
    }

    if (answerFakeCallBtn) {
        answerFakeCallBtn.addEventListener('click', () => {
            incomingCallBox.style.display = 'none';
            activeCallBox.style.display = 'flex';
            let sec = 0;
            const timerEl = document.getElementById('callDurationTimer');
            clearInterval(callTimerInterval);
            callTimerInterval = setInterval(() => {
                sec += 1;
                const m = String(Math.floor(sec / 60)).padStart(2, '0');
                const s = String(sec % 60).padStart(2, '0');
                timerEl.textContent = `${m}:${s}`;
            }, 1000);
        });
    }

    if (declineFakeCallBtn) {
        declineFakeCallBtn.addEventListener('click', closeCallScreens);
    }

    if (endFakeCallBtn) {
        endFakeCallBtn.addEventListener('click', () => {
            closeCallScreens();
        });
    }

    // Acil durum kişilerini hesaba bağlı olarak yönet.
    const addEmergencyForm = document.getElementById('addEmergencyForm');
    const emergencyList = document.getElementById('emergencyContactsList');
    const emergencyFeedback = document.getElementById('emergencyContactsFeedback');

    async function loadEmergencyContacts() {
        try {
            const result = await apiRequest('/api/emergency-contacts');
            const friendResult = await apiRequest('/api/friendships').catch(() => ({ friendships: [] }));
            const friends = friendResult.friendships.filter((item) => item.status === 'accepted').map((item) =>
                item.requesterId === currentUser.userId
                    ? { id: item.addresseeId, name: item.addresseeFullName || item.addresseeUsername, username: item.addresseeUsername }
                    : { id: item.requesterId, name: item.requesterFullName || item.requesterUsername, username: item.requesterUsername }
            );
            sessionStorage.setItem(`sheway.emergencyContacts.${currentUser.userId}`, JSON.stringify(
                result.contacts.map(({ contactName, phone, priorityOrder }) => ({ contactName, phone, priorityOrder }))
            ));
            const summary = document.getElementById('emergencyContactsSummary');
            const saveButton = document.getElementById('saveEmergencyContactBtn');
            const prioritySelect = document.getElementById('emPrio');
            const usedPriorities = new Set(result.contacts.map((contact) => Number(contact.priorityOrder)));
            if (summary) summary.textContent = `${result.contacts.length} / 3 kişi kayıtlı · Öncelik sırası arama ve SMS yedeğinde kullanılır.`;
            Array.from(prioritySelect.options).forEach((option) => {
                option.disabled = usedPriorities.has(Number(option.value));
            });
            const nextPriority = [1, 2, 3].find((priority) => !usedPriorities.has(priority));
            if (nextPriority) prioritySelect.value = String(nextPriority);
            saveButton.disabled = !nextPriority;
            saveButton.textContent = nextPriority ? 'Kişiyi kaydet' : 'Kişi listesi dolu';
            emergencyList.replaceChildren();
            if (!result.contacts.length) {
                const empty = document.createElement('div');
                empty.className = 'contacts-empty-state';
                empty.textContent = 'Henüz kişi eklemedin. İlk sıraya en hızlı ulaşabileceğin kişiyi yaz.';
                emergencyList.appendChild(empty);
                return;
            }
            result.contacts.forEach((contact) => {
                const card = document.createElement('article');
                card.className = 'emergency-contact-card';
                const info = document.createElement('div');
                info.className = 'emergency-contact-info';
                const heading = document.createElement('div');
                heading.className = 'emergency-contact-heading';
                const name = document.createElement('strong');
                name.textContent = contact.contactName;
                const priority = document.createElement('span');
                priority.className = `emergency-priority priority-${contact.priorityOrder}`;
                priority.textContent = `${contact.priorityOrder}. sıra`;
                heading.append(name, priority);
                const details = document.createElement('p');
                details.className = 'emergency-contact-details';
                details.textContent = `${contact.relationship || 'Yakın'} · ${contact.phone}`;
                info.append(heading, details);
                const actions = document.createElement('div');
                actions.className = 'emergency-contact-actions';
                const callButton = document.createElement('a');
                callButton.className = 'btn btn-secondary';
                callButton.href = `tel:${contact.phone.replace(/[^\d+]/g, '')}`;
                callButton.textContent = 'Ara';
                callButton.setAttribute('aria-label', `${contact.contactName} kişisini ara`);
                const removeButton = document.createElement('button');
                removeButton.type = 'button';
                removeButton.className = 'btn btn-secondary';
                removeButton.textContent = 'Sil';
                removeButton.setAttribute('aria-label', `${contact.contactName} kişisini sil`);
                removeButton.addEventListener('click', async () => {
                    removeButton.disabled = true;
                    try {
                        await apiRequest(`/api/emergency-contacts/${contact.contactId}`, { method: 'DELETE' });
                        await loadEmergencyContacts();
                    } catch (error) {
                        removeButton.disabled = false;
                        emergencyFeedback.className = 'feedback-box error';
                        emergencyFeedback.textContent = error.message;
                    }
                });
                actions.append(callButton, removeButton);
                card.append(info, actions);
                const linkControls = document.createElement('div');
                linkControls.className = 'contact-link-controls';
                const linkLabel = document.createElement('label');
                linkLabel.className = 'field-label';
                linkLabel.htmlFor = `contactLink-${contact.contactId}`;
                linkLabel.textContent = 'SheWay hesabı';
                const linkSelect = document.createElement('select');
                linkSelect.id = linkLabel.htmlFor;
                linkSelect.className = 'select-field';
                linkSelect.add(new Option('Hesap bağlı değil', ''));
                friends.forEach((friend) => linkSelect.add(new Option(`${friend.name} (@${friend.username})`, String(friend.id))));
                if (contact.linkedUserId && !friends.some((friend) => friend.id === contact.linkedUserId)) {
                    linkSelect.add(new Option('Bağlı hesap (arkadaş listesinde yok)', String(contact.linkedUserId)));
                }
                linkSelect.value = contact.linkedUserId ? String(contact.linkedUserId) : '';
                const linkButton = document.createElement('button');
                linkButton.type = 'button';
                linkButton.className = 'btn btn-secondary';
                linkButton.textContent = 'Eşleştirmeyi kaydet';
                linkButton.addEventListener('click', async () => {
                    linkButton.disabled = true;
                    try {
                        await apiRequest(`/api/emergency-contacts/${contact.contactId}/linked-account`, {
                            method: 'PUT', headers: { 'Content-Type': 'application/json' },
                            body: JSON.stringify({ linkedUserId: linkSelect.value ? Number(linkSelect.value) : null })
                        });
                        emergencyFeedback.className = 'feedback-box success';
                        emergencyFeedback.textContent = 'Kişinin SheWay hesabı eşleştirmesi güncellendi.';
                        await loadEmergencyContacts();
                    } catch (error) {
                        emergencyFeedback.className = 'feedback-box error';
                        emergencyFeedback.textContent = error.message;
                    } finally { linkButton.disabled = false; }
                });
                linkControls.append(linkLabel, linkSelect, linkButton);
                card.appendChild(linkControls);
                emergencyList.appendChild(card);
            });
        } catch (error) {
            emergencyList.replaceChildren();
            const message = document.createElement('div');
            message.className = 'contacts-empty-state';
            message.textContent = error.message;
            emergencyList.appendChild(message);
        }
    }

    if (addEmergencyForm && emergencyList) {
        addEmergencyForm.addEventListener('submit', async (event) => {
            event.preventDefault();
            const submitButton = addEmergencyForm.querySelector('[type="submit"]');
            submitButton.disabled = true;
            emergencyFeedback.className = 'feedback-box';
            emergencyFeedback.textContent = '';
            try {
                await apiRequest('/api/emergency-contacts', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        contactName: document.getElementById('emName').value.trim(),
                        phone: document.getElementById('emPhone').value.trim(),
                        relationship: document.getElementById('emRel').value.trim(),
                        priorityOrder: Number(document.getElementById('emPrio').value)
                    })
                });
                addEmergencyForm.reset();
                emergencyFeedback.className = 'feedback-box success';
                emergencyFeedback.textContent = 'Kişi güven çemberine eklendi.';
                await loadEmergencyContacts();
            } catch (error) {
                emergencyFeedback.className = 'feedback-box error';
                emergencyFeedback.textContent = error.message;
            } finally {
                submitButton.disabled = false;
            }
        });
    }
    loadEmergencyContacts();

    // Profil ve kan grubu tercihlerini sunucuya kaydet.
    const saveProfileBtn = document.getElementById('saveProfileBtn');
    const profileSavedMsg = document.getElementById('profileSavedMsg');
    document.getElementById('exportAccountDataBtn')?.addEventListener('click', async (event) => {
        const button = event.currentTarget;
        button.disabled = true;
        try {
            const response = await window.shewayApiFetch('/api/account/export');
            if (!response.ok) {
                const err = await response.json().catch(() => ({}));
                throw new Error(err.error || 'Veriler indirilemedi.');
            }
            const blob = await response.blob();
            const url = URL.createObjectURL(blob);
            const link = document.createElement('a');
            link.href = url;
            link.download = 'sheway-verilerim.json';
            document.body.appendChild(link);
            link.click();
            link.remove();
            URL.revokeObjectURL(url);
        } catch (error) {
            window.alert(error.message);
        } finally {
            button.disabled = false;
        }
    });

    const changePasswordForm = document.getElementById('changePasswordForm');
    if (changePasswordForm) {
        changePasswordForm.addEventListener('submit', async (event) => {
            event.preventDefault();
            const feedback = document.getElementById('changePasswordFeedback');
            const submitButton = document.getElementById('changePasswordBtn');
            submitButton.disabled = true;
            feedback.className = 'feedback-box pending';
            feedback.textContent = 'Güncelleniyor…';
            try {
                const result = await apiRequest('/api/auth/password/change', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        currentPassword: document.getElementById('currentPasswordInput').value,
                        newPassword: document.getElementById('newPasswordInput').value,
                        newPasswordConfirm: document.getElementById('newPasswordConfirmInput').value
                    })
                });
                changePasswordForm.reset();
                feedback.className = 'feedback-box success';
                feedback.textContent = result.message;
            } catch (error) {
                feedback.className = 'feedback-box error';
                feedback.textContent = error.message;
            } finally {
                submitButton.disabled = false;
            }
        });
    }

    const deleteAccountForm = document.getElementById('deleteAccountForm');
    if (deleteAccountForm) {
        deleteAccountForm.addEventListener('submit', async (event) => {
            event.preventDefault();
            const feedback = document.getElementById('deleteAccountFeedback');
            const submitButton = document.getElementById('deleteAccountBtn');
            submitButton.disabled = true;
            feedback.className = 'feedback-box pending';
            feedback.textContent = 'Hesap siliniyor…';
            try {
                await apiRequest('/api/account', {
                    method: 'DELETE',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        password: document.getElementById('deleteAccountPassword').value,
                        email: document.getElementById('deleteAccountEmail').value.trim(),
                        confirmation: document.getElementById('deleteAccountConfirm').value.trim()
                    })
                });
                sessionStorage.removeItem(`sheway.emergencyContacts.${currentUser.userId}`);
                sessionStorage.removeItem('sheway.lastRoute');
                window.location.replace('index.html');
            } catch (error) {
                feedback.className = 'feedback-box error';
                feedback.textContent = error.message;
                submitButton.disabled = false;
            }
        });
    }
    if (saveProfileBtn && profileSavedMsg) {
        saveProfileBtn.addEventListener('click', async () => {
            const payload = {
                fullName: document.getElementById('profileFullName').value.trim(),
                username: document.getElementById('profileUsername').value.trim(),
                phone: document.getElementById('profilePhone').value.trim(),
                bloodGroup: document.getElementById('bloodTypeSelect').value,
                shareBloodGroup: document.getElementById('shareBloodGroup').checked
            };
            saveProfileBtn.disabled = true;
            profileSavedMsg.className = 'feedback-box pending';
            profileSavedMsg.textContent = 'Kaydediliyor…';
            try {
                const response = await window.shewayApiFetch('/api/profile', {
                    method: 'PUT',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify(payload)
                });
                const result = await response.json();
                if (!response.ok) throw new Error(result.error || 'Profil kaydedilemedi.');

                currentUser = result.user;
                document.getElementById('profileUsername').value = `@${currentUser.username}`;
                document.getElementById('currentUserName').textContent = currentUser.fullName || currentUser.username;
                document.getElementById('currentUsername').textContent = `@${currentUser.username}`;
                refreshProfileIdentity();
                profileSavedMsg.className = 'feedback-box success';
                profileSavedMsg.textContent = 'Profil bilgileri veritabanına kaydedildi.';
            } catch (error) {
                profileSavedMsg.className = 'feedback-box error';
                profileSavedMsg.textContent = error.message || 'Sunucuya ulaşılamadı.';
            } finally {
                saveProfileBtn.disabled = false;
            }
        });
    }
});
