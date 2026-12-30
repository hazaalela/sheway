(() => {
    const configuredBase = document.querySelector('meta[name="sheway-api-base"]')?.content.trim() || '';
    const isLocalHost = ['localhost', '127.0.0.1'].includes(window.location.hostname);
    const localBackendBase = isLocalHost && window.location.port !== '3000'
        ? `${window.location.protocol}//${window.location.hostname}:3000`
        : '';
    const apiBase = (configuredBase || localBackendBase).replace(/\/$/, '');

    window.shewayApiUrl = (path) => `${apiBase}${path.startsWith('/') ? path : `/${path}`}`;
    function readCsrfCookie() {
        const entry = (document.cookie || '')
            .split(';')
            .map((part) => part.trim())
            .find((part) => part.startsWith('sheway_csrf='));
        return entry ? decodeURIComponent(entry.slice('sheway_csrf='.length)) : null;
    }
    let cachedCsrfToken = null;
    let csrfFetchPromise = null;
    async function ensureCsrfToken() {
        const existing = readCsrfCookie() || cachedCsrfToken;
        if (existing) return existing;
        if (!csrfFetchPromise) {
            csrfFetchPromise = fetch(window.shewayApiUrl('/api/auth/csrf'), {
                credentials: 'include'
            }).then((res) => res.json()).then((data) => {
                cachedCsrfToken = data.csrfToken || readCsrfCookie() || null;
                return cachedCsrfToken;
            }).finally(() => { csrfFetchPromise = null; });
        }
        return csrfFetchPromise;
    }
    window.shewayApiFetch = async (path, options = {}) => {
        try {
            const method = (options.method || 'GET').toUpperCase();
            const headers = new Headers(options.headers || {});
            if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(method) && !headers.has('X-CSRF-Token')) {
                const csrfToken = await ensureCsrfToken().catch(() => null);
                if (csrfToken) headers.set('X-CSRF-Token', csrfToken);
            }
            return await fetch(window.shewayApiUrl(path), {
                credentials: 'include',
                ...options,
                headers
            });
        } catch {
            if (apiBase) {
                throw new Error('SheWay sunucusuna bağlanılamadı. Node.js sunucusunun 3000 portunda çalıştığını kontrol et.');
            }
            throw new Error('SheWay API sunucusuna ulaşılamadı. GitHub Pages statik yayın yapar; bu işlem çalışan backend sunucusu gerektirir.');
        }
    };
})();
