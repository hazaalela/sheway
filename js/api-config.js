(() => {
    const configuredBase = document.querySelector('meta[name="sheway-api-base"]')?.content.trim() || '';
    const isLocalHost = ['localhost', '127.0.0.1'].includes(window.location.hostname);
    const localBackendBase = isLocalHost && window.location.port !== '3000'
        ? `${window.location.protocol}//${window.location.hostname}:3000`
        : '';
    const apiBase = (configuredBase || localBackendBase).replace(/\/$/, '');

    window.shewayApiUrl = (path) => `${apiBase}${path.startsWith('/') ? path : `/${path}`}`;
    window.shewayApiFetch = async (path, options = {}) => {
        try {
            return await fetch(window.shewayApiUrl(path), {
                credentials: 'include',
                ...options
            });
        } catch {
            if (apiBase) {
                throw new Error('SheWay sunucusuna bağlanılamadı. Node.js sunucusunun 3000 portunda çalıştığını kontrol et.');
            }
            throw new Error('SheWay API sunucusuna ulaşılamadı. GitHub Pages statik yayın yapar; bu işlem çalışan backend sunucusu gerektirir.');
        }
    };
})();
