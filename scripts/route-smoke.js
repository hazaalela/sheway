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

    const routeResponse = await fetch(`${apiBase}/api/maps/route`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: `sheway_token=${token}` },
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
      headers: { 'Content-Type': 'application/json', Cookie: `sheway_token=${token}` },
      body: JSON.stringify({ destination: 'Galata Kulesi, İstanbul', latitude: 91, longitude: 28.9 })
    });
    assert.equal(invalidLocationResponse.status, 400, 'Geçersiz koordinat reddedilmeli.');

    console.log('Yetkili yürüyüş rotası, rota geometrisi ve koordinat doğrulaması başarılı.');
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
