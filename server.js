require('dotenv').config();

const express = require('express');
const { createServer } = require('node:http');
const { Server } = require('socket.io');
const dns = require('node:dns');
const path = require('path');
const crypto = require('node:crypto');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { OAuth2Client } = require('google-auth-library');
const { sql, getPool, checkDatabaseConnection } = require('./db');
const { sendVerificationEmail, sendPasswordResetEmail } = require('./mailer');

const app = express();
app.disable('x-powered-by');
const httpServer = createServer(app);
const io = new Server(httpServer);
// Bu çalışma ortamında dış servislerin IPv6 rotası zaman aşımına uğrayabiliyor.
dns.setDefaultResultOrder('ipv4first');
const PORT = process.env.PORT || 3000;

const localFrontendOrigins = process.env.NODE_ENV === 'production' ? [] : [
  'http://localhost:5500',
  'http://127.0.0.1:5500'
];
const configuredFrontendOrigins = (process.env.FRONTEND_ORIGINS || '')
  .split(',').map((origin) => origin.trim()).filter(Boolean);
const allowedFrontendOrigins = new Set([...localFrontendOrigins, ...configuredFrontendOrigins]);

const cspConnectSrc = ["'self'", 'ws:', 'wss:', 'https://accounts.google.com', 'https://cdn.jsdelivr.net', ...allowedFrontendOrigins].join(' ');
const cspPolicy = [
  "default-src 'self'",
  "script-src 'self' https://cdn.jsdelivr.net https://accounts.google.com",
  "style-src 'self' 'unsafe-inline' https://cdn.jsdelivr.net https://fonts.googleapis.com https://accounts.google.com",
  "font-src 'self' https://fonts.gstatic.com data:",
  "img-src 'self' data: https://tile.openstreetmap.org https://images.unsplash.com https://*.googleusercontent.com https://cdn.jsdelivr.net/npm/leaflet@1.9.4/dist/images/",
  `connect-src ${cspConnectSrc}`,
  "frame-src https://accounts.google.com",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'"
].join('; ');
const cspHeaderName = process.env.CSP_REPORT_ONLY === 'true'
  ? 'Content-Security-Policy-Report-Only'
  : 'Content-Security-Policy';

app.use((req, res, next) => {
  res.setHeader(cspHeaderName, cspPolicy);
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'camera=(), payment=(), usb=(), geolocation=(self), microphone=(self)');
  if (process.env.NODE_ENV === 'production' || req.secure) {
    res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  }
  next();
});

app.use((req, res, next) => {
  const origin = req.get('Origin');
  if (origin && allowedFrontendOrigins.has(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Access-Control-Allow-Credentials', 'true');
    res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PUT,PATCH,DELETE,OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-CSRF-Token');
    res.vary('Origin');
    if (req.method === 'OPTIONS') return res.sendStatus(204);
  }
  next();
});

app.use(express.json());

function createRateLimiter({ windowMs, max, keyGenerator, message }) {
  const buckets = new Map();
  const sweep = setInterval(() => {
    const now = Date.now();
    for (const [key, entry] of buckets) {
      if (entry.resetAt <= now) buckets.delete(key);
    }
  }, Math.min(Math.max(windowMs, 60 * 1000), 10 * 60 * 1000));
  sweep.unref();

  return (req, res, next) => {
    const now = Date.now();
    const key = keyGenerator(req);
    let entry = buckets.get(key);
    if (!entry || entry.resetAt <= now) {
      if (buckets.size >= 5000 && !entry) {
        for (const [existingKey, existingEntry] of buckets) {
          if (existingEntry.resetAt <= now) buckets.delete(existingKey);
        }
        if (buckets.size >= 5000) {
          buckets.delete(buckets.keys().next().value);
        }
      }
      entry = { count: 0, resetAt: now + windowMs };
      buckets.set(key, entry);
    }

    entry.count += 1;
    const remaining = Math.max(0, max - entry.count);
    res.setHeader('X-RateLimit-Limit', String(max));
    res.setHeader('X-RateLimit-Remaining', String(remaining));
    if (entry.count > max) {
      const retryAfterSeconds = Math.max(1, Math.ceil((entry.resetAt - now) / 1000));
      res.setHeader('Retry-After', String(retryAfterSeconds));
      return res.status(429).json({ error: message });
    }
    return next();
  };
}

const ipKey = (req) => req.ip || req.socket?.remoteAddress || 'unknown';
const userKey = (req) => `user:${req.userId}`;

const loginRateLimiter = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  max: 15,
  keyGenerator: ipKey,
  message: 'Çok fazla giriş denemesi yaptın. Lütfen 15 dakika sonra tekrar dene.'
});
const registerRateLimiter = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  max: 10,
  keyGenerator: ipKey,
  message: 'Çok fazla kayıt denemesi yaptın. Lütfen 15 dakika sonra tekrar dene.'
});
const passwordResetRequestRateLimiter = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  max: 5,
  keyGenerator: ipKey,
  message: 'Çok fazla e-posta isteği gönderdin. Lütfen 15 dakika sonra tekrar dene.'
});
const passwordResetRateLimiter = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  max: 10,
  keyGenerator: ipKey,
  message: 'Çok fazla şifre yenileme denemesi yaptın. Lütfen 15 dakika sonra tekrar dene.'
});
const messagesRateLimiter = createRateLimiter({
  windowMs: 60 * 1000,
  max: 30,
  keyGenerator: userKey,
  message: 'Çok hızlı mesaj gönderiyorsun. Lütfen kısa bir süre bekleyip tekrar dene.'
});
const sosRateLimiter = createRateLimiter({
  windowMs: 60 * 1000,
  max: 5,
  keyGenerator: userKey,
  message: 'Çok sık SOS isteği gönderildi. Kısa bir süre bekleyip tekrar dene; acil durumda 112’yi ara.'
});
const googleAuthRateLimiter = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  max: 15,
  keyGenerator: ipKey,
  message: 'Çok fazla Google giriş denemesi yaptın. Lütfen 15 dakika sonra tekrar dene.'
});
const verifyEmailRateLimiter = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  max: 15,
  keyGenerator: ipKey,
  message: 'Çok fazla doğrulama denemesi yaptın. Lütfen 15 dakika sonra tekrar dene.'
});
const placesRateLimiter = createRateLimiter({
  windowMs: 60 * 1000,
  max: 30,
  keyGenerator: userKey,
  message: 'Çok sık yakındaki yer sorgusu yapıldı. Kısa bir süre bekleyip tekrar dene.'
});
const routeRateLimiter = createRateLimiter({
  windowMs: 60 * 1000,
  max: 20,
  keyGenerator: userKey,
  message: 'Çok sık rota hesaplandı. Kısa bir süre bekleyip tekrar dene.'
});
const journeyCreateRateLimiter = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  max: 10,
  keyGenerator: userKey,
  message: 'Çok sık yolculuk başlatıldı. Lütfen biraz bekleyip tekrar dene.'
});
const sharedTripRateLimiter = createRateLimiter({
  windowMs: 60 * 1000,
  max: 60,
  keyGenerator: ipKey,
  message: 'Çok sık yolculuk bilgisi sorgulandı. Kısa bir süre bekleyip tekrar dene.'
});
const accountSensitiveRateLimiter = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  max: 5,
  keyGenerator: userKey,
  message: 'Çok sık hesap işlemi denendi. Lütfen 15 dakika sonra tekrar dene.'
});

const csrfCookieName = 'sheway_csrf';
const csrfCookieOptions = {
  httpOnly: false,
  secure: process.env.NODE_ENV === 'production',
  sameSite: 'lax',
  path: '/'
};

function readCookieValue(req, cookieName) {
  const cookie = (req.headers.cookie || '')
    .split(';')
    .map((part) => part.trim())
    .find((part) => part.startsWith(`${cookieName}=`));
  return cookie ? decodeURIComponent(cookie.slice(cookieName.length + 1)) : null;
}

function isAllowedOriginHeader(req) {
  const origin = req.get('Origin');
  if (!origin) return true;
  let originHost = null;
  try { originHost = new URL(origin).host; } catch { originHost = null; }
  return originHost === req.get('host') || allowedFrontendOrigins.has(origin);
}

function tokensEqualSafe(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || !a || !b) return false;
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function verifyCsrf(req, res, next) {
  if (!['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) return next();
  if (!isAllowedOriginHeader(req)) {
    return res.status(403).json({ error: 'Yetkisiz kaynaktan gönderilen istek reddedildi.' });
  }
  let authToken = null;
  try { authToken = readCookieValue(req, tokenCookieName); } catch { authToken = null; }
  if (!authToken) return next();
  let csrfCookie = null;
  try { csrfCookie = readCookieValue(req, csrfCookieName); } catch { csrfCookie = null; }
  const csrfHeader = req.get('X-CSRF-Token');
  if (!tokensEqualSafe(csrfCookie, csrfHeader)) {
    return res.status(403).json({ error: 'Güvenlik doğrulaması (CSRF) başarısız. Sayfayı yenileyip tekrar dene.' });
  }
  return next();
}

app.get('/api/auth/csrf', (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  let token = null;
  try { token = readCookieValue(req, csrfCookieName); } catch { token = null; }
  if (!token || !/^[A-Za-z0-9_-]{32,128}$/.test(token)) {
    token = crypto.randomBytes(32).toString('base64url');
    res.cookie(csrfCookieName, token, csrfCookieOptions);
  }
  return res.json({ csrfToken: token });
});

app.use('/api', verifyCsrf);

const jwtSecret = process.env.JWT_SECRET;
if (!jwtSecret || Buffer.byteLength(jwtSecret) < 32 || jwtSecret.startsWith('replace-with-')) {
  throw new Error('.env dosyasında en az 32 baytlık, rastgele bir JWT_SECRET oluşturun.');
}

const tokenCookieName = 'sheway_token';
const googleClientId = process.env.GOOGLE_CLIENT_ID || '';
const googleAuthClient = new OAuth2Client();
const geocoderBaseUrl = process.env.NOMINATIM_BASE_URL || 'https://nominatim.openstreetmap.org';
const footRoutingBaseUrl = process.env.FOOT_ROUTING_BASE_URL || 'https://routing.openstreetmap.de/routed-foot';
const overpassEuropeBaseUrl = process.env.OVERPASS_EUROPE_BASE_URL || 'https://ovp.dresel.systems/api';
const overpassAsiaBaseUrl = process.env.OVERPASS_ASIA_BASE_URL || 'https://ovp.dresel.systems/api-as';
const cookieOptions = {
  httpOnly: true,
  secure: process.env.NODE_ENV === 'production',
  sameSite: 'lax',
  path: '/',
  maxAge: 7 * 24 * 60 * 60 * 1000
};

function createOnePerSecondQueue() {
  let queue = Promise.resolve();
  let lastRequestAt = 0;
  return (operation) => {
    const request = queue.then(async () => {
      const wait = Math.max(0, 1000 - (Date.now() - lastRequestAt));
      if (wait) await new Promise((resolve) => setTimeout(resolve, wait));
      lastRequestAt = Date.now();
      return operation();
    });
    queue = request.catch(() => {});
    return request;
  };
}

function pointDistanceMeters(latitude1, longitude1, latitude2, longitude2) {
  const radians = (degrees) => degrees * Math.PI / 180;
  const deltaLatitude = radians(latitude2 - latitude1);
  const deltaLongitude = radians(longitude2 - longitude1);
  const value = Math.sin(deltaLatitude / 2) ** 2
    + Math.cos(radians(latitude1)) * Math.cos(radians(latitude2)) * Math.sin(deltaLongitude / 2) ** 2;
  return 6371000 * 2 * Math.atan2(Math.sqrt(value), Math.sqrt(1 - value));
}

const geocodeQueue = createOnePerSecondQueue();
const footRouteQueue = createOnePerSecondQueue();
const overpassQueue = createOnePerSecondQueue();
const geocodeCache = new Map();
const placesCache = new Map();

function categoryForOsmTags(tags) {
  if (tags.amenity === 'hospital' || tags.amenity === 'clinic') return 'hospital';
  if (tags.amenity === 'police') return 'police';
  if (tags.amenity === 'pharmacy') return 'pharmacy';
  if (tags.amenity === 'place_of_worship'
      && (tags.religion === 'muslim' || tags['religion:en'] === 'muslim' || tags.building === 'mosque')) return 'mosque';
  if (tags.shop || ['cafe', 'restaurant', 'fast_food', 'bank', 'fuel', 'library', 'post_office'].includes(tags.amenity)) return 'business';
  return null;
}

async function findNearbyPlaces(latitude, longitude, radiusMeters) {
  const cacheKey = `${latitude.toFixed(3)},${longitude.toFixed(3)},${radiusMeters}`;
  const cached = placesCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) return cached.result;

  return overpassQueue(async () => {
    const secondCache = placesCache.get(cacheKey);
    if (secondCache && secondCache.expiresAt > Date.now()) return secondCache.result;
    const around = `around:${radiusMeters},${latitude},${longitude}`;
    const query = `[out:json][timeout:20];(nwr(${around})[amenity~"^(hospital|clinic|police|pharmacy)$"];nwr(${around})[amenity=place_of_worship][religion=muslim];nwr(${around})[building=mosque];nwr(${around})[shop~"^(supermarket|convenience|bakery|hairdresser|clothes|books|kiosk|mall|department_store)$"];nwr(${around})[amenity~"^(cafe|restaurant|fast_food|bank|fuel|library|post_office)$"];);out center tags 150;`;
    const overpassBaseUrl = longitude >= 29 ? overpassAsiaBaseUrl : overpassEuropeBaseUrl;
    const endpoint = `${overpassBaseUrl.replace(/\/$/, '')}/interpreter`;
    const response = await fetch(endpoint, {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8',
        'User-Agent': 'SheWay/1.0 (+https://github.com/hazaalela/sheway)'
      },
      body: new URLSearchParams({ data: query }),
      signal: AbortSignal.timeout(25000)
    });
    if (!response.ok) throw new Error('OpenStreetMap nokta servisi yanıt vermedi.');
    const payload = await response.json();
    if (!Array.isArray(payload.elements)) throw new Error('OpenStreetMap nokta verisi okunamadı.');

    const places = payload.elements.flatMap((element) => {
      const tags = element.tags || {};
      const category = categoryForOsmTags(tags);
      const lat = Number(element.lat ?? element.center?.lat);
      const lon = Number(element.lon ?? element.center?.lon);
      if (!category || !Number.isFinite(lat) || !Number.isFinite(lon)) return [];
      const address = [tags['addr:housenumber'], tags['addr:street'], tags['addr:city']].filter(Boolean).join(' ');
      return [{
        id: `${element.type}/${element.id}`,
        category,
        name: String(tags.name || tags.brand || tags.operator || '').slice(0, 160),
        latitude: lat,
        longitude: lon,
        address: String(tags['addr:full'] || address).slice(0, 240),
        phone: String(tags.phone || tags['contact:phone'] || '').slice(0, 60),
        openingHours: String(tags.opening_hours || '').slice(0, 160),
        openingStatus: category === 'business' && tags.opening_hours === '24/7' ? 'listed_24_7' : 'unknown'
      }];
    });
    if (placesCache.size >= 100) placesCache.delete(placesCache.keys().next().value);
    const result = { places, dataTimestamp: payload.osm3s?.timestamp_osm_base || null };
    placesCache.set(cacheKey, { result, expiresAt: Date.now() + 5 * 60 * 1000 });
    return result;
  });
}

const geocodeCacheTtlMs = 24 * 60 * 60 * 1000;
const maxWaypointSnapMeters = 1000;

