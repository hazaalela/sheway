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
app.use((req, res, next) => {
  const origin = req.get('Origin');
  if (origin && allowedFrontendOrigins.has(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Access-Control-Allow-Credentials', 'true');
    res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PUT,PATCH,DELETE,OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
    res.vary('Origin');
    if (req.method === 'OPTIONS') return res.sendStatus(204);
  }
  next();
});

app.use(express.json());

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

async function geocodeDestination(destination) {
  const cacheKey = destination.normalize('NFC').toLocaleLowerCase('tr-TR');
  if (geocodeCache.has(cacheKey)) return geocodeCache.get(cacheKey);

  return geocodeQueue(async () => {
    if (geocodeCache.has(cacheKey)) return geocodeCache.get(cacheKey);
    const url = new URL('/search', geocoderBaseUrl);
    url.search = new URLSearchParams({
      q: destination,
      format: 'jsonv2',
      limit: '1',
      countrycodes: 'tr',
      'accept-language': 'tr'
    });
    const response = await fetch(url, {
      headers: {
        Accept: 'application/json',
        'User-Agent': 'SheWay/1.0 (+https://github.com/hazaalela/sheway)'
      },
      signal: AbortSignal.timeout(10000)
    });
    if (!response.ok) throw new Error('Varış yeri arama servisi yanıt vermedi.');
    const results = await response.json();
    if (!Array.isArray(results) || !results.length) return null;
    const first = results[0];
    const match = {
      latitude: Number(first.lat),
      longitude: Number(first.lon),
      displayName: String(first.display_name || destination).slice(0, 250)
    };
    if (!Number.isFinite(match.latitude) || !Number.isFinite(match.longitude)) return null;
    if (geocodeCache.size >= 150) geocodeCache.delete(geocodeCache.keys().next().value);
    geocodeCache.set(cacheKey, match);
    return match;
  });
}

async function getFootRoute(start, destination) {
  return footRouteQueue(async () => {
    const coordinates = `${start.longitude},${start.latitude};${destination.longitude},${destination.latitude}`;
    const baseUrl = footRoutingBaseUrl.replace(/\/$/, '');
    const url = `${baseUrl}/route/v1/driving/${coordinates}?overview=full&geometries=geojson&steps=false`;
    const response = await fetch(url, {
      headers: {
        Accept: 'application/json',
        'User-Agent': 'SheWay/1.0 (+https://github.com/hazaalela/sheway)'
      },
      signal: AbortSignal.timeout(15000)
    });
    if (!response.ok) throw new Error('Yürüyüş rota servisi yanıt vermedi.');
    const result = await response.json();
    if (result.code !== 'Ok' || !result.routes?.[0]?.geometry?.coordinates?.length) return null;
    const route = result.routes[0];
    return {
      geometry: route.geometry,
      distanceMeters: route.distance,
      durationSeconds: route.duration
    };
  });
}

function readAuthToken(req) {
  const cookie = (req.headers.cookie || '')
    .split(';')
    .map((part) => part.trim())
    .find((part) => part.startsWith(`${tokenCookieName}=`));

  return cookie ? decodeURIComponent(cookie.slice(tokenCookieName.length + 1)) : null;
}

async function requireAuth(req, res, next) {
  let token;
  try {
    token = readAuthToken(req);
  } catch {
    return res.status(401).json({ error: 'Oturum bilgisi geçersiz.' });
  }
  if (!token) {
    return res.status(401).json({ error: 'Oturum açmanız gerekiyor.' });
  }

  try {
    const payload = jwt.verify(token, jwtSecret);
    const userId = Number(payload.sub);
    if (!Number.isSafeInteger(userId) || userId < 1) {
      return res.status(401).json({ error: 'Oturum geçersiz.' });
    }

    const pool = await getPool();
    const result = await pool.request()
      .input('userId', sql.Int, userId)
      .query("SELECT token_version AS tokenVersion FROM dbo.users WHERE user_id = @userId AND account_status = N'active'");
    if (!result.recordset[0] || result.recordset[0].tokenVersion !== payload.tokenVersion) {
      return res.status(401).json({ error: 'Oturum geçersiz veya süresi dolmuş.' });
    }
    req.userId = userId;
    return next();
  } catch (error) {
    if (error.name === 'JsonWebTokenError' || error.name === 'TokenExpiredError') {
      return res.status(401).json({ error: 'Oturum süresi dolmuş veya geçersiz.' });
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

function makeTokenPageUrl(mode, token) {
  const baseUrl = process.env.APP_BASE_URL || `http://localhost:${PORT}`;
  const url = new URL('/auth.html', baseUrl);
  url.searchParams.set('mode', mode);
  url.hash = new URLSearchParams({ token }).toString();
  return url.toString();
}

function issueAuthCookie(res, user) {
  const token = jwt.sign(
    { username: user.username, tokenVersion: user.tokenVersion ?? 0 },
    jwtSecret,
    { subject: String(user.userId), expiresIn: '7d' }
  );
  res.cookie(tokenCookieName, token, cookieOptions);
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
app.post('/api/auth/register', async (req, res) => {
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

app.post('/api/auth/login', async (req, res) => {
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

    issueAuthCookie(res, user);
    return res.json({ ok: true, user: userSummary(user) });
  } catch (error) {
    console.error('Giriş işlemi başarısız:', error.message);
    return res.status(500).json({ error: 'Giriş sırasında beklenmeyen bir hata oluştu.' });
  }
});

app.post('/api/auth/verify-email', async (req, res) => {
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

app.post('/api/auth/resend-verification', async (req, res) => {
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

app.post('/api/auth/password/forgot', async (req, res) => {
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

app.post('/api/auth/password/reset', async (req, res) => {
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
    return res.json({ ok: true, message: 'Şifren yenilendi. Yeni şifrenle giriş yapabilirsin.' });
  } catch (error) {
    if (transaction) {
      try { await transaction.rollback(); } catch { /* İşlem kapanmış olabilir. */ }
    }
    console.error('Şifre yenileme başarısız:', error.message);
    return res.status(500).json({ error: 'Şifre yenilenemedi.' });
  }
});

app.post('/api/auth/google', async (req, res) => {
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
        .query(`SELECT u.user_id AS userId, u.username, u.email, u.token_version AS tokenVersion,
                       p.full_name AS fullName, p.phone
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

    issueAuthCookie(res, user);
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

app.get('/api/maps/places', requireAuth, async (req, res) => {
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

app.post('/api/maps/route', requireAuth, async (req, res) => {
  const destinationText = typeof req.body?.destination === 'string' ? req.body.destination.trim() : '';
  const latitude = Number(req.body?.latitude);
  const longitude = Number(req.body?.longitude);
  if (destinationText.length < 2 || destinationText.length > 200) {
    return res.status(400).json({ error: 'Varış yeri 2–200 karakter olmalıdır.' });
  }
  if (!Number.isFinite(latitude) || latitude < -90 || latitude > 90
      || !Number.isFinite(longitude) || longitude < -180 || longitude > 180) {
    return res.status(400).json({ error: 'Geçerli başlangıç konumu bulunamadı.' });
  }

  try {
    const destination = await geocodeDestination(destinationText);
    if (!destination) return res.status(404).json({ error: 'Bu varış yeri Türkiye içinde bulunamadı.' });
    const route = await getFootRoute({ latitude, longitude }, destination);
    if (!route) return res.status(404).json({ error: 'Bu iki nokta arasında yaya rotası bulunamadı.' });
    return res.json({
      destination: destination.displayName,
      destinationPoint: { latitude: destination.latitude, longitude: destination.longitude },
      route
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
    const [reportsResult, zonesResult] = await Promise.all([
      pool.request()
        .input('minLatitude', sql.Decimal(9, 6), Math.max(-90, latitude - latDelta))
        .input('maxLatitude', sql.Decimal(9, 6), Math.min(90, latitude + latDelta))
        .input('minLongitude', sql.Decimal(9, 6), Math.max(-180, longitude - lonDelta))
        .input('maxLongitude', sql.Decimal(9, 6), Math.min(180, longitude + lonDelta))
        .query(`SELECT user_id AS userId, latitude, longitude, report_type AS reportType,
                       reported_at AS reportedAt, DATEPART(HOUR, DATEADD(HOUR, 3, reported_at)) AS localHour
                FROM dbo.user_reports
                WHERE status = N'visible' AND reported_at >= DATEADD(DAY, -30, SYSUTCDATETIME())
                  AND latitude BETWEEN @minLatitude AND @maxLatitude
                  AND longitude BETWEEN @minLongitude AND @maxLongitude`),
      pool.request().query(`SELECT zone_name AS zoneName, center_latitude AS latitude,
                                  center_longitude AS longitude, radius_meters AS radiusMeters,
                                  severity, start_hour_local AS startHourLocal, end_hour_local AS endHourLocal, source
                           FROM dbo.risk_zones
                           WHERE valid_until IS NULL OR valid_until > SYSUTCDATETIME()`)
    ]);
    const now = new Date();
    const localHour = new Date(now.getTime() + 3 * 60 * 60 * 1000).getUTCHours();
    const groups = new Map();
    reportsResult.recordset.forEach((report) => {
      if (pointDistanceMeters(latitude, longitude, Number(report.latitude), Number(report.longitude)) > radiusMeters) return;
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
      const hour = localHour;
      const start = Number(zone.startHourLocal);
      const end = Number(zone.endHourLocal);
      const inHours = start <= end ? hour >= start && hour < end : hour >= start || hour < end;
      return inHours
        && pointDistanceMeters(latitude, longitude, Number(zone.latitude), Number(zone.longitude)) <= radiusMeters;
    }).map((zone) => ({
      latitude: Number(zone.latitude), longitude: Number(zone.longitude),
      radiusMeters: Number(zone.radiusMeters), level: zone.severity,
      name: zone.zoneName, source: zone.source
    }));
    return res.json({ localHour, radiusMeters, zones: [...curatedZones, ...reportZones] });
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

app.post('/api/journeys', requireAuth, async (req, res) => {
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
  const origin = req.get('Origin');
  const shareBase = origin && /^https?:\/\//i.test(origin) ? origin : `${req.protocol}://${req.get('host')}`;
  const shareUrl = new URL(`shared-trip.html?token=${encodeURIComponent(shareToken)}`, `${shareBase.replace(/\/$/, '')}/`).toString();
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
    await pool.request()
      .input('userId', sql.Int, req.userId)
      .query(`
        INSERT INTO dbo.notifications (user_id, notification_type, notification_text)
        SELECT DISTINCT CASE WHEN requester_id = @userId THEN addressee_id ELSE requester_id END,
               N'friend_status', N'Bir SheWay arkadaşın yolculuğa başladı.'
        FROM dbo.friendships
        WHERE status = N'accepted' AND (requester_id = @userId OR addressee_id = @userId)
      `);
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
      .input('journeyId', sql.BigInt, journeyId)
      .query(`
        UPDATE dbo.user_statuses SET status = N'home_safe', updated_at = SYSUTCDATETIME(), expires_at = DATEADD(HOUR, 8, SYSUTCDATETIME())
        WHERE user_id = @userId;
        INSERT INTO dbo.notifications (user_id, notification_type, notification_text)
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

app.get('/api/journeys/share/:token', async (req, res) => {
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
    await pool.request()
      .input('userId', sql.Int, req.userId)
      .input('statusMessage', sql.NVarChar(500), `Bir SheWay arkadaşın “${statusLabel}” durumunu paylaştı.`)
      .query(`
        INSERT INTO dbo.notifications (user_id, notification_type, notification_text)
        SELECT DISTINCT CASE WHEN requester_id = @userId THEN addressee_id ELSE requester_id END,
               N'friend_status', @statusMessage
        FROM dbo.friendships
        WHERE status = N'accepted' AND (requester_id = @userId OR addressee_id = @userId)
      `);
    return res.json({ ok: true, status, expiresInHours: ttlHours });
  } catch (error) {
    console.error('Güven çemberi durumu kaydedilemedi:', error.message);
    return res.status(500).json({ error: 'Durum kaydedilemedi.' });
  }
});

app.get('/api/friend-statuses', requireAuth, async (req, res) => {
  try {
    const pool = await getPool();
    const result = await pool.request()
      .input('userId', sql.Int, req.userId)
      .query(`
        SELECT u.username, p.full_name AS fullName, s.status, s.updated_at AS updatedAt
        FROM dbo.friendships AS f
        JOIN dbo.users AS u ON u.user_id = CASE WHEN f.requester_id = @userId THEN f.addressee_id ELSE f.requester_id END
        LEFT JOIN dbo.profiles AS p ON p.user_id = u.user_id
        LEFT JOIN dbo.user_statuses AS s ON s.user_id = u.user_id AND s.expires_at > SYSUTCDATETIME()
        WHERE f.status = N'accepted' AND (f.requester_id = @userId OR f.addressee_id = @userId)
      `);
    return res.json({ statuses: result.recordset });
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
        WHERE friendship_id = @friendshipId AND addressee_id = @userId AND status = N'pending'
      `);
    if (result.rowsAffected[0] !== 1) {
      return res.status(404).json({ error: 'Bekleyen arkadaşlık isteği bulunamadı.' });
    }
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
  try {
    const pool = await getPool();
    const result = await pool.request()
      .input('friendshipId', sql.Int, friendshipId)
      .input('userId', sql.Int, req.userId)
      .query(`DELETE FROM dbo.friendships WHERE friendship_id = @friendshipId
              AND (requester_id = @userId OR addressee_id = @userId)`);
    if (result.rowsAffected[0] !== 1) return res.status(404).json({ error: 'Arkadaşlık kaydı bulunamadı.' });
    return res.json({ ok: true });
  } catch (error) {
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

    await pool.request()
      .input('conversationId', sql.Int, conversationId)
      .input('userId', sql.Int, req.userId)
      .query(`UPDATE dbo.messages SET read_at = SYSUTCDATETIME()
              WHERE conversation_id = @conversationId AND sender_id <> @userId AND read_at IS NULL`);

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

app.post('/api/messages', requireAuth, async (req, res) => {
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
    io.emit('conversations:changed');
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
      SELECT DISTINCT recipients.user_id, N'sos_alert', CONCAT(N'@', sender.username, @message)
      FROM (
        SELECT linked_user_id AS user_id FROM dbo.emergency_contacts
        WHERE owner_user_id = @userId AND linked_user_id IS NOT NULL
      ) AS recipients
      CROSS JOIN dbo.users AS sender
      WHERE sender.user_id = @userId
    `);
  return result.rowsAffected[0] || 0;
}

async function deliverSosNotification(pool, userId, latitude = null, longitude = null) {
  try {
    const notifiedCount = await notifySosCircle(pool, userId, latitude, longitude);
    if (notifiedCount) io.emit('notifications:changed');
    return { notifiedCount, notificationFailed: false };
  } catch (error) {
    console.error('SOS bildirimi gönderilemedi:', error.message);
    return { notifiedCount: 0, notificationFailed: true };
  }
}

app.post('/api/sos/trigger', requireAuth, async (req, res) => {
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
  res.clearCookie(tokenCookieName, { ...cookieOptions, maxAge: undefined });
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

// Acil durum tetikleme kaydı (ses kayıtları saklanmaz)
app.post('/api/emergency/trigger', (req, res) => {
  const { trigger_type, latitude, longitude } = req.body;
  res.status(201).json({
    recorded: true,
    trigger_type: trigger_type || 'button',
    location: { latitude: latitude ?? null, longitude: longitude ?? null },
    timestamp: new Date().toISOString()
  });
});

// Diğer arayüz dosyalarını statik olarak sun.
app.use(express.static(path.join(__dirname)));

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
