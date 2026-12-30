require('dotenv').config();

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { sql, getPool } = require('../db');

const apiBase = process.env.SHEWAY_API_URL || 'http://localhost:3000';
const suffix = crypto.randomBytes(6).toString('hex');
const accountA = { username: `test_a_${suffix}`, email: `test_a_${suffix}@example.invalid` };
const accountB = { username: `test_b_${suffix}`, email: `test_b_${suffix}@example.invalid` };
const password = 'SheWay-Smoke-Password-42!';
let createdA = false;
let createdB = false;
let pool;

let csrfState = null;
async function ensureCsrf() {
  if (csrfState) return csrfState;
  const res = await fetch(`${apiBase}/api/auth/csrf`);
  const data = await res.json();
  const cookie = res.headers.get('set-cookie')?.split(';', 1)[0];
  csrfState = { token: data.csrfToken, cookie };
  return csrfState;
}

async function send(path, { method = 'GET', body, cookie } = {}) {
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
  return fetch(`${apiBase}${path}`, {
    method,
    headers,
    body: body ? JSON.stringify(body) : undefined
  });
}

async function parse(response, expected, label) {
  if (response.status !== expected) {
    const body = await response.json().catch(() => ({}));
    assert.equal(response.status, expected,
      `${label}: beklenen HTTP ${expected}, gelen ${response.status}${body.error ? ` (${body.error})` : ''}`);
    return body;
  }
  return response.json().catch(() => ({}));
}

async function createAccount(account, onCreated) {
  const response = await send('/api/auth/register', {
    method: 'POST',
    body: {
      fullName: 'Geçici SheWay Test Hesabı',
      username: account.username,
      email: account.email,
      phone: '+90 555 000 0000',
      password,
      passwordConfirm: password,
      termsAccepted: true
    }
  });
  await parse(response, 201, 'Test hesabı oluşturma');
  onCreated();

  const userResult = await pool.request()
    .input('email', sql.NVarChar(254), account.email)
    .query('SELECT user_id AS userId FROM dbo.users WHERE email = @email');
  const token = crypto.randomBytes(32).toString('base64url');
  const tokenHash = crypto.createHash('sha256').update(token).digest('hex');
  await pool.request()
    .input('userId', sql.Int, userResult.recordset[0].userId)
    .input('tokenHash', sql.Char(64), tokenHash)
    .query(`INSERT INTO dbo.auth_tokens (user_id, purpose, token_hash, expires_at)
            VALUES (@userId, N'email_verification', @tokenHash, DATEADD(HOUR, 1, SYSUTCDATETIME()))`);
  await parse(await send('/api/auth/verify-email', { method: 'POST', body: { token } }), 200, 'Test e-posta doğrulama');

  const login = await send('/api/auth/login', {
    method: 'POST', body: { email: account.email, password }
  });
  await parse(login, 200, 'Test hesabı girişi');
  return login.headers.get('set-cookie')?.split(';', 1)[0];
}

