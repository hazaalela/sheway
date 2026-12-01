document.addEventListener('DOMContentLoaded', () => {
    const navButtons = document.querySelectorAll('[data-view]');
    const views = document.querySelectorAll('.view-section');

    function openView(viewName) {
        views.forEach((v) => v.classList.remove('active'));
        const targetView = document.getElementById(`view-${viewName}`);
        if (targetView) targetView.classList.add('active');

        document.querySelectorAll('.nav-item-btn').forEach((btn) => {
            btn.classList.toggle('active', btn.dataset.view === viewName);
        });
        document.querySelectorAll('.mobile-nav-btn').forEach((btn) => {
            btn.classList.toggle('active', btn.dataset.view === viewName);
        });
    }

    navButtons.forEach((btn) => {
        btn.addEventListener('click', () => openView(btn.dataset.view));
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

    // Harita Kategori Filtreleri
    const catChips = document.querySelectorAll('.cat-chip');
    const mapPins = document.querySelectorAll('.location-pin-group');
    catChips.forEach((chip) => {
        chip.addEventListener('click', () => {
            catChips.forEach((c) => c.classList.remove('active'));
            chip.classList.add('active');
            const cat = chip.dataset.cat;
            mapPins.forEach((pin) => {
                if (cat === 'all' || pin.dataset.cat === cat) {
                    pin.classList.remove('dimmed');
                } else {
                    pin.classList.add('dimmed');
                }
            });
        });
    });

    // Konum Seçimi & Nokta Detay Kartı
    const locationsData = {
        hospital: {
            name: 'Taksim Eğitim ve Araştırma Hastanesi',
            category: 'Hastane',
            address: 'Büyükdere Cad. / Şişli, İstanbul',
            distance: '650 m • Yürüyüş (9 dk)',
            status: '24 Saat Açık Kayıt',
            statusClass: 'tag-open',
            phone: '0 (212) 000 00 00'
        },
        police: {
            name: 'Beyoğlu İlçe Emniyet Müdürlüğü Noktası',
            category: 'Karakol',
            address: 'Kemeraltı Cad. / Beyoğlu, İstanbul',
            distance: '420 m • Yürüyüş (6 dk)',
            status: 'Kamusal Kurum Kaydı',
            statusClass: 'tag-open',
            phone: '155 / 112'
        },
        pharmacy: {
            name: 'Gümüşsuyu Nöbetçi Eczanesi',
            category: 'Nöbetçi Eczane',
            address: 'Sıraselviler Cad. No:42, Beyoğlu',
            distance: '350 m • Yürüyüş (5 dk)',
            status: 'Doğrulanmış Nöbetçi',
            statusClass: 'tag-open',
            phone: '0 (212) 244 00 00'
        },
        mosque: {
            name: 'Cihangir Camii',
            category: 'Cami',
            address: 'Cihangir Mah. / Beyoğlu, İstanbul',
            distance: '290 m • Yürüyüş (4 dk)',
            status: 'Açıklık Bilgisi Bilinmiyor',
            statusClass: 'tag-unknown',
            phone: 'Kayıt Yok'
        },
        business: {
            name: 'Cadde Açık İşletme Noktası',
            category: 'Açık İşletme',
            address: 'İstiklal Cad. / Beyoğlu, İstanbul',
            distance: '180 m • Yürüyüş (2 dk)',
            status: 'Sağlayıcı Verisi Açık',
            statusClass: 'tag-open',
            phone: '0 (212) 250 00 00'
        }
    };

    function selectLocation(key) {
        const loc = locationsData[key];
        if (!loc) return;
        document.getElementById('detailName').textContent = loc.name;
        document.getElementById('detailCategory').textContent = loc.category;
        document.getElementById('detailAddress').textContent = loc.address;
        document.getElementById('detailDistance').textContent = loc.distance;
        document.getElementById('detailPhone').textContent = loc.phone;
        const badge = document.getElementById('detailStatus');
        badge.textContent = loc.status;
        badge.className = `status-tag ${loc.statusClass}`;
    }

    mapPins.forEach((pin) => {
        pin.addEventListener('click', () => selectLocation(pin.dataset.key));
    });
    document.querySelectorAll('.point-item[data-key]').forEach((item) => {
        item.addEventListener('click', () => selectLocation(item.dataset.key));
    });

    // Rota Karşılaştırma Seçimi
    document.querySelectorAll('.route-option-card').forEach((card) => {
        card.addEventListener('click', () => {
            document.querySelectorAll('.route-option-card').forEach((c) => c.classList.remove('selected'));
            card.classList.add('selected');
            document.getElementById('selectedRouteSummary').textContent = card.dataset.summary;
        });
    });

    // Kullanıcı Arama (@hazal_ela)
    const userSearchBtn = document.getElementById('usernameSearchBtn');
    const userSearchInput = document.getElementById('usernameSearchInput');
    const searchResultBox = document.getElementById('usernameSearchResult');

    if (userSearchBtn && userSearchInput && searchResultBox) {
        userSearchBtn.addEventListener('click', () => {
            const q = userSearchInput.value.trim() || '@hazal_ela';
            const cleanHandle = q.startsWith('@') ? q : `@${q}`;
            searchResultBox.innerHTML = `
        <div class="surface-card" style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:1rem;">
          <div style="display:flex;align-items:center;gap:0.85rem;">
            <div class="avatar-circle">EL</div>
            <div>
              <strong>Elanur Çiçek</strong>
              <div style="font-size:0.84rem;color:var(--text-secondary);">${cleanHandle}</div>
            </div>
          </div>
          <button type="button" class="btn btn-primary" id="sendFriendReqBtn">Arkadaş Ekle</button>
        </div>
      `;
            document.getElementById('sendFriendReqBtn').addEventListener('click', (ev) => {
                ev.target.textContent = 'İstek Gönderildi';
                ev.target.disabled = true;
            });
        });
    }

    // Özel Mesajlaşma (DM)
    const chatForm = document.getElementById('chatForm');
    const chatInput = document.getElementById('chatInput');
    const chatMessages = document.getElementById('chatMessages');

    if (chatForm && chatInput && chatMessages) {
        chatForm.addEventListener('submit', (e) => {
            e.preventDefault();
            const text = chatInput.value.trim();
            if (!text) return;
            const nowTime = new Date().toLocaleTimeString('tr-TR', { hour: '2-digit', minute: '2-digit' });
            const msgDiv = document.createElement('div');
            msgDiv.className = 'bubble outgoing';
            msgDiv.innerHTML = `${text}<span class="bubble-meta">${nowTime} • İletildi</span>`;
            chatMessages.appendChild(msgDiv);
            chatMessages.scrollTop = chatMessages.scrollHeight;
            chatInput.value = '';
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

    if (startFakeCallBtn) {
        startFakeCallBtn.addEventListener('click', () => {
            const callerName = document.getElementById('fakeCallerName').value.trim() || 'Anne';
            const delaySec = parseInt(document.getElementById('fakeCallDelay').value, 10) || 0;
            document.getElementById('incomingCallerDisplay').textContent = callerName;
            document.getElementById('activeCallerDisplay').textContent = callerName;

            setTimeout(() => {
                incomingCallBox.style.display = 'block';
                activeCallBox.style.display = 'none';
            }, delaySec * 1000);
        });
    }

    if (answerFakeCallBtn) {
        answerFakeCallBtn.addEventListener('click', () => {
            incomingCallBox.style.display = 'none';
            activeCallBox.style.display = 'block';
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
        declineFakeCallBtn.addEventListener('click', () => {
            incomingCallBox.style.display = 'none';
        });
    }

    if (endFakeCallBtn) {
        endFakeCallBtn.addEventListener('click', () => {
            clearInterval(callTimerInterval);
            activeCallBox.style.display = 'none';
        });
    }

    // Acil Durum Kişisi Ekleme (Kişilerim)
    const addEmergencyForm = document.getElementById('addEmergencyForm');
    const emergencyList = document.getElementById('emergencyContactsList');
    if (addEmergencyForm && emergencyList) {
        addEmergencyForm.addEventListener('submit', (e) => {
            e.preventDefault();
            const name = document.getElementById('emName').value.trim();
            const phone = document.getElementById('emPhone').value.trim();
            const rel = document.getElementById('emRel').value.trim();
            const prio = document.getElementById('emPrio').value;
            if (!name || !phone) return;

            const card = document.createElement('div');
            card.className = 'surface-card';
            card.style.marginBottom = '0.75rem';
            card.innerHTML = `
        <div style="display:flex;justify-content:space-between;align-items:center;gap:1rem;">
          <div>
            <strong>${name}</strong> <span class="status-tag tag-open">${prio}. Öncelik</span>
            <div style="font-size:0.84rem;color:var(--text-secondary);">${rel || 'Yakın'} • ${phone}</div>
          </div>
          <button type="button" class="btn btn-secondary remove-em-btn">Sil</button>
        </div>
      `;
            card.querySelector('.remove-em-btn').addEventListener('click', () => card.remove());
            emergencyList.appendChild(card);
            addEmergencyForm.reset();
        });
    }

    // Profil & Kan Grubu Kaydetme
    const saveProfileBtn = document.getElementById('saveProfileBtn');
    const profileSavedMsg = document.getElementById('profileSavedMsg');
    if (saveProfileBtn && profileSavedMsg) {
        saveProfileBtn.addEventListener('click', () => {
            const bt = document.getElementById('bloodTypeSelect').value;
            profileSavedMsg.textContent = bt
                ? `Profil güncellendi. Kan grubu (${bt}) yalnızca acil durum izninle saklandı.`
                : 'Profil bilgileri güncellendi.';
            profileSavedMsg.style.display = 'block';
        });
    }
});