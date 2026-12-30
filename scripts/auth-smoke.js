require('dotenv').config();

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const bcrypt = require('bcryptjs');
const { sql, getPool } = require('../db');

const apiBase = process.env.SHEWAY_API_URL || 'http://localhost:3000';
const username = `test_${crypto.randomBytes(6).toString('hex')}`;
const email = `${username}@example.invalid`;
const password = 'SheWay-Smoke-Password-42!';
let userCreated = false;
let pool;

function assertStatus(response, expected, label) {
  assert.equal(response.status, expected, `${label}: beklenen HTTP ${expected}, gelen ${response.status}`);
}

async function parse(response, expected, label) {
  assertStatus(response, expected, label);
  return response.json().catch(() => ({}));
}

let csrfState = null;
async function ensureCsrf() {
  if (csrfState) return csrfState;
  const res = await fetch(`${apiBase}/api/auth/csrf`);
  const data = await res.json();
  const cookie = res.headers.get('set-cookie')?.split(';', 1)[0];
  csrfState = { token: data.csrfToken, cookie };
  return csrfState;
}

async function send(path, { method = 'GET', body, cookie, redirect, origin } = {}) {
  const headers = {};
  const cookies = [];
  if (cookie) cookies.push(cookie);
  if (body) headers['Content-Type'] = 'application/json';
  if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(method.toUpperCase())) {
    const csrf = await ensureCsrf();
    headers['X-CSRF-Token'] = csrf.token;
    if (csrf.cookie) cookies.push(csrf.cookie);
  }
  if (cookies.length) headers.Cookie = cookies.join('; ');
  if (origin) headers.Origin = origin;
  return fetch(`${apiBase}${path}`, {
    method,
    headers,
    body: body ? JSON.stringify(body) : undefined,
    redirect
  });
}