async function run() {
  pool = await getPool();
  try {
    const cookieA = await createAccount(accountA, () => { createdA = true; });
    const cookieB = await createAccount(accountB, () => { createdB = true; });

    const search = await send(`/api/users/search?username=%40${accountB.username}`, { cookie: cookieA });
    const searchResult = await parse(search, 200, 'Kullanıcı adıyla arama');
    assert.equal(searchResult.users.length, 1);
    assert.equal(searchResult.users[0].username, accountB.username);
    assert.equal(Object.hasOwn(searchResult.users[0], 'email'), false, 'Arama e-posta adresini göstermemeli.');

    const sent = await send('/api/friendships', {
      method: 'POST', cookie: cookieA, body: { username: accountB.username }
    });
    await parse(sent, 201, 'Arkadaşlık isteği gönderme');
    const duplicate = await send('/api/friendships', {
      method: 'POST', cookie: cookieA, body: { username: accountB.username }
    });
    await parse(duplicate, 409, 'Yinelenen arkadaşlık isteği');

    const listB = await send('/api/friendships', { cookie: cookieB });
    const incoming = (await parse(listB, 200, 'Gelen istekleri listeleme')).friendships
      .find((item) => item.status === 'pending' && item.requesterUsername === accountA.username);
    assert.ok(incoming, 'İstek yalnızca alıcı hesabın listesinde görünmeli.');

    await parse(await send(`/api/friendships/${incoming.friendshipId}`, {
      method: 'PATCH', cookie: cookieB, body: { action: 'accept' }
    }), 200, 'İsteği kabul etme');
    let listA = await send('/api/friendships', { cookie: cookieA });
    assert.ok((await parse(listA, 200, 'Arkadaş listesini doğrulama')).friendships
      .some((item) => item.status === 'accepted'));

    const firstMessageText = `Gerçek mesaj ${suffix}`;
    const firstMessage = await parse(await send('/api/messages', {
      method: 'POST', cookie: cookieA,
      body: { recipientUsername: accountB.username, messageText: firstMessageText }
    }), 201, 'Gerçek arkadaş mesajı gönderme');
    const conversationsA = (await parse(await send('/api/conversations', { cookie: cookieA }), 200,
      'Gönderen sohbetlerini listeleme')).conversations;
    assert.equal(conversationsA.length, 1, 'Yalnızca gerçekten mesajlaşılmış sohbet görünmeli.');
    assert.equal(conversationsA[0].lastMessage, firstMessageText);
    assert.equal(conversationsA[0].otherUsername, accountB.username);
    const messagesB = (await parse(await send(`/api/conversations/${firstMessage.conversationId}/messages`, {
      cookie: cookieB
    }), 200, 'Alıcı sohbet mesajlarını okuma')).messages;
    assert.equal(messagesB.length, 1);
    assert.equal(messagesB[0].messageText, firstMessageText);
    assert.equal(messagesB[0].senderId, firstMessage.message.senderId);
    assert.equal((await parse(await send('/api/conversations', { cookie: cookieB }), 200,
      'Alıcı sohbetlerini listeleme')).conversations[0].unreadCount, 0,
    'Sohbet açılınca gelen mesaj okunmuş işaretlenmeli.');

    await parse(await send(`/api/friendships/${incoming.friendshipId}`, {
      method: 'DELETE', cookie: cookieA
    }), 200, 'Arkadaşlıktan çıkarma');
    await parse(await send('/api/friendships', { cookie: cookieA }), 200, 'Silme sonrası arkadaş listesini okuma');
    await parse(await send('/api/messages', {
      method: 'POST', cookie: cookieA,
      body: { recipientUsername: accountB.username, messageText: 'Arkadaşlıktan sonra engellenmeli' }
    }), 403, 'Arkadaş olmayan kullanıcıya mesajı engelleme');

    await parse(await send('/api/friendships', {
      method: 'POST', cookie: cookieA, body: { username: accountB.username }
    }), 201, 'İkinci arkadaşlık isteği');
    const pendingAgainResponse = await send('/api/friendships', { cookie: cookieB });
    const pendingAgain = (await parse(pendingAgainResponse, 200, 'İkinci gelen isteği listeleme')).friendships
      .find((item) => item.status === 'pending' && item.requesterUsername === accountA.username);
    assert.ok(pendingAgain, 'İkinci istek alıcı hesabında görünmeli.');
    await parse(await send(`/api/friendships/${pendingAgain.friendshipId}`, {
      method: 'PATCH', cookie: cookieB, body: { action: 'reject' }
    }), 200, 'Arkadaşlık isteğini reddetme');
    const rejectedList = await send('/api/friendships', { cookie: cookieA });
    assert.ok((await parse(rejectedList, 200, 'Reddedilen isteği doğrulama')).friendships
      .some((item) => item.friendshipId === pendingAgain.friendshipId && item.status === 'rejected'));

    await parse(await send('/api/emergency-contacts', {
      method: 'POST', cookie: cookieA,
      body: { contactName: 'Test Yakını', phone: '+90 555 111 2233', relationship: 'Aile', priorityOrder: 1 }
    }), 201, 'Acil durum kişisi ekleme');
    const contactsAResponse = await send('/api/emergency-contacts', { cookie: cookieA });
    const contactsA = (await parse(contactsAResponse, 200, 'Acil kişileri listeleme')).contacts;
    assert.equal(contactsA.length, 1);
    const contactsBResponse = await send('/api/emergency-contacts', { cookie: cookieB });
    assert.equal((await parse(contactsBResponse, 200, 'Başka hesabın kişi listesini okuma')).contacts.length, 0,
      'Acil durum kişileri hesaplar arasında görünmemeli.');

    await parse(await send(`/api/emergency-contacts/${contactsA[0].contactId}`, {
      method: 'DELETE', cookie: cookieB
    }), 404, 'Başka hesaba ait kişiyi silme denemesi');
    await parse(await send(`/api/emergency-contacts/${contactsA[0].contactId}`, {
      method: 'DELETE', cookie: cookieA
    }), 200, 'Acil durum kişisini silme');

    console.log('Arkadaşlık kontrolleri, kalıcı özel mesajlaşma, okundu bilgisi ve acil durum kişisi işlemleri başarılı.');
  } finally {
    if (createdA) {
      await pool.request().input('email', sql.NVarChar(254), accountA.email)
        .query('DELETE FROM dbo.users WHERE email = @email');
    }
    if (createdB) {
      await pool.request().input('email', sql.NVarChar(254), accountB.email)
        .query('DELETE FROM dbo.users WHERE email = @email');
    }
    await pool.close();
  }
}

run().catch((error) => {
  console.error('Arkadaşlık ve acil kişi testi başarısız:', error.message);
  process.exitCode = 1;
});