function normalizeTrText(value) {
  return String(value || '').normalize('NFC').toLocaleLowerCase('tr-TR').trim();
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function queryMentionsPlace(normalizedQuery, placeName) {
  const normalizedPlace = normalizeTrText(placeName);
  if (!normalizedPlace || normalizedPlace.length < 3) return false;
  const pattern = new RegExp(`(^|[\\s,.;:/-])${escapeRegExp(normalizedPlace)}($|[\\s,.;:/-])`);
  return pattern.test(normalizedQuery);
}

function pickBestGeocodeCandidate(candidates, destination, proximityPoint) {
  const valid = candidates.flatMap((item) => {
    const lat = Number(item.lat);
    const lon = Number(item.lon);
    if (!Number.isFinite(lat) || lat < -90 || lat > 90 || !Number.isFinite(lon) || lon < -180 || lon > 180) {
      return [];
    }
    const address = item.address || {};
    const distanceMeters = proximityPoint
      ? pointDistanceMeters(proximityPoint.latitude, proximityPoint.longitude, lat, lon)
      : null;
    return [{
      latitude: lat,
      longitude: lon,
      displayName: String(item.display_name || destination).slice(0, 250),
      address,
      distanceMeters
    }];
  });
  if (!valid.length) return null;
  if (!proximityPoint) return valid[0];

  const normalizedQuery = normalizeTrText(destination);
  const explicitRegionMatches = valid.filter((candidate) => {
    const regionNames = [
      candidate.address.province,
      candidate.address.state,
      candidate.address.city,
      candidate.address.county,
      candidate.address.town
    ];
    return regionNames.some((name) => queryMentionsPlace(normalizedQuery, name));
  });

  if (explicitRegionMatches.length) {
    return explicitRegionMatches.sort((a, b) => a.distanceMeters - b.distanceMeters)[0];
  }

  const localCandidates = valid.filter((candidate) => candidate.distanceMeters <= 40000);
  if (localCandidates.length) {
    return localCandidates.sort((a, b) => a.distanceMeters - b.distanceMeters)[0];
  }

  return valid[0];
}

async function fetchNominatimCandidates(destination, { proximityPoint, bounded }) {
  const url = new URL('/search', geocoderBaseUrl);
  const searchParams = {
    q: destination,
    format: 'jsonv2',
    limit: '15',
    countrycodes: 'tr',
    addressdetails: '1',
    'accept-language': 'tr'
  };
  if (proximityPoint) {
    const padLat = bounded ? 0.10 : 0.35;
    const padLon = bounded ? 0.10 : 0.35;
    const left = Math.max(-180, proximityPoint.longitude - padLon);
    const right = Math.min(180, proximityPoint.longitude + padLon);
    const top = Math.min(90, proximityPoint.latitude + padLat);
    const bottom = Math.max(-90, proximityPoint.latitude - padLat);
    searchParams.viewbox = `${left},${top},${right},${bottom}`;
    searchParams.bounded = bounded ? '1' : '0';
  }
  url.search = new URLSearchParams(searchParams);
  const response = await fetch(url, {
    headers: {
      Accept: 'application/json',
      'User-Agent': 'SheWay/1.0 (+https://github.com/hazaalela/sheway)'
    },
    signal: AbortSignal.timeout(10000)
  });
  if (!response.ok) throw new Error('Varış yeri arama servisi yanıt vermedi.');
  const results = await response.json();
  return Array.isArray(results) ? results : [];
}

async function geocodeDestination(destination, proximityPoint = null) {
  const normalized = normalizeTrText(destination);
  const hasProximity = proximityPoint
    && Number.isFinite(proximityPoint.latitude)
    && Number.isFinite(proximityPoint.longitude);
  const cacheKey = hasProximity
    ? `${normalized}|${proximityPoint.latitude.toFixed(1)},${proximityPoint.longitude.toFixed(1)}`
    : `${normalized}|tr`;
  const cached = geocodeCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) return cached.match;
  if (cached) geocodeCache.delete(cacheKey);

  const runSearch = async (bounded) => geocodeQueue(() => (
    fetchNominatimCandidates(destination, {
      proximityPoint: hasProximity ? proximityPoint : null,
      bounded
    })
  ));

  let results = await runSearch(hasProximity);
  let picked = results.length
    ? pickBestGeocodeCandidate(results, destination, hasProximity ? proximityPoint : null)
    : null;

  // Yerel (11 km) kutuda sonuç bulunamazsa (ör. başka il/ilçe yazıldıysa) tüm Türkiye'de ara.
  if (!picked && hasProximity) {
    results = await runSearch(false);
    picked = results.length
      ? pickBestGeocodeCandidate(results, destination, proximityPoint)
      : null;
  }

  if (!picked) return null;
  const match = {
    latitude: picked.latitude,
    longitude: picked.longitude,
    displayName: picked.displayName
  };
  if (geocodeCache.size >= 150) {
    const now = Date.now();
    for (const [k, v] of geocodeCache) {
      if (v.expiresAt <= now) geocodeCache.delete(k);
    }
    if (geocodeCache.size >= 150) geocodeCache.delete(geocodeCache.keys().next().value);
  }
  geocodeCache.set(cacheKey, { match, expiresAt: Date.now() + geocodeCacheTtlMs });
  return match;
}

function isValidGeoJsonLineString(geometry) {
  if (!geometry || geometry.type !== 'LineString' || !Array.isArray(geometry.coordinates) || geometry.coordinates.length < 2) {
    return false;
  }
  return geometry.coordinates.every((pair) => (
    Array.isArray(pair)
    && pair.length >= 2
    && Number.isFinite(Number(pair[0]))
    && Number.isFinite(Number(pair[1]))
    && Number(pair[0]) >= -180 && Number(pair[0]) <= 180
    && Number(pair[1]) >= -90 && Number(pair[1]) <= 90
  ));
}

async function getFootRouteAlternatives(start, destination) {
  return footRouteQueue(async () => {
    const coordinates = `${start.longitude},${start.latitude};${destination.longitude},${destination.latitude}`;
    const baseUrl = footRoutingBaseUrl.replace(/\/$/, '');
    const url = `${baseUrl}/route/v1/foot/${coordinates}?overview=full&geometries=geojson&steps=false&alternatives=true`;
    const response = await fetch(url, {
      headers: {
        Accept: 'application/json',
        'User-Agent': 'SheWay/1.0 (+https://github.com/hazaalela/sheway)'
      },
      signal: AbortSignal.timeout(15000)
    });
    if (!response.ok) throw new Error('Yürüyüş rota servisi yanıt vermedi.');
    const result = await response.json();
    if (result.code !== 'Ok' || !Array.isArray(result.routes) || !result.routes.length) return null;

    const validRoutes = result.routes.filter((route) => (
      isValidGeoJsonLineString(route.geometry)
      && Number.isFinite(Number(route.distance)) && Number(route.distance) >= 0
      && Number.isFinite(Number(route.duration)) && Number(route.duration) >= 0
    )).map((route) => ({
      geometry: route.geometry,
      distanceMeters: Math.round(Number(route.distance)),
      durationSeconds: Math.max(1, Math.round(Number(route.duration)))
    }));
    if (!validRoutes.length) return null;

    const startWp = result.waypoints?.[0];
    const destWp = result.waypoints?.[1];
    const snappedStart = Array.isArray(startWp?.location) ? {
      latitude: Number(startWp.location[1]),
      longitude: Number(startWp.location[0]),
      snapDistanceMeters: Number(startWp.distance || 0),
      name: String(startWp.name || '').slice(0, 160)
    } : null;
    const snappedDestination = Array.isArray(destWp?.location) ? {
      latitude: Number(destWp.location[1]),
      longitude: Number(destWp.location[0]),
      snapDistanceMeters: Number(destWp.distance || 0),
      name: String(destWp.name || '').slice(0, 160)
    } : null;

    return { routes: validRoutes, snappedStart, snappedDestination };
  });
}

function sampleRoutePoints(coordinates, maxSamples = 60) {
  if (!coordinates.length) return [];
  const step = Math.max(1, Math.floor(coordinates.length / maxSamples));
  const points = [];
  for (let i = 0; i < coordinates.length; i += step) {
    points.push({ latitude: Number(coordinates[i][1]), longitude: Number(coordinates[i][0]) });
  }
  const last = coordinates[coordinates.length - 1];
  points.push({ latitude: Number(last[1]), longitude: Number(last[0]) });
  return points;
}

function scoreRouteAgainstRiskZones(route, zones) {
  if (!zones.length) return { riskScore: 0, matchedZones: 0 };
  const samples = sampleRoutePoints(route.geometry.coordinates);
  const hitZones = new Set();
  let riskScore = 0;
  for (const sample of samples) {
    for (let index = 0; index < zones.length; index += 1) {
      const zone = zones[index];
      const radius = Number(zone.radiusMeters || 220);
      if (pointDistanceMeters(sample.latitude, sample.longitude, zone.latitude, zone.longitude) <= radius) {
        hitZones.add(index);
        riskScore += zone.level === 'elevated' ? 3 : 1;
      }
    }
  }
  return { riskScore, matchedZones: hitZones.size };
}

async function loadActiveRiskZonesForBounds(pool, minLat, maxLat, minLon, maxLon) {
  const [reportsResult, zonesResult] = await Promise.all([
    pool.request()
      .input('minLatitude', sql.Decimal(9, 6), Math.max(-90, minLat))
      .input('maxLatitude', sql.Decimal(9, 6), Math.min(90, maxLat))
      .input('minLongitude', sql.Decimal(9, 6), Math.max(-180, minLon))
      .input('maxLongitude', sql.Decimal(9, 6), Math.min(180, maxLon))
      .query(`SELECT user_id AS userId, latitude, longitude, report_type AS reportType,
                     reported_at AS reportedAt, DATEPART(HOUR, DATEADD(HOUR, 3, reported_at)) AS localHour
              FROM dbo.user_reports
              WHERE status = N'visible' AND reported_at >= DATEADD(DAY, -30, SYSUTCDATETIME())
                AND latitude BETWEEN @minLatitude AND @maxLatitude
                AND longitude BETWEEN @minLongitude AND @maxLongitude`),
    pool.request()
      .input('minLatitude', sql.Decimal(9, 6), Math.max(-90, minLat))
      .input('maxLatitude', sql.Decimal(9, 6), Math.min(90, maxLat))
      .input('minLongitude', sql.Decimal(9, 6), Math.max(-180, minLon))
      .input('maxLongitude', sql.Decimal(9, 6), Math.min(180, maxLon))
      .query(`SELECT zone_name AS zoneName, center_latitude AS latitude,
                     center_longitude AS longitude, radius_meters AS radiusMeters,
                     severity, start_hour_local AS startHourLocal, end_hour_local AS endHourLocal, source
              FROM dbo.risk_zones
              WHERE (valid_until IS NULL OR valid_until > SYSUTCDATETIME())
                AND center_latitude BETWEEN @minLatitude AND @maxLatitude
                AND center_longitude BETWEEN @minLongitude AND @maxLongitude`)
  ]);
  const now = new Date();
  const localHour = new Date(now.getTime() + 3 * 60 * 60 * 1000).getUTCHours();
  const groups = new Map();
  reportsResult.recordset.forEach((report) => {
    const hourDiff = Math.abs(localHour - Number(report.localHour));
    const timeWeight = Math.max(0.1, 1 - Math.min(hourDiff, 24 - hourDiff) / 12);
    const daysOld = Math.max(0, (now - new Date(report.reportedAt)) / 86400000);
    const weight = timeWeight * Math.exp(-daysOld / 14);
    const gridKey = `${(Math.round(Number(report.latitude) * 125) / 125).toFixed(3)},${(Math.round(Number(report.longitude) * 125) / 125).toFixed(3)}`;
    const group = groups.get(gridKey) || {
      latitude: 0, longitude: 0, samples: 0, weightedReports: 0, authors: new Set(), reportTypes: new Set()
    };
    group.latitude += Number(report.latitude);
    group.longitude += Number(report.longitude);
    group.samples += 1;
    group.weightedReports += weight;
    group.authors.add(Number(report.userId));
    group.reportTypes.add(report.reportType);
    groups.set(gridKey, group);
  });
  const reportZones = [...groups.values()]
    .filter((group) => group.authors.size >= 3)
    .map((group) => ({
      latitude: group.latitude / group.samples,
      longitude: group.longitude / group.samples,
      radiusMeters: 220,
      level: group.weightedReports >= 2.5 ? 'elevated' : 'advisory',
      signalCount: group.authors.size,
      source: 'community_reports',
      reportTypes: [...group.reportTypes]
    }));
  const curatedZones = zonesResult.recordset.filter((zone) => {
    const start = Number(zone.startHourLocal);
    const end = Number(zone.endHourLocal);
    return start <= end ? localHour >= start && localHour < end : localHour >= start || localHour < end;
  }).map((zone) => ({
    latitude: Number(zone.latitude),
    longitude: Number(zone.longitude),
    radiusMeters: Number(zone.radiusMeters),
    level: zone.severity,
    name: zone.zoneName,
    source: zone.source
  }));
  return { localHour, zones: [...curatedZones, ...reportZones] };
}

function readAuthToken(req) {
  const cookie = (req.headers.cookie || '')
    .split(';')
    .map((part) => part.trim())
    .find((part) => part.startsWith(`${tokenCookieName}=`));

  return cookie ? decodeURIComponent(cookie.slice(tokenCookieName.length + 1)) : null;
}

async function verifySessionToken(req) {
  let token;
  try {
    token = readAuthToken(req);
  } catch {
    const error = new Error('Oturum bilgisi geçersiz.');
    error.authStatus = 401;
    throw error;
  }
  if (!token) {
    const error = new Error('Oturum açmanız gerekiyor.');
    error.authStatus = 401;
    throw error;
  }

  let payload;
  try {
    payload = jwt.verify(token, jwtSecret);
  } catch (error) {
    if (error.name === 'JsonWebTokenError' || error.name === 'TokenExpiredError') {
      const authError = new Error('Oturum süresi dolmuş veya geçersiz.');
      authError.authStatus = 401;
      throw authError;
    }
    throw error;
  }

  const userId = Number(payload.sub);
  if (!Number.isSafeInteger(userId) || userId < 1) {
    const error = new Error('Oturum geçersiz.');
    error.authStatus = 401;
    throw error;
  }

  const pool = await getPool();
  const result = await pool.request()
    .input('userId', sql.Int, userId)
    .query("SELECT token_version AS tokenVersion FROM dbo.users WHERE user_id = @userId AND account_status = N'active'");
  if (!result.recordset[0] || result.recordset[0].tokenVersion !== payload.tokenVersion) {
    const error = new Error('Oturum geçersiz veya süresi dolmuş.');
    error.authStatus = 401;
    throw error;
  }

  return { userId, tokenVersion: result.recordset[0].tokenVersion };
}

function userRoom(userId) {
  return `user:${userId}`;
}

function emitNotificationsChanged(userIds) {
  for (const targetUserId of new Set(userIds)) {
    io.to(userRoom(targetUserId)).emit('notifications:changed');
  }
}

function emitFriendshipsChanged(userIds) {
  for (const targetUserId of new Set(userIds)) {
    io.to(userRoom(targetUserId)).emit('friendships:changed');
  }
}

const onlineUsers = new Map();

function isUserVisibleOnline(userId) {
  const state = onlineUsers.get(Number(userId));
  return Boolean(state && state.socketCount > 0 && state.visible);
}

function setUserOnlineVisibility(userId, visible) {
  const key = Number(userId);
  const current = onlineUsers.get(key) || { socketCount: 0, visible: true };
  current.visible = Boolean(visible);
  onlineUsers.set(key, current);
}

function disconnectUserSockets(userId) {
  io.in(userRoom(userId)).disconnectSockets(true);
}

io.use(async (socket, next) => {
  try {
    const origin = socket.handshake.headers.origin;
    if (origin) {
      let originHost = null;
      try { originHost = new URL(origin).host; } catch { originHost = null; }
      const requestHost = socket.handshake.headers.host;
      if (originHost !== requestHost && !allowedFrontendOrigins.has(origin)) {
        return next(new Error('Yetkisiz kaynak.'));
      }
    }
    const session = await verifySessionToken(socket.handshake);
    socket.data.userId = session.userId;
    socket.data.tokenVersion = session.tokenVersion;
    return next();
  } catch (error) {
    if (error.authStatus === 401) {
      return next(new Error(error.message));
    }
    console.error('Socket.IO oturum doğrulaması başarısız:', error.message);
    return next(new Error('Oturum doğrulanamadı.'));
  }
});

io.on('connection', (socket) => {
  const uid = socket.data.userId;
  socket.join(userRoom(uid));
  const state = onlineUsers.get(uid) || { socketCount: 0, visible: true };
  state.socketCount += 1;
  onlineUsers.set(uid, state);

  socket.on('disconnect', () => {
    const current = onlineUsers.get(uid);
    if (!current) return;
    current.socketCount = Math.max(0, current.socketCount - 1);
    if (current.socketCount === 0 && current.visible) onlineUsers.delete(uid);
  });
});

async function requireAuth(req, res, next) {
  try {
    const session = await verifySessionToken(req);
    req.userId = session.userId;
    return next();
  } catch (error) {
    if (error.authStatus === 401) {
      return res.status(401).json({ error: error.message });
    }
    console.error('Oturum doğrulaması başarısız:', error.message);
    return res.status(503).json({ error: 'Oturum doğrulanamadı.' });
  }
}

function hashActionToken(token) {
  return crypto.createHash('sha256').update(token).digest('hex');
}

