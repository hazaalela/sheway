document.addEventListener('DOMContentLoaded', async () => {
    let currentUser;
    try {
        const response = await fetch('/api/auth/me', { credentials: 'same-origin' });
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
        document.getElementById('profileDisplayName').textContent = displayName;
        document.getElementById('profileDisplayHandle').textContent = `@${currentUser.username}`;
        document.getElementById('profileAvatar').textContent = displayName.trim().charAt(0).toLocaleUpperCase('tr-TR') || 'S';
    }
    refreshProfileIdentity();

    document.getElementById('logoutBtn').addEventListener('click', async () => {
        await fetch('/api/auth/logout', { method: 'POST', credentials: 'same-origin' });
        window.location.replace('auth.html?mode=login');
    });

    const preferenceKey = `sheway.preferences.${currentUser.userId}`;
    let preferences = {};
    try { preferences = JSON.parse(localStorage.getItem(preferenceKey) || '{}'); } catch { preferences = {}; }
    document.querySelectorAll('[data-setting]').forEach((input) => {
        input.checked = preferences[input.dataset.setting] ?? (input.dataset.setting === 'notifications' || input.dataset.setting === 'readReceipts');
        input.addEventListener('change', () => {
            preferences[input.dataset.setting] = input.checked;
            localStorage.setItem(preferenceKey, JSON.stringify(preferences));
        });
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
        const response = await fetch(url, { credentials: 'same-origin', ...options });
        const result = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(result.error || 'İstek tamamlanamadı.');
        return result;
    }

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
    let nearbyPlaces = [];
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

    function showCurrentPosition(point, accuracy, focusAllMaps = true) {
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
        loadNearbyPlaces(point);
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

    const routeForm = document.getElementById('routeForm');
    const routeDestinationInput = document.getElementById('routeDestinationInput');
    const routeStatus = document.getElementById('routeStatus');
    const routeMapStatus = document.getElementById('routeMapStatus');
    const routeResult = document.getElementById('routeResult');
    const calculateRouteBtn = document.getElementById('calculateRouteBtn');
    const routeMap = maps[2];
    let routeGeometryLayer = null;
    let destinationMarker = null;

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
        routeForm.addEventListener('submit', (event) => {
            event.preventDefault();
            const destination = routeDestinationInput.value.trim();
            if (destination.length < 2) {
                routeStatus.textContent = 'Bir varış noktası yaz.';
                return;
            }
            if (!navigator.geolocation) {
                routeStatus.textContent = 'Bu tarayıcı cihaz konumunu desteklemiyor.';
                return;
            }

            calculateRouteBtn.disabled = true;
            routeResult.hidden = true;
            routeStatus.textContent = 'Cihaz konumu alınıyor…';
            routeMapStatus.textContent = 'Rota hazırlanıyor…';
            navigator.geolocation.getCurrentPosition(async (position) => {
                const start = [position.coords.latitude, position.coords.longitude];
                showCurrentPosition(start, position.coords.accuracy, false);
                try {
                    const result = await apiRequest('/api/maps/route', {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({
                            destination,
                            latitude: position.coords.latitude,
                            longitude: position.coords.longitude
                        })
                    });
                    if (routeGeometryLayer) routeMap.removeLayer(routeGeometryLayer);
                    if (destinationMarker) routeMap.removeLayer(destinationMarker);
                    routeGeometryLayer = window.L.geoJSON(result.route.geometry, {
                        style: { color: '#315c46', weight: 6, opacity: 0.9 }
                    }).addTo(routeMap);
                    const destinationPoint = [
                        result.destinationPoint.latitude,
                        result.destinationPoint.longitude
                    ];
                    destinationMarker = window.L.marker(destinationPoint)
                        .bindPopup(result.destination).addTo(routeMap);
                    routeMap.fitBounds(routeGeometryLayer.getBounds(), { padding: [28, 28] });

                    const distance = result.route.distanceMeters;
                    const duration = result.route.durationSeconds;
                    document.getElementById('routeDestinationName').textContent = result.destination;
                    document.getElementById('routeDistance').textContent = `${(distance / 1000).toFixed(1)} km`;
                    document.getElementById('routeDuration').textContent = `${Math.max(1, Math.round(duration / 60))} dk (tahmini)`;
                    routeResult.hidden = false;
                    routeStatus.textContent = 'Yaya yol ağına göre rota çizildi.';
                    routeMapStatus.textContent = 'Rotan haritada gösteriliyor. Konum SheWay veritabanına kaydedilmedi.';
                } catch (error) {
                    routeStatus.textContent = error.message;
                    routeMapStatus.textContent = 'Rota çizilemedi. Varış yerini veya bağlantını kontrol edip yeniden dene.';
                } finally {
                    calculateRouteBtn.disabled = false;
                }
            }, (error) => {
                routeStatus.textContent = error.code === error.PERMISSION_DENIED
                    ? 'Konum izni verilmedi. Tarayıcıdan izin verip yeniden deneyebilirsin.'
                    : 'Cihaz konumu alınamadı. Konum ayarlarını kontrol edip yeniden dene.';
                routeMapStatus.textContent = routeStatus.textContent;
                calculateRouteBtn.disabled = false;
            }, { enableHighAccuracy: true, timeout: 15000, maximumAge: 0 });
        });
    }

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
        const result = await apiRequest(`/api/conversations/${conversationId}/messages`);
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
        handle.textContent = `@${person.username}${label ? ` • ${label}` : ''}`;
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

    // Özel Mesajlaşma (DM)
    const chatForm = document.getElementById('chatForm');
    const chatInput = document.getElementById('chatInput');
    const chatMessages = document.getElementById('chatMessages');

    if (chatForm && chatInput && chatMessages) {
        refreshConversations().catch((error) => { conversationsList.textContent = error.message; });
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

    if (sosBtn && sosActivePanel) {
        sosBtn.addEventListener('click', () => {
            sosActivePanel.style.display = 'block';
            if (navigator.geolocation) {
                navigator.geolocation.getCurrentPosition(
                    (pos) => {
                        document.getElementById('sosCoords').textContent =
                            `Enlem: ${pos.coords.latitude.toFixed(4)}° K, Boylam: ${pos.coords.longitude.toFixed(4)}° D`;
                    },
                    () => {
                        document.getElementById('sosCoords').textContent =
                            'Konum izni verilmedi; son bilinen bölge: İstanbul';
                    }
                );
            }
        });
    }

    if (cancelSosBtn && sosActivePanel) {
        cancelSosBtn.addEventListener('click', () => {
            sosActivePanel.style.display = 'none';
        });
    }

    // Sesli Acil Durum Algılama (YARDIM / İMDAT)
    const startVoiceBtn = document.getElementById('startVoiceBtn');
    const stopVoiceBtn = document.getElementById('stopVoiceBtn');
    const micStatusLabel = document.getElementById('micStatusLabel');
    const voiceAlertBox = document.getElementById('voiceAlertBox');
    const voiceHistoryList = document.getElementById('voiceHistoryList');

    const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
    let recognition = null;

    function triggerKeywordDetected(word) {
        if (!voiceAlertBox) return;
        voiceAlertBox.style.display = 'block';
        document.getElementById('detectedWordText').textContent = word;
        const item = document.createElement('li');
        item.textContent = `${new Date().toLocaleTimeString('tr-TR')} — "${word}" algılandı`;
        voiceHistoryList.prepend(item);
    }

    if (startVoiceBtn) {
        startVoiceBtn.addEventListener('click', () => {
            micStatusLabel.textContent = 'Mikrofon Dinlemesi Aktif (İzin Verildi)';
            if (SpeechRecognition) {
                recognition = new SpeechRecognition();
                recognition.lang = 'tr-TR';
                recognition.continuous = true;
                recognition.interimResults = true;
                recognition.onresult = (event) => {
                    const transcript = Array.from(event.results)
                        .map((r) => r[0].transcript.toUpperCase())
                        .join(' ');
                    if (transcript.includes('YARDIM')) triggerKeywordDetected('YARDIM');
                    if (transcript.includes('İMDAT') || transcript.includes('IMDAT')) triggerKeywordDetected('İMDAT');
                };
                try { recognition.start(); } catch (_) { }
            }
        });
    }

    if (stopVoiceBtn) {
        stopVoiceBtn.addEventListener('click', () => {
            micStatusLabel.textContent = 'Mikrofon Kapalı';
            if (recognition) {
                try { recognition.stop(); } catch (_) { }
            }
        });
    }

    const simKeywordBtn = document.getElementById('simulateKeywordBtn');
    if (simKeywordBtn) {
        simKeywordBtn.addEventListener('click', () => triggerKeywordDetected('YARDIM'));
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
        incomingCallBox.style.display = 'none';
        activeCallBox.style.display = 'none';
        startFakeCallBtn.disabled = false;
    }

    if (startFakeCallBtn) {
        startFakeCallBtn.addEventListener('click', () => {
            const callerName = document.getElementById('fakeCallerName').value.trim() || 'Anne';
            const delaySec = parseInt(document.getElementById('fakeCallDelay').value, 10) || 0;
            clearTimeout(callDelayTimeout);
            clearInterval(callTimerInterval);
            startFakeCallBtn.disabled = true;
            document.getElementById('incomingCallerDisplay').textContent = callerName;
            document.getElementById('activeCallerDisplay').textContent = callerName;

            callDelayTimeout = setTimeout(() => {
                incomingCallBox.style.display = 'flex';
                activeCallBox.style.display = 'none';
            }, delaySec * 1000);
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
            emergencyList.replaceChildren();
            if (!result.contacts.length) {
                emergencyList.textContent = 'Henüz acil durum kişisi eklenmemiş.';
                return;
            }
            result.contacts.forEach((contact) => {
                const card = document.createElement('div');
                card.className = 'surface-card';
                card.style.cssText = 'display:flex;justify-content:space-between;align-items:center;gap:1rem;margin-bottom:0.75rem;';
                const info = document.createElement('div');
                const name = document.createElement('strong');
                name.textContent = contact.contactName;
                const priority = document.createElement('span');
                priority.className = 'status-tag tag-open';
                priority.textContent = `${contact.priorityOrder}. Öncelik`;
                const details = document.createElement('div');
                details.style.cssText = 'font-size:0.84rem;color:var(--text-secondary);';
                details.textContent = `${contact.relationship || 'Yakın'} • ${contact.phone}`;
                info.append(name, document.createTextNode(' '), priority, details);
                const removeButton = document.createElement('button');
                removeButton.type = 'button';
                removeButton.className = 'btn btn-secondary';
                removeButton.textContent = 'Sil';
                removeButton.addEventListener('click', async () => {
                    try {
                        await apiRequest(`/api/emergency-contacts/${contact.contactId}`, { method: 'DELETE' });
                        await loadEmergencyContacts();
                    } catch (error) {
                        emergencyFeedback.className = 'feedback-box error';
                        emergencyFeedback.textContent = error.message;
                    }
                });
                card.append(info, removeButton);
                emergencyList.appendChild(card);
            });
        } catch (error) {
            emergencyList.textContent = error.message;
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
                emergencyFeedback.textContent = 'Acil durum kişisi kaydedildi.';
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
                const response = await fetch('/api/profile', {
                    method: 'PUT',
                    credentials: 'same-origin',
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
