require('dotenv').config();

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const jwt = require('jsonwebtoken');
const { sql, getPool } = require('../db');

const apiBase = process.env.SHEWAY_API_URL || 'http://localhost:3000';
const suffix = crypto.randomBytes(6).toString('hex');
const username = `route_${suffix}`;
const email = `${username}@example.invalid`;
let userCreated = false;
let pool;

async function run() {
  pool = await getPool();
  try {
    const result = await pool.request()
      .input('username', sql.NVarChar(30), username)
      .input('email', sql.NVarChar(254), email)
      .query(`INSERT INTO dbo.users (username, email, email_verified, terms_accepted_at)
              OUTPUT INSERTED.user_id AS userId
              VALUES (@username, @email, 1, SYSUTCDATETIME())`);
    userCreated = true;
    const token = jwt.sign({ tokenVersion: 0 }, process.env.JWT_SECRET, {
      subject: String(result.recordset[0].userId),
      expiresIn: '5m'
    });

    const csrfRes = await fetch(`${apiBase}/api/auth/csrf`);
    const csrfData = await csrfRes.json();
    const csrfCookie = csrfRes.headers.get('set-cookie')?.split(';', 1)[0] || '';
    const routeResponse = await fetch(`${apiBase}/api/maps/route`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-CSRF-Token': csrfData.csrfToken,
        Cookie: `sheway_token=${token}${csrfCookie ? `; ${csrfCookie}` : ''}`
      },
      body: JSON.stringify({
        destination: 'Galata Kulesi, İstanbul',
        latitude: 41.0370,
        longitude: 28.9850
      })
    });
    assert.equal(routeResponse.status, 200, `Rota isteği: HTTP ${routeResponse.status}`);
    const routeData = await routeResponse.json();
    assert.ok(routeData.destinationPoint.latitude);
    assert.ok(routeData.route.distanceMeters > 0);
    assert.ok(routeData.route.durationSeconds > 0);
    assert.ok(routeData.route.geometry.coordinates.length > 2);

    const invalidLocationResponse = await fetch(`${apiBase}/api/maps/route`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-CSRF-Token': csrfData.csrfToken,
        Cookie: `sheway_token=${token}${csrfCookie ? `; ${csrfCookie}` : ''}`
      },
      body: JSON.stringify({ destination: 'Galata Kulesi, İstanbul', latitude: 91, longitude: 28.9 })
    });
    assert.equal(invalidLocationResponse.status, 400, 'Geçersiz koordinat reddedilmeli.');

    const unauthenticatedPlaces = await fetch(`${apiBase}/api/maps/places?latitude=41.0082&longitude=28.9784`);
    assert.equal(unauthenticatedPlaces.status, 401, 'Yakındaki yerler oturum gerektirmeli.');
    const invalidPlaces = await fetch(`${apiBase}/api/maps/places?latitude=91&longitude=28.9784`, {
      headers: { Cookie: `sheway_token=${token}` }
    });
    assert.equal(invalidPlaces.status, 400, 'Geçersiz harita koordinatları reddedilmeli.');
    const placesResponse = await fetch(`${apiBase}/api/maps/places?latitude=41.0082&longitude=28.9784&radius=1200`, {
      headers: { Cookie: `sheway_token=${token}` }
    });
    assert.equal(placesResponse.status, 200, `Yakındaki yerler: HTTP ${placesResponse.status}`);
    const placesData = await placesResponse.json();
    assert.ok(Array.isArray(placesData.places));
    assert.ok(placesData.places.length > 0, 'Sultanahmet çevresinde OpenStreetMap noktaları bulunmalı.');
    assert.equal(placesData.radiusMeters, 1200);
    assert.ok(placesData.dataTimestamp, 'Overpass veri zaman damgası dönmeli.');
    assert.ok(placesData.places.every((place) =>
      ['hospital', 'police', 'pharmacy', 'mosque', 'business'].includes(place.category)
      && Number.isFinite(place.latitude) && Number.isFinite(place.longitude)));

    console.log('Yürüyüş rotası ve gerçek OpenStreetMap nokta verisi; oturum, kategori ve koordinat doğrulamaları başarılı.');
  } finally {
    if (userCreated) {
      await pool.request().input('email', sql.NVarChar(254), email)
        .query('DELETE FROM dbo.users WHERE email = @email');
    }
    await pool.close();
  }
}

run().catch((error) => {
  console.error('Yürüyüş rotası testi başarısız:', error.message);
  process.exitCode = 1;
});