async function createActionToken(pool, userId, purpose, lifetimeMinutes) {
  const token = crypto.randomBytes(32).toString('base64url');
  const tokenHash = hashActionToken(token);
  const transaction = new sql.Transaction(pool);
  await transaction.begin();
  try {
    await new sql.Request(transaction)
      .input('userId', sql.Int, userId)
      .input('purpose', sql.NVarChar(30), purpose)
      .query(`UPDATE dbo.auth_tokens SET used_at = SYSUTCDATETIME()
              WHERE user_id = @userId AND purpose = @purpose AND used_at IS NULL`);
    await new sql.Request(transaction)
      .input('userId', sql.Int, userId)
      .input('purpose', sql.NVarChar(30), purpose)
      .input('tokenHash', sql.Char(64), tokenHash)
      .input('lifetimeMinutes', sql.Int, lifetimeMinutes)
      .query(`INSERT INTO dbo.auth_tokens (user_id, purpose, token_hash, expires_at)
              VALUES (@userId, @purpose, @tokenHash, DATEADD(MINUTE, @lifetimeMinutes, SYSUTCDATETIME()))`);
    await transaction.commit();
    return token;
  } catch (error) {
    try { await transaction.rollback(); } catch { /* İşlem kapanmış olabilir. */ }
    throw error;
  }
}

function resolveAppBaseUrl() {
  const raw = (process.env.APP_BASE_URL || `http://localhost:${PORT}`).trim();
  let parsed;
  try {
    parsed = new URL(raw);
  } catch {
    throw new Error('APP_BASE_URL geçerli bir HTTP/HTTPS adresi olmalıdır.');
  }
  if (!['http:', 'https:'].includes(parsed.protocol)) {
    throw new Error('APP_BASE_URL yalnızca http veya https protokolünü kullanabilir.');
  }
  if (process.env.NODE_ENV === 'production' && parsed.protocol !== 'https:') {
    throw new Error('Üretim ortamında APP_BASE_URL https:// ile başlamalıdır.');
  }
  return parsed.toString().replace(/\/+$/, '');
}

const appBaseUrl = resolveAppBaseUrl();

function makeTokenPageUrl(mode, token) {
  const url = new URL('auth.html', `${appBaseUrl}/`);
  url.searchParams.set('mode', mode);
  url.hash = new URLSearchParams({ token }).toString();
  return url.toString();
}

function makeShareTripUrl(shareToken) {
  const url = new URL('shared-trip.html', `${appBaseUrl}/`);
  url.searchParams.set('token', shareToken);
  return url.toString();
}

function issueAuthCookie(res, user, rememberMe = true) {
  const token = jwt.sign(
    { username: user.username, tokenVersion: user.tokenVersion ?? 0 },
    jwtSecret,
    { subject: String(user.userId), expiresIn: rememberMe ? '7d' : '12h' }
  );
  const options = rememberMe ? cookieOptions : { ...cookieOptions, maxAge: undefined };
  res.cookie(tokenCookieName, token, options);
}

function userSummary(user) {
  return {
    userId: user.userId,
    username: user.username,
    email: user.email,
    fullName: user.fullName,
    phone: user.phone
  };
}

if (process.env.NODE_ENV === 'production'
    && (process.env.EMAIL_TRANSPORT || 'smtp') !== 'smtp') {
  throw new Error('Üretim ortamında EMAIL_TRANSPORT=smtp olarak ayarlanmalıdır.');
}

// Sağlık / Durum kontrolü
app.get('/api/health', async (req, res) => {
  try {
    const databaseName = await checkDatabaseConnection();
    res.json({
      ok: true,
      service: 'SheWay API',
      database: { connected: true, name: databaseName }
    });
  } catch (error) {
    console.error('Veritabanı bağlantı kontrolü başarısız:', error.message);
    res.status(503).json({
      ok: false,
      service: 'SheWay API',
      database: { connected: false }
    });
  }
});

app.get('/api/config', (req, res) => {
  res.json({ googleClientId: googleClientId || null });
});

// Kayıt: parola özeti ve profil bilgileri tek transaction içinde kaydedilir.
app.post('/api/auth/register', registerRateLimiter, async (req, res) => {
  const body = req.body || {};
  const fullName = typeof body.fullName === 'string' ? body.fullName.trim() : '';
  const username = typeof body.username === 'string'
    ? body.username.trim().replace(/^@/, '').toLowerCase()
    : '';
  const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
  const phone = typeof body.phone === 'string' ? body.phone.trim() : '';
  const password = typeof body.password === 'string' ? body.password : '';
  const passwordConfirm = typeof body.passwordConfirm === 'string' ? body.passwordConfirm : '';

  if (fullName.length < 2 || fullName.length > 120) {
    return res.status(400).json({ error: 'Ad soyad 2–120 karakter olmalıdır.' });
  }
  if (!/^[a-z0-9_]{3,30}$/.test(username)) {
    return res.status(400).json({ error: 'Kullanıcı adı 3–30 karakter olmalı; harf, sayı ve alt çizgi içerebilir.' });
  }
  if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return res.status(400).json({ error: 'Geçerli bir e-posta adresi girin.' });
  }
  if (phone.length < 7 || phone.length > 30) {
    return res.status(400).json({ error: 'Telefon numarası 7–30 karakter olmalıdır.' });
  }
  if (password.length < 8 || Buffer.byteLength(password, 'utf8') > 72) {
    return res.status(400).json({ error: 'Şifre en az 8 karakter olmalı ve 72 baytı aşmamalıdır.' });
  }
  if (password !== passwordConfirm) {
    return res.status(400).json({ error: 'Şifre tekrarı eşleşmiyor.' });
  }
  if (body.termsAccepted !== true) {
    return res.status(400).json({ error: 'Devam etmek için kullanım koşullarını kabul etmelisiniz.' });
  }

  let transaction;
  try {
    const passwordHash = await bcrypt.hash(password, 12);
    const pool = await getPool();
    transaction = new sql.Transaction(pool);
    await transaction.begin();

    const userResult = await new sql.Request(transaction)
      .input('username', sql.NVarChar(30), username)
      .input('email', sql.NVarChar(254), email)
      .input('passwordHash', sql.NVarChar(255), passwordHash)
      .query(`
        INSERT INTO dbo.users (username, email, password_hash, terms_accepted_at)
        OUTPUT INSERTED.user_id AS userId
        VALUES (@username, @email, @passwordHash, SYSUTCDATETIME())
      `);

    const userId = userResult.recordset[0].userId;
    await new sql.Request(transaction)
      .input('userId', sql.Int, userId)
      .input('fullName', sql.NVarChar(120), fullName)
      .input('phone', sql.NVarChar(30), phone)
      .query('INSERT INTO dbo.profiles (user_id, full_name, phone) VALUES (@userId, @fullName, @phone)');

    await transaction.commit();
    const user = { userId, username, email, fullName, phone, tokenVersion: 0 };
    const verificationToken = await createActionToken(pool, userId, 'email_verification', 24 * 60);
    let emailSent = false;
    let emailDelivery = null;
    try {
      const sent = await sendVerificationEmail(email, makeTokenPageUrl('verify', verificationToken));
      emailSent = true;
      emailDelivery = sent.mode;
    } catch (mailError) {
      console.error('Doğrulama e-postası gönderilemedi:', mailError.message);
    }
    return res.status(201).json({
      ok: true,
      verificationRequired: true,
      emailSent,
      emailDelivery,
      message: emailSent
        ? 'Hesap oluşturuldu. Devam etmek için e-posta adresini doğrula.'
        : 'Hesap oluşturuldu ancak doğrulama e-postası gönderilemedi. Yeniden gönderme seçeneğini kullan.',
      user: userSummary(user)
    });
  } catch (error) {
    if (transaction) {
      try { await transaction.rollback(); } catch { /* İşlem kapanmış olabilir. */ }
    }
    if (error.number === 2601 || error.number === 2627) {
      return res.status(409).json({ error: 'Bu e-posta adresi veya kullanıcı adı zaten kullanılıyor.' });
    }
    console.error('Kayıt işlemi başarısız:', error.message);
    return res.status(500).json({ error: 'Kayıt sırasında beklenmeyen bir hata oluştu.' });
  }
});

app.post('/api/auth/login', loginRateLimiter, async (req, res) => {
  const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
  const password = typeof req.body?.password === 'string' ? req.body.password : '';
  if (!email || !password) {
    return res.status(400).json({ error: 'E-posta adresi ve şifre gereklidir.' });
  }

  try {
    const pool = await getPool();
    const result = await pool.request()
      .input('email', sql.NVarChar(254), email)
      .query(`
        SELECT u.user_id AS userId, u.username, u.email, u.password_hash AS passwordHash,
               u.email_verified AS emailVerified, u.token_version AS tokenVersion,
               p.full_name AS fullName, p.phone
        FROM dbo.users AS u
        LEFT JOIN dbo.profiles AS p ON p.user_id = u.user_id
        WHERE u.email = @email AND u.account_status = N'active'
      `);
    const user = result.recordset[0];
    const passwordMatches = user?.passwordHash ? await bcrypt.compare(password, user.passwordHash) : false;
    if (!passwordMatches) {
      return res.status(401).json({ error: 'E-posta adresi veya şifre hatalı.' });
    }
    if (!user.emailVerified) {
      return res.status(403).json({ error: 'E-posta adresini doğrula. Gerekirse doğrulama bağlantısını yeniden iste.' });
    }

    const rememberMe = req.body?.rememberMe !== false;
    issueAuthCookie(res, user, rememberMe);
    return res.json({ ok: true, user: userSummary(user) });
  } catch (error) {
    console.error('Giriş işlemi başarısız:', error.message);
    return res.status(500).json({ error: 'Giriş sırasında beklenmeyen bir hata oluştu.' });
  }
});

app.post('/api/auth/verify-email', verifyEmailRateLimiter, async (req, res) => {
  const token = typeof req.body?.token === 'string' ? req.body.token : '';
  if (!/^[A-Za-z0-9_-]{43}$/.test(token)) {
    return res.status(400).json({ error: 'Doğrulama bağlantısı geçersiz veya süresi dolmuş.' });
  }

  let transaction;
  try {
    const pool = await getPool();
    transaction = new sql.Transaction(pool);
    await transaction.begin();
    const result = await new sql.Request(transaction)
      .input('tokenHash', sql.Char(64), hashActionToken(token))
      .query(`
        UPDATE dbo.auth_tokens
        SET used_at = SYSUTCDATETIME()
        OUTPUT INSERTED.user_id AS userId
        WHERE token_hash = @tokenHash AND purpose = N'email_verification'
          AND used_at IS NULL AND expires_at > SYSUTCDATETIME()
      `);
    const userId = result.recordset[0]?.userId;
    if (!userId) {
      await transaction.rollback();
      return res.status(400).json({ error: 'Doğrulama bağlantısı geçersiz veya süresi dolmuş.' });
    }

    await new sql.Request(transaction)
      .input('userId', sql.Int, userId)
      .query('UPDATE dbo.users SET email_verified = 1 WHERE user_id = @userId');
    await new sql.Request(transaction)
      .input('userId', sql.Int, userId)
      .query(`UPDATE dbo.auth_tokens SET used_at = SYSUTCDATETIME()
              WHERE user_id = @userId AND purpose = N'email_verification' AND used_at IS NULL`);
    await transaction.commit();
    return res.json({ ok: true, message: 'E-posta adresin doğrulandı. Giriş yapabilirsin.' });
  } catch (error) {
    if (transaction) {
      try { await transaction.rollback(); } catch { /* İşlem kapanmış olabilir. */ }
    }
    console.error('E-posta doğrulama başarısız:', error.message);
    return res.status(500).json({ error: 'E-posta doğrulaması yapılamadı.' });
  }
});

app.post('/api/auth/resend-verification', passwordResetRequestRateLimiter, async (req, res) => {
  const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
  const genericResponse = {
    ok: true,
    message: 'Hesap bu e-postayla kayıtlıysa yeni bir doğrulama bağlantısı gönderildi.'
  };
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) {
    return res.json(genericResponse);
  }

  try {
    const pool = await getPool();
    const result = await pool.request()
      .input('email', sql.NVarChar(254), email)
      .query(`SELECT user_id AS userId FROM dbo.users
              WHERE email = @email AND email_verified = 0 AND account_status = N'active'`);
    const user = result.recordset[0];
    if (user) {
      const token = await createActionToken(pool, user.userId, 'email_verification', 24 * 60);
      await sendVerificationEmail(email, makeTokenPageUrl('verify', token));
    }
  } catch (error) {
    console.error('Doğrulama bağlantısı yeniden gönderilemedi:', error.message);
  }
  return res.json(genericResponse);
});

app.post('/api/auth/password/forgot', passwordResetRequestRateLimiter, async (req, res) => {
  const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
  const genericResponse = {
    ok: true,
    message: 'Hesap bu e-postayla kayıtlıysa şifre yenileme bağlantısı gönderildi.'
  };
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) {
    return res.json(genericResponse);
  }

  try {
    const pool = await getPool();
    const result = await pool.request()
      .input('email', sql.NVarChar(254), email)
      .query(`SELECT user_id AS userId FROM dbo.users
              WHERE email = @email AND email_verified = 1 AND account_status = N'active'`);
    const user = result.recordset[0];
    if (user) {
      const token = await createActionToken(pool, user.userId, 'password_reset', 60);
      await sendPasswordResetEmail(email, makeTokenPageUrl('reset', token));
    }
  } catch (error) {
    console.error('Şifre yenileme bağlantısı gönderilemedi:', error.message);
  }
  return res.json(genericResponse);
});

app.post('/api/auth/password/reset', passwordResetRateLimiter, async (req, res) => {
  const token = typeof req.body?.token === 'string' ? req.body.token : '';
  const password = typeof req.body?.password === 'string' ? req.body.password : '';
  const passwordConfirm = typeof req.body?.passwordConfirm === 'string' ? req.body.passwordConfirm : '';
  if (!/^[A-Za-z0-9_-]{43}$/.test(token)) {
    return res.status(400).json({ error: 'Şifre yenileme bağlantısı geçersiz veya süresi dolmuş.' });
  }
  if (password.length < 8 || Buffer.byteLength(password, 'utf8') > 72) {
    return res.status(400).json({ error: 'Şifre en az 8 karakter olmalı ve 72 baytı aşmamalıdır.' });
  }
  if (password !== passwordConfirm) {
    return res.status(400).json({ error: 'Şifre tekrarı eşleşmiyor.' });
  }

  let transaction;
  try {
    const passwordHash = await bcrypt.hash(password, 12);
    const pool = await getPool();
    transaction = new sql.Transaction(pool);
    await transaction.begin();
    const result = await new sql.Request(transaction)
      .input('tokenHash', sql.Char(64), hashActionToken(token))
      .query(`
        UPDATE dbo.auth_tokens
        SET used_at = SYSUTCDATETIME()
        OUTPUT INSERTED.user_id AS userId
        WHERE token_hash = @tokenHash AND purpose = N'password_reset'
          AND used_at IS NULL AND expires_at > SYSUTCDATETIME()
      `);
    const userId = result.recordset[0]?.userId;
    if (!userId) {
      await transaction.rollback();
      return res.status(400).json({ error: 'Şifre yenileme bağlantısı geçersiz veya süresi dolmuş.' });
    }

    await new sql.Request(transaction)
      .input('userId', sql.Int, userId)
      .input('passwordHash', sql.NVarChar(255), passwordHash)
      .query(`UPDATE dbo.users SET password_hash = @passwordHash,
              token_version = token_version + 1 WHERE user_id = @userId`);
    await new sql.Request(transaction)
      .input('userId', sql.Int, userId)
      .query(`UPDATE dbo.auth_tokens SET used_at = SYSUTCDATETIME()
              WHERE user_id = @userId AND used_at IS NULL`);
    await transaction.commit();
    disconnectUserSockets(userId);
    return res.json({ ok: true, message: 'Şifren yenilendi. Yeni şifrenle giriş yapabilirsin.' });
  } catch (error) {
    if (transaction) {
      try { await transaction.rollback(); } catch { /* İşlem kapanmış olabilir. */ }
    }
    console.error('Şifre yenileme başarısız:', error.message);
    return res.status(500).json({ error: 'Şifre yenilenemedi.' });
  }
});

