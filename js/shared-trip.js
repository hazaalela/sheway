document.addEventListener('DOMContentLoaded', () => {
    const params = new URLSearchParams(window.location.search);
    const token = params.get('token') || '';
    const statusElement = document.getElementById('tripStatus');
    const destinationElement = document.getElementById('tripDestination');
    const updatedElement = document.getElementById('tripUpdated');
    const batteryElement = document.getElementById('tripBattery');
    const mapElement = document.getElementById('sharedTripMap');
    if (!/^[A-Za-z0-9_-]{40,50}$/.test(token)) {
        statusElement.textContent = 'Bu paylaşım bağlantısı geçersiz.';
        return;
    }

    let map;
    let marker;
    let accuracyCircle;
    let refreshTimer;
    let ended = false;
    const statusText = {
        active: 'Yolculuk devam ediyor. Konum en son güncellendiği haliyle gösterilir.',
        overdue: 'Tahmini varış zamanı geçti. Yolculuk sahibiyle iletişime geç.',
        completed: 'Yolculuk tamamlandı. Canlı konum paylaşımı durduruldu.',
        cancelled: 'Yolculuk paylaşımı durduruldu.',
        expired: 'Bu yolculuk paylaşımının süresi doldu.'
    };

    async function refreshJourney() {
        try {
            const response = await window.shewayApiFetch(`/api/journeys/share/${encodeURIComponent(token)}`, {
                cache: 'no-store'
            });
            const result = await response.json().catch(() => ({}));
            if (!response.ok) throw new Error(result.error || 'Yolculuk bilgisi alınamadı.');
            const trip = result.journey;
            const status = trip.status;
            statusElement.textContent = statusText[status] || 'Yolculuk durumu güncelleniyor.';
            statusElement.dataset.status = status;
            destinationElement.textContent = trip.destination;
            const updatedAt = trip.updatedAt ? new Date(trip.updatedAt) : null;
            updatedElement.textContent = updatedAt
                ? `Son konum güncellemesi: ${updatedAt.toLocaleString('tr-TR')}`
                : 'Konum henüz paylaşılmadı.';
            batteryElement.hidden = trip.batteryPercent === null || trip.batteryPercent === undefined;
            if (!batteryElement.hidden) batteryElement.textContent = `Pil seviyesi: ${trip.batteryPercent}%`;

            if (Number.isFinite(Number(trip.latitude)) && Number.isFinite(Number(trip.longitude))) {
                mapElement.hidden = false;
                const point = [Number(trip.latitude), Number(trip.longitude)];
                if (!map && window.L) {
                    map = window.L.map(mapElement, { scrollWheelZoom: false }).setView(point, 16);
                    window.L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
                        maxZoom: 19,
                        attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>'
                    }).addTo(map);
                }
                if (map) {
                    map.setView(point, Math.max(map.getZoom(), 16));
                    if (marker) marker.setLatLng(point);
                    else marker = window.L.circleMarker(point, {
                        radius: 9, color: '#fff', weight: 3, fillColor: '#315c8c', fillOpacity: 1
                    }).bindPopup('Paylaşılan yaklaşık konum').addTo(map);
                    if (Number.isFinite(Number(trip.accuracyMeters)) && Number(trip.accuracyMeters) > 0) {
                        if (accuracyCircle) accuracyCircle.setLatLng(point).setRadius(Number(trip.accuracyMeters));
                        else accuracyCircle = window.L.circle(point, {
                            radius: Number(trip.accuracyMeters), color: '#315c8c', weight: 1,
                            fillColor: '#315c8c', fillOpacity: 0.1
                        }).addTo(map);
                    } else if (accuracyCircle) {
                        map.removeLayer(accuracyCircle);
                        accuracyCircle = null;
                    }
                }
            } else {
                mapElement.hidden = true;
                if (map && marker) map.removeLayer(marker);
                if (map && accuracyCircle) map.removeLayer(accuracyCircle);
                marker = null;
                accuracyCircle = null;
            }
            if (['completed', 'cancelled', 'expired'].includes(status)) {
                ended = true;
                clearInterval(refreshTimer);
            }
        } catch (error) {
            statusElement.textContent = error.message;
            if (/sona ermiş|bulunamadı/i.test(error.message)) {
                ended = true;
                clearInterval(refreshTimer);
            }
        }
    }

    refreshJourney();
    refreshTimer = setInterval(() => { if (!ended) refreshJourney(); }, 15000);
});