async function run() {
  pool = await getPool();
  const registration = {
    fullName: 'SheWay Test Kullanıcısı',
    username,
    email,
    phone: '+90 555 000 0000',
    password,
    passwordConfirm: password,
    termsAccepted: true
  };

  try {
    const registerResponse = await send('/api/auth/register', { method: 'POST', body: registration });
    assertStatus(registerResponse, 201, 'Kayıt');
    userCreated = true;
    const registeredUser = await registerResponse.json();
    assert.equal(registeredUser.verificationRequired, true);
    assert.equal(registeredUser.emailSent, true, 'Geliştirme e-posta taşıması bağlantıyı üretmeli.');
    const expectedDelivery = process.env.EMAIL_TRANSPORT || (process.env.NODE_ENV === 'production' ? 'smtp' : 'console');
    assert.equal(registeredUser.emailDelivery, expectedDelivery);
    assert.equal(registeredUser.user.username, username);

    const unverifiedAccount = await pool.request()
      .input('email', sql.NVarChar(254), email)
      .query('SELECT email_verified AS emailVerified FROM dbo.users WHERE email = @email');
    assert.equal(Boolean(unverifiedAccount.recordset[0].emailVerified), false);

    const verificationToken = crypto.randomBytes(32).toString('base64url');
    const verificationHash = crypto.createHash('sha256').update(verificationToken).digest('hex');
    await pool.request()
      .input('email', sql.NVarChar(254), email)
      .input('tokenHash', sql.Char(64), verificationHash)
      .query(`INSERT INTO dbo.auth_tokens (user_id, purpose, token_hash, expires_at)
              SELECT user_id, N'email_verification', @tokenHash, DATEADD(HOUR, 1, SYSUTCDATETIME())
              FROM dbo.users WHERE email = @email`);
    assert.notEqual(verificationHash, verificationToken, 'Veritabanında token özeti saklanmalı.');
    await parse(await send('/api/auth/verify-email', {
      method: 'POST', body: { token: verificationToken }
    }), 200, 'E-posta doğrulama');
    await parse(await send('/api/auth/verify-email', {
      method: 'POST', body: { token: verificationToken }
    }), 400, 'Tek kullanımlık doğrulama tokenı');

    const loginResponse = await send('/api/auth/login', {
      method: 'POST', body: { email, password }
    });
    assertStatus(loginResponse, 200, 'Doğrulanmış hesap girişi');
    const sessionCookie = loginResponse.headers.get('set-cookie')?.split(';', 1)[0];
    assert.ok(sessionCookie?.startsWith('sheway_token='), 'Giriş oturum çerezi oluşturmalı.');

    const meResponse = await send('/api/auth/me', { cookie: sessionCookie });
    assertStatus(meResponse, 200, 'Oturum kontrolü');
    assert.equal((await meResponse.json()).user.email, email);

    const profileUpdate = await send('/api/profile', {
      method: 'PUT',
      cookie: sessionCookie,
      body: {
        fullName: 'SheWay Güncel Test Kullanıcısı',
        username: `${username}_updated`,
        phone: '+90 555 111 2233',
        bloodGroup: 'O+',
        shareBloodGroup: true
      }
    });
    assertStatus(profileUpdate, 200, 'Profil güncelleme');
    const updatedUser = (await profileUpdate.json()).user;
    assert.equal(updatedUser.username, `${username}_updated`);
    assert.equal(updatedUser.bloodGroup, 'O+');
    assert.equal(Boolean(updatedUser.shareBloodGroup), true);

    const invalidProfile = await send('/api/profile', {
      method: 'PUT',
      cookie: sessionCookie,
      body: {
        fullName: 'SheWay Güncel Test Kullanıcısı',
        username: `${username}_updated`,
        phone: '+90 555 111 2233',
        bloodGroup: 'invalid',
        shareBloodGroup: true
      }
    });
    assertStatus(invalidProfile, 400, 'Geçersiz kan grubu');

    const protectedDashboard = await send('/dashboard.html', { cookie: sessionCookie });
    assertStatus(protectedDashboard, 200, 'Oturum açmış kullanıcının panosu');
    const anonymousDashboard = await send('/dashboard.html', { redirect: 'manual' });
    assertStatus(anonymousDashboard, 302, 'Oturumsuz kullanıcının panosu');
    assert.match(anonymousDashboard.headers.get('location') || '', /auth\.html\?mode=login/);

    const liveServerCors = await fetch(`${apiBase}/api/auth/password/forgot`, {
      method: 'OPTIONS',
      headers: {
        Origin: 'http://127.0.0.1:5500',
        'Access-Control-Request-Method': 'POST',
        'Access-Control-Request-Headers': 'content-type'
      }
    });
    assert.equal(liveServerCors.status, 204, 'VS Code Live Server API ön kontrolü');
    assert.equal(liveServerCors.headers.get('access-control-allow-origin'), 'http://127.0.0.1:5500');
    assert.equal(liveServerCors.headers.get('access-control-allow-credentials'), 'true');

    const duplicateResponse = await send('/api/auth/register', { method: 'POST', body: registration });
    assertStatus(duplicateResponse, 409, 'Tekrarlanan kullanıcı');

    const wrongPasswordResponse = await send('/api/auth/login', {
      method: 'POST', body: { email, password: 'wrong-password' }
    });
    assertStatus(wrongPasswordResponse, 401, 'Hatalı parola');

    const storedUser = await pool.request()
      .input('email', sql.NVarChar(254), email)
      .query('SELECT password_hash AS passwordHash, terms_accepted_at AS termsAcceptedAt FROM dbo.users WHERE email = @email');
    assert.equal(await bcrypt.compare(password, storedUser.recordset[0].passwordHash), true,
      'Veritabanında parola özeti bulunmalı.');
    assert.ok(storedUser.recordset[0].termsAcceptedAt, 'Koşul kabul zamanı saklanmalı.');

    const forgotResponse = await send('/api/auth/password/forgot', {
      method: 'POST', body: { email }, origin: 'http://127.0.0.1:5500'
    });
    const forgotResult = await parse(forgotResponse, 200, 'Şifre yenileme talebi');
    assert.equal(forgotResponse.headers.get('access-control-allow-origin'), 'http://127.0.0.1:5500');
    assert.equal(forgotResponse.headers.get('access-control-allow-credentials'), 'true');
    const unknownForgot = await send('/api/auth/password/forgot', {
      method: 'POST', body: { email: `missing_${username}@example.invalid` }
    });
    assert.equal((await parse(unknownForgot, 200, 'Bilinmeyen e-posta talebi')).message, forgotResult.message,
      'Şifre yenileme yanıtı e-posta varlığını açığa çıkarmamalı.');

    const resetToken = crypto.randomBytes(32).toString('base64url');
    const resetHash = crypto.createHash('sha256').update(resetToken).digest('hex');
    await pool.request()
      .input('email', sql.NVarChar(254), email)
      .input('tokenHash', sql.Char(64), resetHash)
      .query(`INSERT INTO dbo.auth_tokens (user_id, purpose, token_hash, expires_at)
              SELECT user_id, N'password_reset', @tokenHash, DATEADD(MINUTE, 60, SYSUTCDATETIME())
              FROM dbo.users WHERE email = @email`);
    const newPassword = 'SheWay-New-Smoke-Password-73!';
    await parse(await send('/api/auth/password/reset', {
      method: 'POST', body: { token: resetToken, password: newPassword, passwordConfirm: newPassword }
    }), 200, 'Şifre yenileme');
    await parse(await send('/api/auth/password/reset', {
      method: 'POST', body: { token: resetToken, password: newPassword, passwordConfirm: newPassword }
    }), 400, 'Tek kullanımlık şifre tokenı');
    await parse(await send('/api/auth/login', {
      method: 'POST', body: { email, password }
    }), 401, 'Eski parolanın reddi');
    await parse(await send('/api/auth/me', { cookie: sessionCookie }), 401,
      'Şifre yenileme sonrası eski oturumun iptali');

    const renewedLogin = await send('/api/auth/login', {
      method: 'POST', body: { email, password: newPassword }
    });
    assertStatus(renewedLogin, 200, 'Yeni parola ile giriş');
    const loginCookie = renewedLogin.headers.get('set-cookie')?.split(';', 1)[0];

    const logoutResponse = await send('/api/auth/logout', { method: 'POST', cookie: loginCookie });
    assertStatus(logoutResponse, 200, 'Çıkış');
    assert.match(logoutResponse.headers.get('set-cookie') || '', /sheway_token=;.*Expires=/,
      'Çıkış yanıtı oturum çerezini silmeli.');
    const afterLogout = await send('/api/auth/me', { cookie: loginCookie });
    assertStatus(afterLogout, 401, 'Çıkış sonrası korumalı uç nokta');
    const profileAfterLogout = await send('/api/profile', {
      method: 'PUT',
      body: {
        fullName: 'Test', username, phone: '+90 555 000 0000',
        bloodGroup: '', shareBloodGroup: false
      }
    });
    assertStatus(profileAfterLogout, 401, 'Oturumsuz profil güncelleme');

    console.log('Kayıt, e-posta doğrulama, profil, parola yenileme, tek kullanımlık token ve oturum iptali kontrolleri başarılı.');
  } finally {
    if (userCreated) {
      await pool.request()
        .input('email', sql.NVarChar(254), email)
        .query('DELETE FROM dbo.users WHERE email = @email');
    }
    await pool.close();
  }
}

run().catch((error) => {
  console.error('Kimlik doğrulama duman testi başarısız:', error.stack);
  process.exitCode = 1;
});