app.post('/api/auth/google', googleAuthRateLimiter, async (req, res) => {
  if (!googleClientId) {
    return res.status(503).json({ error: 'Google girişi henüz yapılandırılmadı.' });
  }
  const credential = typeof req.body?.credential === 'string' ? req.body.credential : '';
  if (!credential || credential.length > 10000) {
    return res.status(400).json({ error: 'Google kimlik bilgisi geçersiz.' });
  }

  try {
    const ticket = await googleAuthClient.verifyIdToken({ idToken: credential, audience: googleClientId });
    const googleUser = ticket.getPayload();
    if (!googleUser?.sub || !googleUser.email || googleUser.email_verified !== true) {
      return res.status(401).json({ error: 'Google hesabının doğrulanmış e-posta bilgisi gerekli.' });
    }

    const pool = await getPool();
    let result = await pool.request()
      .input('provider', sql.NVarChar(30), 'google')
      .input('providerSubject', sql.NVarChar(255), googleUser.sub)
      .query(`
        SELECT u.user_id AS userId, u.username, u.email, u.token_version AS tokenVersion,
               p.full_name AS fullName, p.phone
        FROM dbo.oauth_accounts AS oa
        JOIN dbo.users AS u ON u.user_id = oa.user_id
        LEFT JOIN dbo.profiles AS p ON p.user_id = u.user_id
        WHERE oa.provider = @provider AND oa.provider_subject = @providerSubject
          AND u.account_status = N'active'
      `);
    let user = result.recordset[0];

    if (!user) {
      const email = googleUser.email.trim().toLowerCase();
      const byEmail = await pool.request()
        .input('email', sql.NVarChar(254), email)
        .query(`SELECT u.user_id AS userId, u.username, u.email, u.email_verified AS emailVerified,
                       u.token_version AS tokenVersion, p.full_name AS fullName, p.phone
                FROM dbo.users AS u LEFT JOIN dbo.profiles AS p ON p.user_id = u.user_id
                WHERE u.email = @email AND u.account_status = N'active'`);
      user = byEmail.recordset[0];

      if (!user && req.body?.termsAccepted !== true) {
        return res.status(400).json({ error: 'Yeni hesap oluşturmak için kullanım koşullarını kabul etmelisiniz.' });
      }

      const transaction = new sql.Transaction(pool);
      await transaction.begin();
      try {
        if (!user) {
          const base = email.split('@')[0].toLowerCase().replace(/[^a-z0-9_]/g, '_').slice(0, 16) || 'user';
          const suffix = crypto.createHash('sha256').update(googleUser.sub).digest('hex').slice(0, 8);
          const username = `${base}_${suffix}`;
          const inserted = await new sql.Request(transaction)
            .input('username', sql.NVarChar(30), username)
            .input('email', sql.NVarChar(254), email)
            .query(`INSERT INTO dbo.users (username, email, password_hash, email_verified, terms_accepted_at)
                    OUTPUT INSERTED.user_id AS userId, INSERTED.token_version AS tokenVersion
                    VALUES (@username, @email, NULL, 1, SYSUTCDATETIME())`);
          const userId = inserted.recordset[0].userId;
          const fullName = String(googleUser.name || username).slice(0, 120);
          await new sql.Request(transaction)
            .input('userId', sql.Int, userId)
            .input('fullName', sql.NVarChar(120), fullName)
            .query('INSERT INTO dbo.profiles (user_id, full_name) VALUES (@userId, @fullName)');
          user = { userId, username, email, fullName, phone: null, tokenVersion: 0 };
        } else if (!user.emailVerified) {
          await new sql.Request(transaction)
            .input('userId', sql.Int, user.userId)
            .query('UPDATE dbo.users SET email_verified = 1 WHERE user_id = @userId');
        }

        await new sql.Request(transaction)
          .input('userId', sql.Int, user.userId)
          .input('provider', sql.NVarChar(30), 'google')
          .input('providerSubject', sql.NVarChar(255), googleUser.sub)
          .query('INSERT INTO dbo.oauth_accounts (user_id, provider, provider_subject) VALUES (@userId, @provider, @providerSubject)');
        await transaction.commit();
      } catch (error) {
        try { await transaction.rollback(); } catch { /* İşlem kapanmış olabilir. */ }
        throw error;
      }
    }

    const rememberMe = req.body?.rememberMe !== false;
    issueAuthCookie(res, user, rememberMe);
    return res.json({ ok: true, user: userSummary(user) });
  } catch (error) {
    console.error('Google girişi başarısız:', error.message);
    return res.status(401).json({ error: 'Google ile giriş doğrulanamadı.' });
  }
});

app.get('/api/auth/me', requireAuth, async (req, res) => {
  try {
    const pool = await getPool();
    const result = await pool.request()
      .input('userId', sql.Int, req.userId)
      .query(`
        SELECT u.user_id AS userId, u.username, u.email,
               p.full_name AS fullName, p.phone,
               p.blood_group AS bloodGroup, p.share_blood_group AS shareBloodGroup
        FROM dbo.users AS u
        LEFT JOIN dbo.profiles AS p ON p.user_id = u.user_id
        WHERE u.user_id = @userId AND u.account_status = N'active'
      `);
    if (!result.recordset[0]) {
      res.clearCookie(tokenCookieName, { ...cookieOptions, maxAge: undefined });
      return res.status(401).json({ error: 'Hesap bulunamadı veya etkin değil.' });
    }
    return res.json({ ok: true, user: result.recordset[0] });
  } catch (error) {
    console.error('Oturum kontrolü başarısız:', error.message);
    return res.status(500).json({ error: 'Oturum kontrolü yapılamadı.' });
  }
});

app.put('/api/profile', requireAuth, async (req, res) => {
  const body = req.body || {};
  const fullName = typeof body.fullName === 'string' ? body.fullName.trim() : '';
  const username = typeof body.username === 'string'
    ? body.username.trim().replace(/^@/, '').toLowerCase()
    : '';
  const phone = typeof body.phone === 'string' ? body.phone.trim() : '';
  const bloodGroup = body.bloodGroup === '' || body.bloodGroup == null ? null : body.bloodGroup;
  const shareBloodGroup = body.shareBloodGroup;
  const allowedBloodGroups = new Set(['A+', 'A-', 'B+', 'B-', 'AB+', 'AB-', 'O+', 'O-']);

  if (fullName.length < 2 || fullName.length > 120) {
    return res.status(400).json({ error: 'Ad soyad 2–120 karakter olmalıdır.' });
  }
  if (!/^[a-z0-9_]{3,30}$/.test(username)) {
    return res.status(400).json({ error: 'Kullanıcı adı 3–30 karakter olmalı; harf, sayı ve alt çizgi içerebilir.' });
  }
  if (phone.length < 7 || phone.length > 30) {
    return res.status(400).json({ error: 'Telefon numarası 7–30 karakter olmalıdır.' });
  }
  if (bloodGroup !== null && !allowedBloodGroups.has(bloodGroup)) {
    return res.status(400).json({ error: 'Seçilen kan grubu geçerli değil.' });
  }
  if (typeof shareBloodGroup !== 'boolean' || (shareBloodGroup && !bloodGroup)) {
    return res.status(400).json({ error: 'Kan grubu paylaşımı için geçerli bir kan grubu seçin.' });
  }

  let transaction;
  try {
    const pool = await getPool();
    transaction = new sql.Transaction(pool);
    await transaction.begin();
    await new sql.Request(transaction)
      .input('userId', sql.Int, req.userId)
      .input('username', sql.NVarChar(30), username)
      .query('UPDATE dbo.users SET username = @username WHERE user_id = @userId');
    await new sql.Request(transaction)
      .input('userId', sql.Int, req.userId)
      .input('fullName', sql.NVarChar(120), fullName)
      .input('phone', sql.NVarChar(30), phone)
      .input('bloodGroup', sql.NVarChar(3), bloodGroup)
      .input('shareBloodGroup', sql.Bit, shareBloodGroup)
      .query(`
        UPDATE dbo.profiles
        SET full_name = @fullName, phone = @phone, blood_group = @bloodGroup,
            share_blood_group = @shareBloodGroup, updated_at = SYSUTCDATETIME()
        WHERE user_id = @userId
      `);
    await transaction.commit();

    const result = await pool.request()
      .input('userId', sql.Int, req.userId)
      .query(`
        SELECT u.user_id AS userId, u.username, u.email,
               p.full_name AS fullName, p.phone,
               p.blood_group AS bloodGroup, p.share_blood_group AS shareBloodGroup
        FROM dbo.users AS u
        JOIN dbo.profiles AS p ON p.user_id = u.user_id
        WHERE u.user_id = @userId
      `);
    return res.json({ ok: true, user: result.recordset[0] });
  } catch (error) {
    if (transaction) {
      try { await transaction.rollback(); } catch { /* İşlem kapanmış olabilir. */ }
    }
    if (error.number === 2601 || error.number === 2627) {
      return res.status(409).json({ error: 'Bu kullanıcı adı zaten kullanılıyor.' });
    }
    console.error('Profil güncellemesi başarısız:', error.message);
    return res.status(500).json({ error: 'Profil güncellenemedi.' });
  }
});

app.get('/api/maps/places', requireAuth, placesRateLimiter, async (req, res) => {
  const latitude = Number(req.query.latitude);
  const longitude = Number(req.query.longitude);
  const radiusMeters = Number(req.query.radius || 1800);
  if (!Number.isFinite(latitude) || latitude < -90 || latitude > 90
      || !Number.isFinite(longitude) || longitude < -180 || longitude > 180
      || !Number.isInteger(radiusMeters) || radiusMeters < 250 || radiusMeters > 3000) {
    return res.status(400).json({ error: 'Geçerli konum ve 250–3000 metre arası arama yarıçapı girin.' });
  }

  try {
    const result = await findNearbyPlaces(latitude, longitude, radiusMeters);
    return res.json({
      source: 'OpenStreetMap',
      radiusMeters,
      places: result.places,
      dataTimestamp: result.dataTimestamp
    });
  } catch (error) {
    console.error('Yakındaki harita noktaları yüklenemedi:', error.message);
    return res.status(502).json({ error: 'Yakındaki yerler şu anda alınamıyor. Biraz sonra yeniden dene.' });
  }
});

app.post('/api/maps/route', requireAuth, routeRateLimiter, async (req, res) => {
  const destinationText = typeof req.body?.destination === 'string' ? req.body.destination.trim() : '';
  const startAddressText = typeof req.body?.startAddress === 'string' ? req.body.startAddress.trim() : '';
  const hasStartCoords = req.body?.latitude !== undefined && req.body?.latitude !== null && req.body?.latitude !== ''
    && req.body?.longitude !== undefined && req.body?.longitude !== null && req.body?.longitude !== '';
  const latitude = Number(req.body?.latitude);
  const longitude = Number(req.body?.longitude);
  if (destinationText.length < 2 || destinationText.length > 200) {
    return res.status(400).json({ error: 'Varış yeri 2–200 karakter olmalıdır.' });
  }
  if (startAddressText && (startAddressText.length < 2 || startAddressText.length > 200)) {
    return res.status(400).json({ error: 'Başlangıç adresi 2–200 karakter olmalıdır.' });
  }
  if (hasStartCoords && (!Number.isFinite(latitude) || latitude < -90 || latitude > 90
      || !Number.isFinite(longitude) || longitude < -180 || longitude > 180)) {
    return res.status(400).json({ error: 'Geçerli başlangıç konumu bulunamadı.' });
  }
  if (!startAddressText && !hasStartCoords) {
    return res.status(400).json({ error: 'Geçerli başlangıç konumu bulunamadı.' });
  }

  try {
    let startPoint;
    let startLabel = 'Seçilen başlangıç konumu';
    if (startAddressText) {
      const bias = hasStartCoords ? { latitude, longitude } : null;
      const geocodedStart = await geocodeDestination(startAddressText, bias);
      if (!geocodedStart) return res.status(404).json({ error: 'Bu başlangıç noktası Türkiye içinde bulunamadı.' });
      startPoint = { latitude: geocodedStart.latitude, longitude: geocodedStart.longitude };
      startLabel = geocodedStart.displayName;
    } else {
      startPoint = { latitude, longitude };
    }

    const destination = await geocodeDestination(destinationText, startPoint);
    if (!destination) return res.status(404).json({ error: 'Bu varış yeri Türkiye içinde bulunamadı.' });

    const routingResult = await getFootRouteAlternatives(startPoint, destination);
    if (!routingResult) return res.status(404).json({ error: 'Bu iki nokta arasında yaya rotası bulunamadı.' });

    const startSnap = routingResult.snappedStart?.snapDistanceMeters ?? 0;
    const destSnap = routingResult.snappedDestination?.snapDistanceMeters ?? 0;
    if (startSnap > maxWaypointSnapMeters || destSnap > maxWaypointSnapMeters) {
      return res.status(422).json({
        error: 'Başlangıç veya varış noktası yaya yol ağına çok uzak. Daha açık bir adres veya konum seç.'
      });
    }

    const candidateRoutes = routingResult.routes;
    let selectedRoute = candidateRoutes[0];
    let selectionReason = candidateRoutes.length > 1 ? 'shortest_foot_route' : 'single_foot_route';
    let avoidedZoneCount = 0;
    let selectedRiskScore = 0;

    if (candidateRoutes.length > 1) {
      let minLat = 90; let maxLat = -90; let minLon = 180; let maxLon = -180;
      candidateRoutes.forEach((route) => route.geometry.coordinates.forEach(([lon, lat]) => {
        if (lat < minLat) minLat = lat;
        if (lat > maxLat) maxLat = lat;
        if (lon < minLon) minLon = lon;
        if (lon > maxLon) maxLon = lon;
      }));
      const pad = 0.004;
      let zones = [];
      try {
        const pool = await getPool();
        zones = (await loadActiveRiskZonesForBounds(pool, minLat - pad, maxLat + pad, minLon - pad, maxLon + pad)).zones;
      } catch {
        zones = [];
      }
      if (zones.length) {
        const shortestDistance = candidateRoutes[0].distanceMeters;
        const scored = candidateRoutes.map((route, index) => ({
          route,
          index,
          ...scoreRouteAgainstRiskZones(route, zones)
        })).filter((entry) => entry.route.distanceMeters <= Math.max(shortestDistance * 1.6, shortestDistance + 500));
        scored.sort((a, b) => (a.riskScore - b.riskScore) || (a.route.distanceMeters - b.route.distanceMeters));
        const best = scored[0];
        if (best) {
          selectedRoute = best.route;
          selectedRiskScore = best.riskScore;
          const primaryRisk = scoreRouteAgainstRiskZones(candidateRoutes[0], zones);
          if (best.index !== 0 && best.riskScore < primaryRisk.riskScore) {
            selectionReason = 'lowest_risk_alternative';
            avoidedZoneCount = Math.max(0, primaryRisk.matchedZones - best.matchedZones);
          }
        }
      }
    }

    const snapWarning = (startSnap > 150 || destSnap > 150)
      ? 'Seçilen nokta en yakın yürüyüş yoluna hizalandı; haritadaki başlangıç ve bitiş işaretlerini kontrol et.'
      : null;

    return res.json({
      destination: destination.displayName,
      destinationPoint: { latitude: destination.latitude, longitude: destination.longitude },
      startLabel,
      startPoint,
      snappedStart: routingResult.snappedStart,
      snappedDestination: routingResult.snappedDestination,
      snapWarning,
      route: selectedRoute,
      selectionReason,
      alternativesEvaluated: candidateRoutes.length,
      avoidedZoneCount,
      riskScore: selectedRiskScore
    });
  } catch (error) {
    console.error('Yürüyüş rotası hesaplanamadı:', error.message);
    return res.status(502).json({ error: 'Harita servislerine ulaşılamadı. Biraz sonra yeniden dene.' });
  }
});

app.get('/api/maps/risk', requireAuth, async (req, res) => {
  const latitude = Number(req.query.latitude);
  const longitude = Number(req.query.longitude);
  const radiusMeters = Number(req.query.radius || 2000);
  if (!Number.isFinite(latitude) || latitude < -90 || latitude > 90
      || !Number.isFinite(longitude) || longitude < -180 || longitude > 180
      || !Number.isInteger(radiusMeters) || radiusMeters < 250 || radiusMeters > 3000) {
    return res.status(400).json({ error: 'Geçerli konum ve 250–3000 metre arası arama yarıçapı girin.' });
  }
  try {
    const latDelta = radiusMeters / 110000;
    const lonDelta = radiusMeters / Math.max(10000, 110000 * Math.cos(latitude * Math.PI / 180));
    const pool = await getPool();
    const { localHour, zones } = await loadActiveRiskZonesForBounds(
      pool,
      latitude - latDelta,
      latitude + latDelta,
      longitude - lonDelta,
      longitude + lonDelta
    );
    const filtered = zones.filter((zone) => (
      pointDistanceMeters(latitude, longitude, zone.latitude, zone.longitude) <= radiusMeters
    ));
    return res.json({ localHour, radiusMeters, zones: filtered });
  } catch (error) {
    console.error('Saat dilimine göre risk bilgisi yüklenemedi:', error.message);
    return res.status(500).json({ error: 'Dikkat bildirimleri şu anda alınamıyor.' });
  }
});

app.post('/api/reports', requireAuth, async (req, res) => {
  const latitude = Number(req.body?.latitude);
  const longitude = Number(req.body?.longitude);
  const reportType = req.body?.reportType;
  const note = typeof req.body?.note === 'string' ? req.body.note.trim() : '';
  const allowedTypes = new Set(['poor_lighting', 'isolated', 'hazard', 'harassment', 'other']);
  if (!Number.isFinite(latitude) || latitude < -90 || latitude > 90
      || !Number.isFinite(longitude) || longitude < -180 || longitude > 180
      || !allowedTypes.has(reportType) || note.length > 300) {
    return res.status(400).json({ error: 'Bildirim türü veya konum bilgisi geçersiz.' });
  }
  try {
    const pool = await getPool();
    const recentCount = await pool.request()
      .input('userId', sql.Int, req.userId)
      .query(`SELECT COUNT_BIG(*) AS reportCount FROM dbo.user_reports
              WHERE user_id = @userId AND reported_at >= DATEADD(HOUR, -1, SYSUTCDATETIME())`);
    if (Number(recentCount.recordset[0].reportCount) >= 3) {
      return res.status(429).json({ error: 'Saatte en fazla üç konum bildirimi gönderebilirsin.' });
    }
    await pool.request()
      .input('userId', sql.Int, req.userId)
      .input('latitude', sql.Decimal(9, 6), latitude)
      .input('longitude', sql.Decimal(9, 6), longitude)
      .input('reportType', sql.NVarChar(24), reportType)
      .input('note', sql.NVarChar(300), note || null)
      .query(`INSERT INTO dbo.user_reports (user_id, latitude, longitude, report_type, note)
              VALUES (@userId, @latitude, @longitude, @reportType, @note)`);
    return res.status(201).json({ ok: true, message: 'Bildirim alındı. Haritada yoğunluk için en az üç farklı kullanıcıdan bildirim gerekir.' });
  } catch (error) {
    console.error('Konum bildirimi kaydedilemedi:', error.message);
    return res.status(500).json({ error: 'Konum bildirimi kaydedilemedi.' });
  }
});

app.get('/api/journeys/active', requireAuth, async (req, res) => {
  try {
    const pool = await getPool();
    const result = await pool.request()
      .input('userId', sql.Int, req.userId)
      .query(`
        SELECT TOP (1)
          journey_share_id AS journeyId,
          destination,
          status,
          current_latitude AS latitude,
          current_longitude AS longitude,
          location_accuracy_meters AS accuracyMeters,
          battery_percent AS batteryPercent,
          estimated_arrival_at AS estimatedArrivalAt,
          expires_at AS expiresAt,
          updated_at AS updatedAt
        FROM dbo.journey_shares
        WHERE owner_user_id = @userId
          AND status IN (N'active', N'overdue')
          AND expires_at > SYSUTCDATETIME()
        ORDER BY created_at DESC, journey_share_id DESC
      `);
    return res.json({ journey: result.recordset[0] || null });
  } catch (error) {
    console.error('Etkin yolculuk bilgisi yüklenemedi:', error.message);
    return res.status(500).json({ error: 'Etkin yolculuk bilgisi alınamadı.' });
  }
});

app.post('/api/journeys', requireAuth, journeyCreateRateLimiter, async (req, res) => {
  const destination = typeof req.body?.destination === 'string' ? req.body.destination.trim() : '';
  const latitude = Number(req.body?.latitude);
  const longitude = Number(req.body?.longitude);
  const durationSeconds = Number(req.body?.durationSeconds);
  const batteryPercent = req.body?.batteryPercent === null || req.body?.batteryPercent === undefined
    ? null : Number(req.body.batteryPercent);
  const accuracyMeters = req.body?.accuracyMeters === null || req.body?.accuracyMeters === undefined
    ? null : Number(req.body.accuracyMeters);
  if (destination.length < 2 || destination.length > 200
      || !Number.isFinite(latitude) || latitude < -90 || latitude > 90
      || !Number.isFinite(longitude) || longitude < -180 || longitude > 180
      || !Number.isInteger(durationSeconds) || durationSeconds < 1 || durationSeconds > 86400
      || (batteryPercent !== null && (!Number.isInteger(batteryPercent) || batteryPercent < 0 || batteryPercent > 100))
      || (accuracyMeters !== null && (!Number.isFinite(accuracyMeters) || accuracyMeters < 0 || accuracyMeters > 100000))) {
    return res.status(400).json({ error: 'Varış yeri, konum veya tahmini süre geçersiz.' });
  }

  const shareToken = crypto.randomBytes(32).toString('base64url');
  const shareTokenHash = crypto.createHash('sha256').update(shareToken).digest('hex');
  const shareUrl = makeShareTripUrl(shareToken);
  try {
    const pool = await getPool();
    const result = await pool.request()
      .input('userId', sql.Int, req.userId)
      .input('tokenHash', sql.Char(64), shareTokenHash)
      .input('destination', sql.NVarChar(200), destination)
      .input('latitude', sql.Decimal(9, 6), latitude)
      .input('longitude', sql.Decimal(9, 6), longitude)
      .input('accuracyMeters', sql.Decimal(9, 2), accuracyMeters)
      .input('batteryPercent', sql.TinyInt, batteryPercent)
      .input('durationSeconds', sql.Int, durationSeconds)
      .query(`
        INSERT INTO dbo.journey_shares
          (owner_user_id, share_token_hash, destination, current_latitude, current_longitude, location_accuracy_meters, battery_percent,
           estimated_arrival_at, expires_at)
        OUTPUT INSERTED.journey_share_id AS journeyId
        VALUES
          (@userId, @tokenHash, @destination, @latitude, @longitude, @accuracyMeters, @batteryPercent,
           DATEADD(SECOND, @durationSeconds, SYSUTCDATETIME()), DATEADD(HOUR, 12, SYSUTCDATETIME()))
      `);
    await pool.request()
      .input('userId', sql.Int, req.userId)
      .query(`
        MERGE dbo.user_statuses AS target
        USING (SELECT @userId AS user_id) AS source ON target.user_id = source.user_id
        WHEN MATCHED THEN UPDATE SET status = N'on_route', updated_at = SYSUTCDATETIME(), expires_at = DATEADD(HOUR, 12, SYSUTCDATETIME())
        WHEN NOT MATCHED THEN INSERT (user_id, status, expires_at) VALUES (@userId, N'on_route', DATEADD(HOUR, 12, SYSUTCDATETIME()));
      `);
    const journeyNotifications = await pool.request()
      .input('userId', sql.Int, req.userId)
      .query(`
        INSERT INTO dbo.notifications (user_id, notification_type, notification_text)
        OUTPUT INSERTED.user_id AS userId
        SELECT DISTINCT CASE WHEN requester_id = @userId THEN addressee_id ELSE requester_id END,
               N'friend_status', N'Bir SheWay arkadaşın yolculuğa başladı.'
        FROM dbo.friendships
        WHERE status = N'accepted' AND (requester_id = @userId OR addressee_id = @userId)
      `);
    const journeyRecipientIds = journeyNotifications.recordset.map((row) => Number(row.userId)).filter(Boolean);
    emitNotificationsChanged(journeyRecipientIds);
    emitFriendshipsChanged(journeyRecipientIds);
    return res.status(201).json({
      ok: true,
      journeyId: result.recordset[0].journeyId,
      shareUrl,
      expiresInHours: 12
    });
  } catch (error) {
    console.error('Canlı yolculuk başlatılamadı:', error.message);
    return res.status(500).json({ error: 'Yolculuk başlatılamadı. Veritabanı güncellemesini kontrol edip yeniden dene.' });
  }
});

app.patch('/api/journeys/:id/location', requireAuth, async (req, res) => {
  const journeyId = Number(req.params.id);
  const latitude = Number(req.body?.latitude);
  const longitude = Number(req.body?.longitude);
  const rawBatteryPercent = req.body?.batteryPercent;
  const batteryPercent = rawBatteryPercent === null || rawBatteryPercent === undefined
    ? null : Number(rawBatteryPercent);
  const rawAccuracy = req.body?.accuracyMeters;
  const accuracyMeters = rawAccuracy === null || rawAccuracy === undefined ? null : Number(rawAccuracy);
  const durationSeconds = req.body?.durationSeconds === undefined ? null : Number(req.body.durationSeconds);
  if (!Number.isSafeInteger(journeyId) || journeyId < 1
      || !Number.isFinite(latitude) || latitude < -90 || latitude > 90
      || !Number.isFinite(longitude) || longitude < -180 || longitude > 180
      || (batteryPercent !== null && (!Number.isInteger(batteryPercent) || batteryPercent < 0 || batteryPercent > 100))
      || (accuracyMeters !== null && (!Number.isFinite(accuracyMeters) || accuracyMeters < 0 || accuracyMeters > 100000))
      || (durationSeconds !== null && (!Number.isInteger(durationSeconds) || durationSeconds < 1 || durationSeconds > 86400))) {
    return res.status(400).json({ error: 'Geçerli yolculuk ve konum bilgisi gerekli.' });
  }
  try {
    const pool = await getPool();
    const result = await pool.request()
      .input('journeyId', sql.BigInt, journeyId)
      .input('userId', sql.Int, req.userId)
      .input('latitude', sql.Decimal(9, 6), latitude)
      .input('longitude', sql.Decimal(9, 6), longitude)
      .input('accuracyMeters', sql.Decimal(9, 2), accuracyMeters)
      .input('batteryPercent', sql.TinyInt, batteryPercent)
      .input('durationSeconds', sql.Int, durationSeconds)
      .query(`
        UPDATE dbo.journey_shares
        SET current_latitude = @latitude, current_longitude = @longitude,
            location_accuracy_meters = @accuracyMeters,
            battery_percent = @batteryPercent,
            estimated_arrival_at = CASE WHEN @durationSeconds IS NULL THEN estimated_arrival_at
                                        ELSE DATEADD(SECOND, @durationSeconds, SYSUTCDATETIME()) END,
            status = CASE WHEN @durationSeconds IS NOT NULL THEN N'active'
                          WHEN estimated_arrival_at <= SYSUTCDATETIME() THEN N'overdue' ELSE N'active' END,
            updated_at = SYSUTCDATETIME()
        WHERE journey_share_id = @journeyId AND owner_user_id = @userId
          AND status IN (N'active', N'overdue') AND expires_at > SYSUTCDATETIME()
      `);
    if (!result.rowsAffected[0]) return res.status(404).json({ error: 'Aktif yolculuk bulunamadı; yeniden başlat.' });
    return res.json({ ok: true });
  } catch (error) {
    console.error('Canlı konum güncellenemedi:', error.message);
    return res.status(500).json({ error: 'Canlı konum güncellenemedi.' });
  }
});

app.patch('/api/journeys/:id/check-in', requireAuth, async (req, res) => {
  const journeyId = Number(req.params.id);
  if (!Number.isSafeInteger(journeyId) || journeyId < 1) return res.status(400).json({ error: 'Geçersiz yolculuk.' });
  try {
    const pool = await getPool();
    const result = await pool.request()
      .input('journeyId', sql.BigInt, journeyId)
      .input('userId', sql.Int, req.userId)
      .query(`
        UPDATE dbo.journey_shares
        SET status = N'completed', current_latitude = NULL, current_longitude = NULL,
            location_accuracy_meters = NULL, battery_percent = NULL, checked_in_at = SYSUTCDATETIME(), updated_at = SYSUTCDATETIME()
        WHERE journey_share_id = @journeyId AND owner_user_id = @userId
          AND status IN (N'active', N'overdue') AND expires_at > SYSUTCDATETIME()
      `);
    if (!result.rowsAffected[0]) return res.status(404).json({ error: 'Aktif yolculuk bulunamadı.' });
    await pool.request()
      .input('userId', sql.Int, req.userId)
      .query(`
        UPDATE dbo.user_statuses SET status = N'home_safe', updated_at = SYSUTCDATETIME(), expires_at = DATEADD(HOUR, 8, SYSUTCDATETIME())
        WHERE user_id = @userId;
      `);
    const checkInNotifications = await pool.request()
      .input('userId', sql.Int, req.userId)
      .query(`
        INSERT INTO dbo.notifications (user_id, notification_type, notification_text)
        OUTPUT INSERTED.user_id AS userId
        SELECT DISTINCT recipients.user_id, N'journey_safe', N'Bir SheWay kullanıcısı güvenle varış yaptığını bildirdi.'
        FROM (
          SELECT CASE WHEN requester_id = @userId THEN addressee_id ELSE requester_id END AS user_id
          FROM dbo.friendships
          WHERE status = N'accepted' AND (requester_id = @userId OR addressee_id = @userId)
          UNION
          SELECT linked_user_id AS user_id FROM dbo.emergency_contacts
          WHERE owner_user_id = @userId AND linked_user_id IS NOT NULL
        ) AS recipients
      `);
    const checkInRecipientIds = checkInNotifications.recordset.map((row) => Number(row.userId)).filter(Boolean);
    emitNotificationsChanged(checkInRecipientIds);
    emitFriendshipsChanged(checkInRecipientIds);
    return res.json({ ok: true, message: 'Varışın kaydedildi; canlı konum paylaşımı durduruldu.' });
  } catch (error) {
    console.error('Yolculuk check-in kaydedilemedi:', error.message);
    return res.status(500).json({ error: 'Varış onayı kaydedilemedi.' });
  }
});

app.delete('/api/journeys/:id', requireAuth, async (req, res) => {
  const journeyId = Number(req.params.id);
  if (!Number.isSafeInteger(journeyId) || journeyId < 1) return res.status(400).json({ error: 'Geçersiz yolculuk.' });
  try {
    const pool = await getPool();
    const result = await pool.request()
      .input('journeyId', sql.BigInt, journeyId)
      .input('userId', sql.Int, req.userId)
      .query(`
        UPDATE dbo.journey_shares
        SET status = N'cancelled',
            current_latitude = NULL, current_longitude = NULL, location_accuracy_meters = NULL,
            battery_percent = NULL, updated_at = SYSUTCDATETIME()
        WHERE journey_share_id = @journeyId AND owner_user_id = @userId
          AND status IN (N'active', N'overdue')
      `);
    if (!result.rowsAffected[0]) return res.status(404).json({ error: 'Aktif yolculuk bulunamadı.' });
    await pool.request()
      .input('userId', sql.Int, req.userId)
      .query(`DELETE FROM dbo.user_statuses WHERE user_id = @userId AND status = N'on_route'`);
    return res.json({ ok: true });
  } catch (error) {
    console.error('Yolculuk paylaşımı durdurulamadı:', error.message);
    return res.status(500).json({ error: 'Yolculuk paylaşımı durdurulamadı.' });
  }
});

app.get('/api/journeys/share/:token', sharedTripRateLimiter, async (req, res) => {
  res.setHeader('Cache-Control', 'no-store, private');
  const token = typeof req.params.token === 'string' ? req.params.token : '';
  if (!/^[A-Za-z0-9_-]{40,50}$/.test(token)) return res.status(404).json({ error: 'Paylaşılan yolculuk bulunamadı.' });
  const tokenHash = crypto.createHash('sha256').update(token).digest('hex');
  try {
    const pool = await getPool();
    const result = await pool.request()
      .input('tokenHash', sql.Char(64), tokenHash)
      .query(`
        UPDATE dbo.journey_shares
        SET status = CASE WHEN expires_at <= SYSUTCDATETIME() THEN N'expired'
                          WHEN estimated_arrival_at <= SYSUTCDATETIME() AND status = N'active' THEN N'overdue'
                          ELSE status END,
            current_latitude = CASE WHEN expires_at <= SYSUTCDATETIME() OR status IN (N'completed', N'cancelled', N'expired') THEN NULL ELSE current_latitude END,
            current_longitude = CASE WHEN expires_at <= SYSUTCDATETIME() OR status IN (N'completed', N'cancelled', N'expired') THEN NULL ELSE current_longitude END,
            location_accuracy_meters = CASE WHEN expires_at <= SYSUTCDATETIME() OR status IN (N'completed', N'cancelled', N'expired') THEN NULL ELSE location_accuracy_meters END,
            battery_percent = CASE WHEN expires_at <= SYSUTCDATETIME() OR status IN (N'completed', N'cancelled', N'expired') THEN NULL ELSE battery_percent END
        WHERE share_token_hash = @tokenHash;

        SELECT destination, status, current_latitude AS latitude, current_longitude AS longitude,
               location_accuracy_meters AS accuracyMeters,
               battery_percent AS batteryPercent,
               updated_at AS updatedAt, estimated_arrival_at AS estimatedArrivalAt, expires_at AS expiresAt
        FROM dbo.journey_shares
        WHERE share_token_hash = @tokenHash AND expires_at > SYSUTCDATETIME()
      `);
    const trip = result.recordset[0];
    if (!trip) return res.status(404).json({ error: 'Paylaşılan yolculuk sona ermiş veya bulunamadı.' });
    return res.json({ journey: trip });
  } catch (error) {
    console.error('Paylaşılan yolculuk yüklenemedi:', error.message);
    return res.status(500).json({ error: 'Yolculuk bilgisi şu anda alınamıyor.' });
  }
});

app.get('/api/users/search', requireAuth, async (req, res) => {
  const rawUsername = typeof req.query.username === 'string' ? req.query.username.trim() : '';
  const username = rawUsername.replace(/^@/, '').toLowerCase();
  if (!/^[a-z0-9_]{3,30}$/.test(username)) {
    return res.status(400).json({ error: '3–30 karakterlik bir kullanıcı adı girin.' });
  }

  try {
    const pool = await getPool();
    const result = await pool.request()
      .input('username', sql.NVarChar(30), username)
      .input('currentUserId', sql.Int, req.userId)
      .query(`
        SELECT TOP (1) u.user_id AS userId, u.username, p.full_name AS fullName
        FROM dbo.users AS u
        LEFT JOIN dbo.profiles AS p ON p.user_id = u.user_id
        WHERE u.username = @username AND u.user_id <> @currentUserId
          AND u.account_status = N'active'
      `);
    return res.json({ users: result.recordset });
  } catch (error) {
    console.error('Kullanıcı araması başarısız:', error.message);
    return res.status(500).json({ error: 'Kullanıcı araması yapılamadı.' });
  }
});

app.post('/api/friendships', requireAuth, async (req, res) => {
  const rawUsername = typeof req.body?.username === 'string' ? req.body.username.trim() : '';
  const username = rawUsername.replace(/^@/, '').toLowerCase();
  if (!/^[a-z0-9_]{3,30}$/.test(username)) {
    return res.status(400).json({ error: 'Geçerli bir kullanıcı adı girin.' });
  }

  try {
    const pool = await getPool();
    const targetResult = await pool.request()
      .input('username', sql.NVarChar(30), username)
      .query("SELECT user_id AS userId FROM dbo.users WHERE username = @username AND account_status = N'active'");
    const target = targetResult.recordset[0];
    if (!target) return res.status(404).json({ error: 'Bu kullanıcı bulunamadı.' });
    if (target.userId === req.userId) return res.status(400).json({ error: 'Kendinize istek gönderemezsiniz.' });

    const existingResult = await pool.request()
      .input('currentUserId', sql.Int, req.userId)
      .input('targetUserId', sql.Int, target.userId)
      .query(`
        SELECT TOP (1) friendship_id AS friendshipId, requester_id AS requesterId,
               addressee_id AS addresseeId, status
        FROM dbo.friendships
        WHERE (requester_id = @currentUserId AND addressee_id = @targetUserId)
           OR (requester_id = @targetUserId AND addressee_id = @currentUserId)
        ORDER BY CASE status WHEN N'accepted' THEN 0 WHEN N'pending' THEN 1 ELSE 2 END
      `);
    const existing = existingResult.recordset[0];
    if (existing?.status === 'accepted') {
      return res.status(409).json({ error: 'Bu kullanıcı zaten arkadaşınız.' });
    }
    if (existing?.status === 'pending') {
      return res.status(409).json({ error: existing.addresseeId === req.userId
        ? 'Bu kullanıcıdan bekleyen bir isteğiniz var; gelen isteklerden yanıtlayın.'
        : 'Bu kullanıcıya zaten istek gönderdiniz.' });
    }
    if (existing?.status === 'blocked') {
      return res.status(403).json({ error: 'Bu arkadaşlık isteği gönderilemiyor.' });
    }

    if (existing?.status === 'rejected') {
      await pool.request()
        .input('friendshipId', sql.Int, existing.friendshipId)
        .input('requesterId', sql.Int, req.userId)
        .input('addresseeId', sql.Int, target.userId)
        .query(`
          UPDATE dbo.friendships
          SET requester_id = @requesterId, addressee_id = @addresseeId,
              status = N'pending', created_at = SYSUTCDATETIME(), updated_at = NULL
          WHERE friendship_id = @friendshipId
        `);
        return res.status(201).json({ ok: true, status: 'pending' });
    }

    await pool.request()
      .input('requesterId', sql.Int, req.userId)
      .input('addresseeId', sql.Int, target.userId)
      .query('INSERT INTO dbo.friendships (requester_id, addressee_id) VALUES (@requesterId, @addresseeId)');
    emitFriendshipsChanged([req.userId, target.userId]);
    return res.status(201).json({ ok: true, status: 'pending' });
  } catch (error) {
    if (error.number === 2601 || error.number === 2627) {
      return res.status(409).json({ error: 'Arkadaşlık isteği zaten mevcut.' });
    }
    console.error('Arkadaşlık isteği gönderilemedi:', error.message);
    return res.status(500).json({ error: 'Arkadaşlık isteği gönderilemedi.' });
  }
});

app.get('/api/friendships', requireAuth, async (req, res) => {
  try {
    const pool = await getPool();
    const result = await pool.request()
      .input('userId', sql.Int, req.userId)
      .query(`
        SELECT f.friendship_id AS friendshipId, f.requester_id AS requesterId,
               f.addressee_id AS addresseeId, f.status, f.created_at AS createdAt,
               requester.username AS requesterUsername, requesterProfile.full_name AS requesterFullName,
               addressee.username AS addresseeUsername, addresseeProfile.full_name AS addresseeFullName
        FROM dbo.friendships AS f
        JOIN dbo.users AS requester ON requester.user_id = f.requester_id
        LEFT JOIN dbo.profiles AS requesterProfile ON requesterProfile.user_id = requester.user_id
        JOIN dbo.users AS addressee ON addressee.user_id = f.addressee_id
        LEFT JOIN dbo.profiles AS addresseeProfile ON addresseeProfile.user_id = addressee.user_id
        WHERE f.requester_id = @userId OR f.addressee_id = @userId
        ORDER BY f.created_at DESC
      `);
    return res.json({ friendships: result.recordset });
  } catch (error) {
    console.error('Arkadaşlıklar yüklenemedi:', error.message);
    return res.status(500).json({ error: 'Arkadaşlıklar yüklenemedi.' });
  }
});

app.put('/api/friend-status', requireAuth, async (req, res) => {
  const status = req.body?.status;
  const allowed = new Set(['on_route', 'home_safe', 'at_campus', 'busy']);
  if (!allowed.has(status)) return res.status(400).json({ error: 'Geçerli bir durum seç.' });
  const ttlHours = status === 'home_safe' ? 8 : status === 'on_route' ? 12 : status === 'at_campus' ? 12 : 4;
  try {
    const pool = await getPool();
    await pool.request()
      .input('userId', sql.Int, req.userId)
      .input('status', sql.NVarChar(16), status)
      .input('ttlHours', sql.Int, ttlHours)
      .query(`
        MERGE dbo.user_statuses AS target
        USING (SELECT @userId AS user_id) AS source ON target.user_id = source.user_id
        WHEN MATCHED THEN UPDATE SET status = @status, updated_at = SYSUTCDATETIME(), expires_at = DATEADD(HOUR, @ttlHours, SYSUTCDATETIME())
        WHEN NOT MATCHED THEN INSERT (user_id, status, expires_at) VALUES (@userId, @status, DATEADD(HOUR, @ttlHours, SYSUTCDATETIME()));
      `);
    const statusLabel = {
      on_route: 'yoldayım', home_safe: 'güvendeyim', at_campus: 'kampüsteyim', busy: 'meşgulüm'
    }[status];
    const statusNotifications = await pool.request()
      .input('userId', sql.Int, req.userId)
      .input('statusMessage', sql.NVarChar(500), `Bir SheWay arkadaşın “${statusLabel}” durumunu paylaştı.`)
      .query(`
        INSERT INTO dbo.notifications (user_id, notification_type, notification_text)
        OUTPUT INSERTED.user_id AS userId
        SELECT DISTINCT CASE WHEN requester_id = @userId THEN addressee_id ELSE requester_id END,
               N'friend_status', @statusMessage
        FROM dbo.friendships
        WHERE status = N'accepted' AND (requester_id = @userId OR addressee_id = @userId)
      `);
    const statusRecipientIds = statusNotifications.recordset.map((row) => Number(row.userId)).filter(Boolean);
    emitNotificationsChanged(statusRecipientIds);
    emitFriendshipsChanged(statusRecipientIds);
    return res.json({ ok: true, status, expiresInHours: ttlHours });
  } catch (error) {
    console.error('Güven çemberi durumu kaydedilemedi:', error.message);
    return res.status(500).json({ error: 'Durum kaydedilemedi.' });
  }
});

app.put('/api/settings/online-status', requireAuth, (req, res) => {
  if (typeof req.body?.visible !== 'boolean') {
    return res.status(400).json({ error: 'Geçerli bir çevrimiçi durum tercihi gerekli.' });
  }
  setUserOnlineVisibility(req.userId, req.body.visible);
  return res.json({ ok: true, visible: req.body.visible });
});

app.get('/api/friend-statuses', requireAuth, async (req, res) => {
  try {
    const pool = await getPool();
    const result = await pool.request()
      .input('userId', sql.Int, req.userId)
      .query(`
        SELECT u.user_id AS userId, u.username, p.full_name AS fullName, s.status, s.updated_at AS updatedAt
        FROM dbo.friendships AS f
        JOIN dbo.users AS u ON u.user_id = CASE WHEN f.requester_id = @userId THEN f.addressee_id ELSE f.requester_id END
        LEFT JOIN dbo.profiles AS p ON p.user_id = u.user_id
        LEFT JOIN dbo.user_statuses AS s ON s.user_id = u.user_id AND s.expires_at > SYSUTCDATETIME()
        WHERE f.status = N'accepted' AND (f.requester_id = @userId OR f.addressee_id = @userId)
      `);
    const statuses = result.recordset.map(({ userId, ...rest }) => ({
      ...rest,
      isOnline: isUserVisibleOnline(userId)
    }));
    return res.json({ statuses });
  } catch (error) {
    console.error('Arkadaş durumları yüklenemedi:', error.message);
    return res.status(500).json({ error: 'Arkadaş durumları yüklenemedi.' });
  }
});

app.get('/api/notifications', requireAuth, async (req, res) => {
  try {
    const pool = await getPool();
    const result = await pool.request()
      .input('userId', sql.Int, req.userId)
      .query(`
        SELECT TOP (30) notification_id AS notificationId,
               notification_type AS notificationType, notification_text AS notificationText,
               is_read AS isRead, created_at AS createdAt
        FROM dbo.notifications WHERE user_id = @userId
        ORDER BY created_at DESC, notification_id DESC;
        SELECT COUNT_BIG(*) AS unreadCount FROM dbo.notifications WHERE user_id = @userId AND is_read = 0;
      `);
    return res.json({ notifications: result.recordsets[0], unreadCount: Number(result.recordsets[1][0].unreadCount) });
  } catch (error) {
    console.error('Bildirimler yüklenemedi:', error.message);
    return res.status(500).json({ error: 'Bildirimler yüklenemedi.' });
  }
});

app.post('/api/notifications/read', requireAuth, async (req, res) => {
  try {
    const pool = await getPool();
    await pool.request()
      .input('userId', sql.Int, req.userId)
      .query('UPDATE dbo.notifications SET is_read = 1 WHERE user_id = @userId AND is_read = 0');
    return res.json({ ok: true });
  } catch (error) {
    console.error('Bildirimler okundu yapılamadı:', error.message);
    return res.status(500).json({ error: 'Bildirimler güncellenemedi.' });
  }
});

app.patch('/api/friendships/:id', requireAuth, async (req, res) => {
  const friendshipId = Number(req.params.id);
  const nextStatus = req.body?.action === 'accept' ? 'accepted'
    : req.body?.action === 'reject' ? 'rejected' : null;
  if (!Number.isSafeInteger(friendshipId) || friendshipId < 1 || !nextStatus) {
    return res.status(400).json({ error: 'Geçersiz istek.' });
  }

  try {
    const pool = await getPool();
    const result = await pool.request()
      .input('friendshipId', sql.Int, friendshipId)
      .input('userId', sql.Int, req.userId)
      .input('status', sql.NVarChar(10), nextStatus)
      .query(`
        UPDATE dbo.friendships
        SET status = @status, updated_at = SYSUTCDATETIME()
        OUTPUT INSERTED.requester_id AS requesterId, INSERTED.addressee_id AS addresseeId
        WHERE friendship_id = @friendshipId AND addressee_id = @userId AND status = N'pending'
      `);
    if (!result.recordset.length) {
      return res.status(404).json({ error: 'Bekleyen arkadaşlık isteği bulunamadı.' });
    }
    emitFriendshipsChanged([result.recordset[0].requesterId, result.recordset[0].addresseeId]);
    return res.json({ ok: true, status: nextStatus });
  } catch (error) {
    console.error('Arkadaşlık isteği güncellenemedi:', error.message);
    return res.status(500).json({ error: 'Arkadaşlık isteği güncellenemedi.' });
  }
});

app.delete('/api/friendships/:id', requireAuth, async (req, res) => {
  const friendshipId = Number(req.params.id);
  if (!Number.isSafeInteger(friendshipId) || friendshipId < 1) {
    return res.status(400).json({ error: 'Geçersiz arkadaşlık numarası.' });
  }
  let transaction;
  try {
    const pool = await getPool();
    transaction = new sql.Transaction(pool);
    await transaction.begin();
    const deleted = await new sql.Request(transaction)
      .input('friendshipId', sql.Int, friendshipId)
      .input('userId', sql.Int, req.userId)
      .query(`DELETE FROM dbo.friendships
              OUTPUT DELETED.requester_id AS requesterId, DELETED.addressee_id AS addresseeId
              WHERE friendship_id = @friendshipId
                AND (requester_id = @userId OR addressee_id = @userId)`);
    if (!deleted.recordset.length) {
      await transaction.rollback();
      return res.status(404).json({ error: 'Arkadaşlık kaydı bulunamadı.' });
    }
    const otherUserId = deleted.recordset[0].requesterId === req.userId
      ? deleted.recordset[0].addresseeId
      : deleted.recordset[0].requesterId;
    await new sql.Request(transaction)
      .input('userId', sql.Int, req.userId)
      .input('otherUserId', sql.Int, otherUserId)
      .query(`UPDATE dbo.emergency_contacts
              SET linked_user_id = NULL
              WHERE (owner_user_id = @userId AND linked_user_id = @otherUserId)
                 OR (owner_user_id = @otherUserId AND linked_user_id = @userId)`);
    await transaction.commit();
    emitFriendshipsChanged([req.userId, otherUserId]);
    return res.json({ ok: true });
  } catch (error) {
    if (transaction) {
      try { await transaction.rollback(); } catch { /* İşlem kapanmış olabilir. */ }
    }
    console.error('Arkadaşlık kaldırılamadı:', error.message);
    return res.status(500).json({ error: 'Arkadaşlık kaldırılamadı.' });
  }
});

app.get('/api/conversations', requireAuth, async (req, res) => {
  try {
    const pool = await getPool();
    const result = await pool.request()
      .input('userId', sql.Int, req.userId)
      .query(`
        SELECT c.conversation_id AS conversationId,
          CASE WHEN c.user_one_id = @userId THEN c.user_two_id ELSE c.user_one_id END AS otherUserId,
          otherUser.username AS otherUsername, otherProfile.full_name AS otherFullName,
          latest.message_text AS lastMessage, latest.sent_at AS lastMessageAt,
          (SELECT COUNT(1) FROM dbo.messages AS unread
           WHERE unread.conversation_id = c.conversation_id
             AND unread.sender_id <> @userId AND unread.read_at IS NULL) AS unreadCount
        FROM dbo.conversations AS c
        JOIN dbo.users AS otherUser
          ON otherUser.user_id = CASE WHEN c.user_one_id = @userId THEN c.user_two_id ELSE c.user_one_id END
        LEFT JOIN dbo.profiles AS otherProfile ON otherProfile.user_id = otherUser.user_id
        OUTER APPLY (
          SELECT TOP (1) m.message_text, m.sent_at, m.message_id
          FROM dbo.messages AS m
          WHERE m.conversation_id = c.conversation_id
          ORDER BY m.sent_at DESC, m.message_id DESC
        ) AS latest
        WHERE (c.user_one_id = @userId OR c.user_two_id = @userId)
          AND latest.message_id IS NOT NULL
        ORDER BY latest.sent_at DESC, c.conversation_id DESC
      `);
    return res.json({ conversations: result.recordset });
  } catch (error) {
    console.error('Sohbetler yüklenemedi:', error.message);
    return res.status(500).json({ error: 'Sohbetler yüklenemedi.' });
  }
});

app.get('/api/conversations/:id/messages', requireAuth, async (req, res) => {
  const conversationId = Number(req.params.id);
  if (!Number.isSafeInteger(conversationId) || conversationId < 1) {
    return res.status(400).json({ error: 'Geçerli bir sohbet seçin.' });
  }
  try {
    const pool = await getPool();
    const conversation = await pool.request()
      .input('conversationId', sql.Int, conversationId)
      .input('userId', sql.Int, req.userId)
      .query(`SELECT conversation_id AS conversationId FROM dbo.conversations
              WHERE conversation_id = @conversationId
                AND (user_one_id = @userId OR user_two_id = @userId)`);
    if (!conversation.recordset.length) return res.status(404).json({ error: 'Sohbet bulunamadı.' });

    const markRead = req.query.markRead !== '0';
    if (markRead) {
      await pool.request()
        .input('conversationId', sql.Int, conversationId)
        .input('userId', sql.Int, req.userId)
        .query(`UPDATE dbo.messages SET read_at = SYSUTCDATETIME()
                WHERE conversation_id = @conversationId AND sender_id <> @userId AND read_at IS NULL`);
    }

    const result = await pool.request()
      .input('conversationId', sql.Int, conversationId)
      .query(`
        SELECT message_id AS messageId, sender_id AS senderId, message_text AS messageText,
          sent_at AS sentAt, read_at AS readAt
        FROM (
          SELECT TOP (100) message_id, sender_id, message_text, sent_at, read_at
          FROM dbo.messages WHERE conversation_id = @conversationId
          ORDER BY sent_at DESC, message_id DESC
        ) AS recent
        ORDER BY sent_at, message_id
      `);
    return res.json({ messages: result.recordset });
  } catch (error) {
    console.error('Sohbet mesajları yüklenemedi:', error.message);
    return res.status(500).json({ error: 'Sohbet mesajları yüklenemedi.' });
  }
});

app.post('/api/messages', requireAuth, messagesRateLimiter, async (req, res) => {
  const rawUsername = typeof req.body?.recipientUsername === 'string'
    ? req.body.recipientUsername.trim().replace(/^@/, '').toLowerCase()
    : '';
  const messageText = typeof req.body?.messageText === 'string' ? req.body.messageText.trim() : '';
  if (!/^[a-z0-9_]{3,30}$/.test(rawUsername)) {
    return res.status(400).json({ error: 'Geçerli bir arkadaş seçin.' });
  }
  if (!messageText || messageText.length > 2000) {
    return res.status(400).json({ error: 'Mesaj 1–2000 karakter olmalıdır.' });
  }

  let transaction;
  try {
    const pool = await getPool();
    const recipientResult = await pool.request()
      .input('username', sql.NVarChar(30), rawUsername)
      .query(`SELECT u.user_id AS userId, u.username, p.full_name AS fullName
              FROM dbo.users AS u LEFT JOIN dbo.profiles AS p ON p.user_id = u.user_id
              WHERE u.username = @username AND u.account_status = N'active'`);
    const recipient = recipientResult.recordset[0];
    if (!recipient || recipient.userId === req.userId) {
      return res.status(404).json({ error: 'Arkadaş bulunamadı.' });
    }

    const friendship = await pool.request()
      .input('userId', sql.Int, req.userId)
      .input('recipientId', sql.Int, recipient.userId)
      .query(`SELECT TOP (1) friendship_id FROM dbo.friendships
              WHERE status = N'accepted'
                AND ((requester_id = @userId AND addressee_id = @recipientId)
                  OR (requester_id = @recipientId AND addressee_id = @userId))`);
    if (!friendship.recordset.length) {
      return res.status(403).json({ error: 'Mesaj gönderebilmek için önce arkadaş olmalısınız.' });
    }

    const userOneId = Math.min(req.userId, recipient.userId);
    const userTwoId = Math.max(req.userId, recipient.userId);
    transaction = new sql.Transaction(pool);
    await transaction.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);

    let conversation = await new sql.Request(transaction)
      .input('userOneId', sql.Int, userOneId)
      .input('userTwoId', sql.Int, userTwoId)
      .query(`SELECT conversation_id AS conversationId
              FROM dbo.conversations WITH (UPDLOCK, HOLDLOCK)
              WHERE user_one_id = @userOneId AND user_two_id = @userTwoId`);
    if (!conversation.recordset.length) {
      conversation = await new sql.Request(transaction)
        .input('userOneId', sql.Int, userOneId)
        .input('userTwoId', sql.Int, userTwoId)
        .query(`INSERT INTO dbo.conversations (user_one_id, user_two_id)
                OUTPUT INSERTED.conversation_id AS conversationId
                VALUES (@userOneId, @userTwoId)`);
    }
    const conversationId = conversation.recordset[0].conversationId;
    const message = await new sql.Request(transaction)
      .input('conversationId', sql.Int, conversationId)
      .input('senderId', sql.Int, req.userId)
      .input('messageText', sql.NVarChar(sql.MAX), messageText)
      .query(`INSERT INTO dbo.messages (conversation_id, sender_id, message_text)
              OUTPUT INSERTED.message_id AS messageId, INSERTED.sent_at AS sentAt
              VALUES (@conversationId, @senderId, @messageText)`);
    await transaction.commit();
    io.to(userRoom(req.userId)).to(userRoom(recipient.userId)).emit('conversations:changed');
    return res.status(201).json({
      conversationId,
      otherUser: { username: recipient.username, fullName: recipient.fullName },
      message: {
        messageId: message.recordset[0].messageId,
        senderId: req.userId,
        messageText,
        sentAt: message.recordset[0].sentAt
      }
    });
  } catch (error) {
    if (transaction) {
      try { await transaction.rollback(); } catch { /* İşlem kapanmış olabilir. */ }
    }
    console.error('Mesaj gönderilemedi:', error.message);
    return res.status(500).json({ error: 'Mesaj gönderilemedi.' });
  }
});

app.get('/api/emergency-contacts', requireAuth, async (req, res) => {
  try {
    const pool = await getPool();
    const result = await pool.request()
      .input('userId', sql.Int, req.userId)
      .query(`
        SELECT emergency_contact_id AS contactId, contact_name AS contactName,
               contact_phone AS phone, relationship, priority_order AS priorityOrder,
               linked_user_id AS linkedUserId
        FROM dbo.emergency_contacts
        WHERE owner_user_id = @userId
        ORDER BY priority_order, emergency_contact_id
      `);
    return res.json({ contacts: result.recordset });
  } catch (error) {
    console.error('Acil durum kişileri yüklenemedi:', error.message);
    return res.status(500).json({ error: 'Acil durum kişileri yüklenemedi.' });
  }
});

app.post('/api/emergency-contacts', requireAuth, async (req, res) => {
  const body = req.body || {};
  const contactName = typeof body.contactName === 'string' ? body.contactName.trim() : '';
  const phone = typeof body.phone === 'string' ? body.phone.trim() : '';
  const relationship = typeof body.relationship === 'string' ? body.relationship.trim() : '';
  const priorityOrder = Number(body.priorityOrder);
  if (contactName.length < 2 || contactName.length > 120 || phone.length < 7 || phone.length > 30
      || relationship.length > 60 || !Number.isInteger(priorityOrder) || priorityOrder < 1 || priorityOrder > 3) {
    return res.status(400).json({ error: 'İsim, telefon, yakınlık veya öncelik bilgilerini kontrol edin.' });
  }

  try {
    const pool = await getPool();
    const existing = await pool.request()
      .input('userId', sql.Int, req.userId)
      .input('priorityOrder', sql.TinyInt, priorityOrder)
      .query(`
        SELECT COUNT(*) AS contactCount,
               SUM(CASE WHEN priority_order = @priorityOrder THEN 1 ELSE 0 END) AS priorityTaken
        FROM dbo.emergency_contacts WHERE owner_user_id = @userId
      `);
    if (Number(existing.recordset[0].contactCount) >= 3) {
      return res.status(409).json({ error: 'En fazla üç acil durum kişisi kaydedebilirsin.' });
    }
    if (Number(existing.recordset[0].priorityTaken) > 0) {
      return res.status(409).json({ error: 'Bu arama sırası dolu. Listeden farklı bir öncelik seç.' });
    }
    const result = await pool.request()
      .input('userId', sql.Int, req.userId)
      .input('contactName', sql.NVarChar(120), contactName)
      .input('phone', sql.NVarChar(30), phone)
      .input('relationship', sql.NVarChar(60), relationship || null)
      .input('priorityOrder', sql.TinyInt, priorityOrder)
      .query(`
        INSERT INTO dbo.emergency_contacts (owner_user_id, contact_name, contact_phone, relationship, priority_order)
        OUTPUT INSERTED.emergency_contact_id AS contactId
        VALUES (@userId, @contactName, @phone, @relationship, @priorityOrder)
      `);
    return res.status(201).json({
      ok: true,
      contact: { contactId: result.recordset[0].contactId, contactName, phone, relationship, priorityOrder }
    });
  } catch (error) {
    console.error('Acil durum kişisi eklenemedi:', error.message);
    return res.status(500).json({ error: 'Acil durum kişisi eklenemedi.' });
  }
});

app.put('/api/emergency-contacts/:id/linked-account', requireAuth, async (req, res) => {
  const contactId = Number(req.params.id);
  const linkedUserId = req.body?.linkedUserId == null ? null : Number(req.body.linkedUserId);
  if (!Number.isSafeInteger(contactId) || contactId < 1 ||
      (linkedUserId !== null && (!Number.isSafeInteger(linkedUserId) || linkedUserId < 1))) {
    return res.status(400).json({ error: 'Kişi bilgisi geçersiz.' });
  }
  try {
    const pool = await getPool();
    if (linkedUserId !== null) {
      const friendship = await pool.request()
        .input('userId', sql.Int, req.userId)
        .input('linkedUserId', sql.Int, linkedUserId)
        .query(`SELECT friendship_id FROM dbo.friendships
                WHERE status = N'accepted' AND
                ((requester_id = @userId AND addressee_id = @linkedUserId) OR
                 (addressee_id = @userId AND requester_id = @linkedUserId))`);
      if (!friendship.recordset.length) return res.status(400).json({ error: 'Yalnızca kabul edilmiş bir arkadaş bağlanabilir.' });
    }
    const result = await pool.request()
      .input('contactId', sql.Int, contactId)
      .input('userId', sql.Int, req.userId)
      .input('linkedUserId', sql.Int, linkedUserId)
      .query(`UPDATE dbo.emergency_contacts SET linked_user_id = @linkedUserId
              WHERE emergency_contact_id = @contactId AND owner_user_id = @userId`);
    if (!result.rowsAffected[0]) return res.status(404).json({ error: 'Acil durum kişisi bulunamadı.' });
    return res.json({ ok: true });
  } catch (error) {
    console.error('Acil kişi hesabı bağlanamadı:', error.message);
    return res.status(500).json({ error: 'Acil kişi hesabı güncellenemedi.' });
  }
});

app.delete('/api/emergency-contacts/:id', requireAuth, async (req, res) => {
  const contactId = Number(req.params.id);
  if (!Number.isSafeInteger(contactId) || contactId < 1) {
    return res.status(400).json({ error: 'Geçersiz kişi numarası.' });
  }
  try {
    const pool = await getPool();
    const result = await pool.request()
      .input('contactId', sql.Int, contactId)
      .input('userId', sql.Int, req.userId)
      .query('DELETE FROM dbo.emergency_contacts WHERE emergency_contact_id = @contactId AND owner_user_id = @userId');
    if (result.rowsAffected[0] !== 1) return res.status(404).json({ error: 'Acil durum kişisi bulunamadı.' });
    return res.json({ ok: true });
  } catch (error) {
    console.error('Acil durum kişisi silinemedi:', error.message);
    return res.status(500).json({ error: 'Acil durum kişisi silinemedi.' });
  }
});

app.get('/api/sos/history', requireAuth, async (req, res) => {
  try {
    const pool = await getPool();
    const result = await pool.request()
      .input('userId', sql.Int, req.userId)
      .query(`SELECT TOP (30) sos_log_id AS sosId, trigger_type AS triggerType,
                     status, triggered_at AS triggeredAt, resolved_at AS resolvedAt,
                     latitude, longitude
              FROM dbo.sos_logs WHERE user_id = @userId
              ORDER BY triggered_at DESC, sos_log_id DESC`);
    return res.json({ history: result.recordset });
  } catch (error) {
    console.error('SOS geçmişi yüklenemedi:', error.message);
    return res.status(500).json({ error: 'Acil durum geçmişi yüklenemedi.' });
  }
});

async function notifySosCircle(pool, userId, latitude = null, longitude = null) {
  const location = latitude !== null && longitude !== null
    ? ' Konum https://maps.google.com/?q=' + latitude + ',' + longitude
    : '';
  const result = await pool.request()
    .input('userId', sql.Int, userId)
    .input('message', sql.NVarChar(500), ' SheWay üzerinden SOS uyarısı verdi.' + location)
    .query(`
      INSERT INTO dbo.notifications (user_id, notification_type, notification_text)
      OUTPUT INSERTED.user_id AS userId
      SELECT DISTINCT recipients.user_id, N'sos_alert', CONCAT(N'@', sender.username, @message)
      FROM (
        SELECT ec.linked_user_id AS user_id
        FROM dbo.emergency_contacts AS ec
        WHERE ec.owner_user_id = @userId AND ec.linked_user_id IS NOT NULL
          AND EXISTS (
            SELECT 1 FROM dbo.friendships AS f
            WHERE f.status = N'accepted'
              AND ((f.requester_id = @userId AND f.addressee_id = ec.linked_user_id)
                OR (f.addressee_id = @userId AND f.requester_id = ec.linked_user_id))
          )
      ) AS recipients
      CROSS JOIN dbo.users AS sender
      WHERE sender.user_id = @userId
    `);
  return result.recordset.map((row) => Number(row.userId)).filter(Boolean);
}

async function deliverSosNotification(pool, userId, latitude = null, longitude = null) {
  try {
    const recipientUserIds = await notifySosCircle(pool, userId, latitude, longitude);
    emitNotificationsChanged(recipientUserIds);
    return { notifiedCount: recipientUserIds.length, notificationFailed: false };
  } catch (error) {
    console.error('SOS bildirimi gönderilemedi:', error.message);
    return { notifiedCount: 0, notificationFailed: true };
  }
}

app.post('/api/sos/trigger', requireAuth, sosRateLimiter, async (req, res) => {
  const triggerType = req.body?.triggerType;
  const latitude = req.body?.latitude === null || req.body?.latitude === undefined ? null : Number(req.body.latitude);
  const longitude = req.body?.longitude === null || req.body?.longitude === undefined ? null : Number(req.body.longitude);
  if (!['button', 'shake', 'voice'].includes(triggerType)
      || (latitude !== null && (!Number.isFinite(latitude) || latitude < -90 || latitude > 90))
      || (longitude !== null && (!Number.isFinite(longitude) || longitude < -180 || longitude > 180))
      || ((latitude === null) !== (longitude === null))) {
    return res.status(400).json({ error: 'SOS tetikleme bilgisi geçersiz.' });
  }
  try {
    const pool = await getPool();
    const result = await pool.request()
      .input('userId', sql.Int, req.userId)
      .input('triggerType', sql.NVarChar(12), triggerType)
      .input('latitude', sql.Decimal(9, 6), latitude)
      .input('longitude', sql.Decimal(9, 6), longitude)
      .query(`
        INSERT INTO dbo.sos_logs (user_id, trigger_type, latitude, longitude)
        OUTPUT INSERTED.sos_log_id AS sosId
        VALUES (@userId, @triggerType, @latitude, @longitude)
      `);
    const notification = await deliverSosNotification(pool, req.userId, latitude, longitude);
    return res.status(201).json({ ok: true, sosId: result.recordset[0].sosId, ...notification });
  } catch (error) {
    console.error('SOS kaydı oluşturulamadı:', error.message);
    return res.status(500).json({ error: 'SOS kaydedilemedi. Acil servis otomatik aranmadı.' });
  }
});

app.patch('/api/sos/:id/location', requireAuth, async (req, res) => {
  const sosId = Number(req.params.id);
  const latitude = Number(req.body?.latitude);
  const longitude = Number(req.body?.longitude);
  if (!Number.isSafeInteger(sosId) || sosId < 1
      || !Number.isFinite(latitude) || latitude < -90 || latitude > 90
      || !Number.isFinite(longitude) || longitude < -180 || longitude > 180) {
    return res.status(400).json({ error: 'SOS konumu geçersiz.' });
  }
  try {
    const pool = await getPool();
    const result = await pool.request()
      .input('sosId', sql.BigInt, sosId)
      .input('userId', sql.Int, req.userId)
      .input('latitude', sql.Decimal(9, 6), latitude)
      .input('longitude', sql.Decimal(9, 6), longitude)
      .query(`UPDATE dbo.sos_logs SET latitude = @latitude, longitude = @longitude
              WHERE sos_log_id = @sosId AND user_id = @userId AND status = N'active' AND latitude IS NULL`);
    if (!result.rowsAffected[0]) return res.status(404).json({ error: 'Etkin SOS kaydı bulunamadı.' });
    const notification = await deliverSosNotification(pool, req.userId, latitude, longitude);
    return res.json({ ok: true, ...notification });
  } catch (error) {
    console.error('SOS konumu kaydedilemedi:', error.message);
    return res.status(500).json({ error: 'SOS konumu güncellenemedi.' });
  }
});

app.patch('/api/sos/:id/cancel', requireAuth, async (req, res) => {
  const sosId = Number(req.params.id);
  if (!Number.isSafeInteger(sosId) || sosId < 1) return res.status(400).json({ error: 'Geçersiz SOS kaydı.' });
  try {
    const pool = await getPool();
    const result = await pool.request()
      .input('sosId', sql.BigInt, sosId)
      .input('userId', sql.Int, req.userId)
      .query(`UPDATE dbo.sos_logs SET status = N'cancelled', resolved_at = SYSUTCDATETIME()
              WHERE sos_log_id = @sosId AND user_id = @userId AND status = N'active'`);
    if (!result.rowsAffected[0]) return res.status(404).json({ error: 'Etkin SOS kaydı bulunamadı.' });
    return res.json({ ok: true });
  } catch (error) {
    console.error('SOS kaydı kapatılamadı:', error.message);
    return res.status(500).json({ error: 'SOS kaydı kapatılamadı.' });
  }
});

app.post('/api/auth/password/change', requireAuth, accountSensitiveRateLimiter, async (req, res) => {
  const currentPassword = typeof req.body?.currentPassword === 'string' ? req.body.currentPassword : '';
  const newPassword = typeof req.body?.newPassword === 'string' ? req.body.newPassword : '';
  const newPasswordConfirm = typeof req.body?.newPasswordConfirm === 'string' ? req.body.newPasswordConfirm : '';
  if (!currentPassword) {
    return res.status(400).json({ error: 'Mevcut şifreni gir.' });
  }
  if (newPassword.length < 8 || Buffer.byteLength(newPassword, 'utf8') > 72) {
    return res.status(400).json({ error: 'Yeni şifre en az 8 karakter olmalı ve 72 baytı aşmamalıdır.' });
  }
  if (newPassword !== newPasswordConfirm) {
    return res.status(400).json({ error: 'Yeni şifre tekrarı eşleşmiyor.' });
  }
  if (currentPassword === newPassword) {
    return res.status(400).json({ error: 'Yeni şifre mevcut şifreden farklı olmalıdır.' });
  }

  try {
    const pool = await getPool();
    const userResult = await pool.request()
      .input('userId', sql.Int, req.userId)
      .query(`SELECT user_id AS userId, username, password_hash AS passwordHash, token_version AS tokenVersion
              FROM dbo.users WHERE user_id = @userId AND account_status = N'active'`);
    const user = userResult.recordset[0];
    if (!user) return res.status(404).json({ error: 'Kullanıcı bulunamadı.' });
    if (!user.passwordHash) {
      return res.status(400).json({ error: 'Bu hesap Google ile oluşturulmuş. Şifre belirlemek için şifre yenileme bağlantısını kullan.' });
    }
    const matches = await bcrypt.compare(currentPassword, user.passwordHash);
    if (!matches) {
      return res.status(401).json({ error: 'Mevcut şifre hatalı.' });
    }
    const passwordHash = await bcrypt.hash(newPassword, 12);
    const updated = await pool.request()
      .input('userId', sql.Int, req.userId)
      .input('passwordHash', sql.NVarChar(255), passwordHash)
      .query(`UPDATE dbo.users SET password_hash = @passwordHash, token_version = token_version + 1
              OUTPUT INSERTED.token_version AS tokenVersion
              WHERE user_id = @userId`);
    disconnectUserSockets(req.userId);
    issueAuthCookie(res, { userId: user.userId, username: user.username, tokenVersion: updated.recordset[0].tokenVersion }, true);
    return res.json({ ok: true, message: 'Şifren güncellendi. Diğer açık oturumlar kapatıldı.' });
  } catch (error) {
    console.error('Şifre değiştirilemedi:', error.message);
    return res.status(500).json({ error: 'Şifre değiştirilemedi.' });
  }
});

app.get('/api/account/export', requireAuth, accountSensitiveRateLimiter, async (req, res) => {
  res.setHeader('Cache-Control', 'no-store, private');
  try {
    const pool = await getPool();
    const request = () => pool.request().input('userId', sql.Int, req.userId);
    const [account, profile, contacts, friendships, messages, sosLogs, reports, journeys, notifications, status] = await Promise.all([
      request().query(`SELECT user_id AS userId, username, email, email_verified AS emailVerified,
                              terms_accepted_at AS termsAcceptedAt, account_status AS accountStatus, created_at AS createdAt
                       FROM dbo.users WHERE user_id = @userId`),
      request().query(`SELECT full_name AS fullName, phone, blood_group AS bloodGroup,
                              share_blood_group AS shareBloodGroup, updated_at AS updatedAt
                       FROM dbo.profiles WHERE user_id = @userId`),
      request().query(`SELECT emergency_contact_id AS contactId, contact_name AS contactName, contact_phone AS phone,
                              relationship, priority_order AS priorityOrder, linked_user_id AS linkedUserId, created_at AS createdAt
                       FROM dbo.emergency_contacts WHERE owner_user_id = @userId ORDER BY priority_order`),
      request().query(`SELECT f.friendship_id AS friendshipId, f.status, f.created_at AS createdAt, f.updated_at AS updatedAt,
                              CASE WHEN f.requester_id = @userId THEN addressee.username ELSE requester.username END AS friendUsername,
                              CASE WHEN f.requester_id = @userId THEN N'outgoing' ELSE N'incoming' END AS direction
                       FROM dbo.friendships AS f
                       JOIN dbo.users AS requester ON requester.user_id = f.requester_id
                       JOIN dbo.users AS addressee ON addressee.user_id = f.addressee_id
                       WHERE f.requester_id = @userId OR f.addressee_id = @userId`),
      request().query(`SELECT m.message_id AS messageId, m.conversation_id AS conversationId,
                              m.sender_id AS senderId, m.message_text AS messageText, m.sent_at AS sentAt, m.read_at AS readAt
                       FROM dbo.messages AS m
                       JOIN dbo.conversations AS c ON c.conversation_id = m.conversation_id
                       WHERE c.user_one_id = @userId OR c.user_two_id = @userId
                       ORDER BY m.sent_at ASC`),
      request().query(`SELECT sos_log_id AS sosId, trigger_type AS triggerType, latitude, longitude,
                              status, triggered_at AS triggeredAt, resolved_at AS resolvedAt
                       FROM dbo.sos_logs WHERE user_id = @userId ORDER BY triggered_at DESC`),
      request().query(`SELECT user_report_id AS reportId, latitude, longitude, report_type AS reportType,
                              note, status, reported_at AS reportedAt
                       FROM dbo.user_reports WHERE user_id = @userId ORDER BY reported_at DESC`),
      request().query(`SELECT journey_share_id AS journeyId, destination, status, current_latitude AS latitude,
                              current_longitude AS longitude, location_accuracy_meters AS accuracyMeters,
                              battery_percent AS batteryPercent, estimated_arrival_at AS estimatedArrivalAt,
                              expires_at AS expiresAt, checked_in_at AS checkedInAt, created_at AS createdAt
                       FROM dbo.journey_shares WHERE owner_user_id = @userId ORDER BY created_at DESC`),
      request().query(`SELECT notification_id AS notificationId, notification_type AS notificationType,
                              notification_text AS notificationText, is_read AS isRead, created_at AS createdAt
                       FROM dbo.notifications WHERE user_id = @userId ORDER BY created_at DESC`),
      request().query(`SELECT status, updated_at AS updatedAt, expires_at AS expiresAt
                       FROM dbo.user_statuses WHERE user_id = @userId`)
    ]);
    res.setHeader('Content-Disposition', 'attachment; filename="sheway-verilerim.json"');
    return res.json({
      exportedAt: new Date().toISOString(),
      account: account.recordset[0] || null,
      profile: profile.recordset[0] || null,
      emergencyContacts: contacts.recordset,
      friendships: friendships.recordset,
      messages: messages.recordset,
      sosLogs: sosLogs.recordset,
      userReports: reports.recordset,
      journeys: journeys.recordset,
      notifications: notifications.recordset,
      status: status.recordset[0] || null
    });
  } catch (error) {
    console.error('Kullanıcı verileri dışa aktarılamadı:', error.message);
    return res.status(500).json({ error: 'Veriler dışa aktarılamadı.' });
  }
});

app.delete('/api/account', requireAuth, accountSensitiveRateLimiter, async (req, res) => {
  const confirmation = typeof req.body?.confirmation === 'string' ? req.body.confirmation.trim() : '';
  const password = typeof req.body?.password === 'string' ? req.body.password : '';
  const emailInput = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
  if (confirmation !== 'SIL') {
    return res.status(400).json({ error: 'Hesabını silmek için onay alanına büyük harflerle SIL yaz.' });
  }

  let transaction;
  try {
    const pool = await getPool();
    const userResult = await pool.request()
      .input('userId', sql.Int, req.userId)
      .query(`SELECT email, password_hash AS passwordHash FROM dbo.users
              WHERE user_id = @userId AND account_status = N'active'`);
    const user = userResult.recordset[0];
    if (!user) return res.status(404).json({ error: 'Hesap bulunamadı.' });
    if (user.passwordHash) {
      if (!password || !(await bcrypt.compare(password, user.passwordHash))) {
        return res.status(401).json({ error: 'Şifre doğrulaması başarısız.' });
      }
    } else if (emailInput !== user.email.toLowerCase()) {
      return res.status(401).json({ error: 'Google hesabını silmek için kayıtlı e-posta adresini gir.' });
    }

    transaction = new sql.Transaction(pool);
    await transaction.begin();
    const tx = () => new sql.Request(transaction).input('userId', sql.Int, req.userId);
    await tx().query('UPDATE dbo.emergency_contacts SET linked_user_id = NULL WHERE linked_user_id = @userId');
    await tx().query('DELETE FROM dbo.messages WHERE sender_id = @userId');
    await tx().query('DELETE FROM dbo.conversations WHERE user_one_id = @userId OR user_two_id = @userId');
    await tx().query('DELETE FROM dbo.friendships WHERE requester_id = @userId OR addressee_id = @userId');
    await tx().query('DELETE FROM dbo.users WHERE user_id = @userId');
    await transaction.commit();

    disconnectUserSockets(req.userId);
    onlineUsers.delete(req.userId);
    res.clearCookie(tokenCookieName, { ...cookieOptions, maxAge: undefined });
    res.clearCookie(csrfCookieName, csrfCookieOptions);
    return res.json({ ok: true, message: 'Hesabın ve ilişkili verilerin kalıcı olarak silindi.' });
  } catch (error) {
    if (transaction) {
      try { await transaction.rollback(); } catch { /* İşlem kapanmış olabilir. */ }
    }
    console.error('Hesap silinemedi:', error.message);
    return res.status(500).json({ error: 'Hesap silinemedi.' });
  }
});

app.post('/api/auth/logout', requireAuth, async (req, res) => {
  try {
    const pool = await getPool();
    await pool.request()
      .input('userId', sql.Int, req.userId)
      .query('UPDATE dbo.users SET token_version = token_version + 1 WHERE user_id = @userId');
  } catch (error) {
    console.error('Oturum kapatılamadı:', error.message);
    return res.status(503).json({ error: 'Oturum kapatılamadı.' });
  }
  disconnectUserSockets(req.userId);
  onlineUsers.delete(req.userId);
  res.clearCookie(tokenCookieName, { ...cookieOptions, maxAge: undefined });
  res.clearCookie(csrfCookieName, csrfCookieOptions);
  return res.json({ ok: true });
});

app.get('/dashboard.html', async (req, res) => {
  let payload;
  try {
    const token = readAuthToken(req);
    if (!token) throw new Error('No session');
    payload = jwt.verify(token, jwtSecret);
  } catch {
    return res.redirect('/auth.html?mode=login');
  }

  try {
    const pool = await getPool();
    const result = await pool.request()
      .input('userId', sql.Int, Number(payload.sub))
      .query("SELECT token_version AS tokenVersion FROM dbo.users WHERE user_id = @userId AND account_status = N'active'");
    if (!result.recordset[0] || result.recordset[0].tokenVersion !== payload.tokenVersion) {
      return res.redirect('/auth.html?mode=login');
    }
    return res.sendFile(path.join(__dirname, 'dashboard.html'));
  } catch (error) {
    console.error('Pano oturumu doğrulanamadı:', error.message);
    return res.status(503).send('Pano için oturum doğrulanamadı. Sunucu ve veritabanı bağlantısını kontrol edin.');
  }
});

// Yalnızca gerekli ön yüz dosyalarını ve klasörlerini açık izin listesiyle sun.
const staticOptions = { dotfiles: 'ignore', index: false };
const publicRootFiles = new Map([
  ['/', { file: 'index.html' }],
  ['/index.html', { file: 'index.html' }],
  ['/auth.html', { file: 'auth.html' }],
  ['/shared-trip.html', { file: 'shared-trip.html' }],
  ['/service-worker.js', { file: 'service-worker.js' }],
  ['/sheway-icon.svg', { file: 'sheway-icon.svg', contentType: 'image/svg+xml' }],
  ['/manifest.webmanifest', { file: 'manifest.webmanifest', contentType: 'application/manifest+json' }]
]);
for (const [routePath, { file, contentType }] of publicRootFiles) {
  app.get(routePath, (req, res) => {
    if (contentType) res.type(contentType);
    return res.sendFile(path.join(__dirname, file));
  });
}
app.use('/css', express.static(path.join(__dirname, 'css'), staticOptions));
app.use('/js', express.static(path.join(__dirname, 'js'), staticOptions));

async function cleanTemporaryLocationData() {
  try {
    const pool = await getPool();
    await pool.request().query(`
      UPDATE dbo.journey_shares
      SET status = N'expired', current_latitude = NULL, current_longitude = NULL,
          location_accuracy_meters = NULL, battery_percent = NULL, updated_at = SYSUTCDATETIME()
      WHERE expires_at <= SYSUTCDATETIME() AND status IN (N'active', N'overdue');
      DELETE FROM dbo.journey_shares WHERE expires_at < DATEADD(DAY, -30, SYSUTCDATETIME());
      DELETE FROM dbo.user_reports WHERE reported_at < DATEADD(DAY, -90, SYSUTCDATETIME());
      DELETE FROM dbo.sos_logs WHERE triggered_at < DATEADD(DAY, -90, SYSUTCDATETIME());
      DELETE FROM dbo.user_statuses WHERE expires_at <= SYSUTCDATETIME();
      DELETE FROM dbo.auth_tokens
      WHERE (used_at IS NOT NULL AND used_at < DATEADD(DAY, -7, SYSUTCDATETIME()))
         OR expires_at < DATEADD(DAY, -7, SYSUTCDATETIME());
    `);
  } catch (error) {
    console.error('Geçici konum verileri temizlenemedi:', error.message);
  }
}

httpServer.listen(PORT, () => {
  console.log(`SheWay çalışıyor: http://localhost:${PORT}`);
  cleanTemporaryLocationData();
  const cleanupTimer = setInterval(cleanTemporaryLocationData, 15 * 60 * 1000);
  cleanupTimer.unref();
});
