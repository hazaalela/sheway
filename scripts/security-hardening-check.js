const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { io: connect } = require('socket.io-client');
const jwt = require('jsonwebtoken');

const rootDir = path.join(__dirname, '..');
const serverSource = fs.readFileSync(path.join(rootDir, 'server.js'), 'utf8');

async function startServer(port, extraEnv = {}) {
  const child = spawn(process.execPath, [path.join(rootDir, 'server.js')], {
    cwd: rootDir,
    env: { ...process.env, PORT: String(port), ...extraEnv },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  let ready = false;
  let stderr = '';
  child.stdout.on('data', (chunk) => {
    if (chunk.toString().includes('SheWay çalışıyor')) ready = true;
  });
  child.stderr.on('data', (chunk) => { stderr += chunk.toString(); });
  for (let i = 0; i < 40 && !ready; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  if (!ready) {
    child.kill();
    throw new Error(`Sunucu başlatılamadı (port ${port}): ${stderr}`);
  }
  return child;
}

async function runUnitChecks() {
  // Online status visibility logic
  const onlineStart = serverSource.indexOf('const onlineUsers = new Map();');
  const onlineEnd = serverSource.indexOf('function disconnectUserSockets(');
  const onlineCtx = { Map, Number, Boolean };
  const onlineMap = vm.runInNewContext(
    `${serverSource.slice(onlineStart, onlineEnd)}\nonlineUsers;`,
    onlineCtx
  );
  onlineMap.set(1, { socketCount: 1, visible: true });
  assert.equal(onlineCtx.isUserVisibleOnline(1), true);
  onlineCtx.setUserOnlineVisibility(1, false);
  assert.equal(onlineCtx.isUserVisibleOnline(1), false);
  onlineMap.set(2, { socketCount: 0, visible: true });
  assert.equal(onlineCtx.isUserVisibleOnline(2), false);
  console.log('PASS | UNIT online status visibility');

  // rememberMe cookie & JWT lifetime
  const cookieStart = serverSource.indexOf('function issueAuthCookie(');
  const cookieEnd = serverSource.indexOf('function userSummary(');
  const captured = [];
  const cookieCtx = {
    jwt,
    jwtSecret: 'x'.repeat(40),
    tokenCookieName: 'sheway_token',
    cookieOptions: { httpOnly: true, secure: false, sameSite: 'lax', path: '/', maxAge: 7 * 24 * 60 * 60 * 1000 }
  };
  vm.runInNewContext(serverSource.slice(cookieStart, cookieEnd), cookieCtx);
  const mockRes = { cookie: (name, token, opts) => captured.push({ name, token, opts }) };
  cookieCtx.issueAuthCookie(mockRes, { userId: 7, username: 'demo', tokenVersion: 0 }, true);
  cookieCtx.issueAuthCookie(mockRes, { userId: 7, username: 'demo', tokenVersion: 0 }, false);
  assert.equal(captured[0].opts.maxAge, 7 * 24 * 60 * 60 * 1000);
  assert.equal(captured[1].opts.maxAge, undefined);
  assert.equal(jwt.decode(captured[0].token).exp - jwt.decode(captured[0].token).iat, 7 * 24 * 3600);
  assert.equal(jwt.decode(captured[1].token).exp - jwt.decode(captured[1].token).iat, 12 * 3600);
  console.log('PASS | UNIT rememberMe cookie & JWT expiry');

  // geocodeCache TTL presence
  assert.match(serverSource, /const geocodeCacheTtlMs = 24 \* 60 \* 60 \* 1000;/);
  assert.match(serverSource, /geocodeCache\.set\(cacheKey, \{ match, expiresAt: Date\.now\(\) \+ geocodeCacheTtlMs \}\);/);
  console.log('PASS | STATIC geocodeCache TTL configured');

  // Static HTML/PWA/CSS hygiene checks
  for (const htmlFile of ['index.html', 'auth.html', 'dashboard.html', 'shared-trip.html']) {
    const html = fs.readFileSync(path.join(rootDir, htmlFile), 'utf8');
    assert.ok(!/<script(?![^>]*\bsrc=)[^>]*>/i.test(html), `${htmlFile}: satır içi <script> bulundu`);
    assert.ok(!/\bonclick\s*=/i.test(html), `${htmlFile}: satır içi onclick bulundu`);
  }
  const manifest = JSON.parse(fs.readFileSync(path.join(rootDir, 'manifest.webmanifest'), 'utf8'));
  assert.ok(Array.isArray(manifest.icons) && manifest.icons.length > 0);
  const sw = fs.readFileSync(path.join(rootDir, 'service-worker.js'), 'utf8');
  assert.ok(!sw.includes("'./dashboard.html'"));
  assert.ok(sw.includes('!response.redirected'));
  const dashCss = fs.readFileSync(path.join(rootDir, 'css/dashboard.css'), 'utf8');
  assert.ok(dashCss.includes('html[data-theme="dark"] .input-field:focus'));
  assert.ok(dashCss.includes('@media'));
  console.log('PASS | STATIC HTML/CSP/PWA/Responsive hygiene');
}

async function runHttpChecks() {
  const port = 3190;
  const base = `http://127.0.0.1:${port}`;
  const child = await startServer(port);
  let passed = 0;
  const verify = async (label, fn) => {
    const detail = await fn();
    passed += 1;
    console.log(`PASS | ${label}${detail ? ` | ${detail}` : ''}`);
  };

  try {
    // Security headers
    await verify('HEADERS /index.html', async () => {
      const res = await fetch(`${base}/index.html`);
      assert.equal(res.status, 200);
      const csp = res.headers.get('content-security-policy') || '';
      assert.ok(csp.includes("default-src 'self'"));
      const scriptSrc = csp.split(';').find((part) => part.trim().startsWith('script-src')) || '';
      assert.ok(!scriptSrc.includes("'unsafe-inline'"), `script-src unsafe-inline içermemeli: ${scriptSrc}`);
      assert.ok(scriptSrc.includes('https://cdn.jsdelivr.net'));
      assert.ok(scriptSrc.includes('https://accounts.google.com'));
      assert.equal(res.headers.get('x-frame-options'), 'DENY');
      assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
      assert.equal(res.headers.get('referrer-policy'), 'strict-origin-when-cross-origin');
      assert.ok(res.headers.get('permissions-policy'));
      assert.equal(res.headers.get('x-powered-by'), null);
      return 'CSP strict + XFO + XCTO + RP + PP ok, X-Powered-By removed';
    });

    // Allowed frontend assets
    for (const [assetPath, expectedType] of [
      ['/', 'text/html'],
      ['/index.html', 'text/html'],
      ['/auth.html', 'text/html'],
      ['/shared-trip.html', 'text/html'],
      ['/service-worker.js', 'javascript'],
      ['/sheway-icon.svg', 'image/svg+xml'],
      ['/manifest.webmanifest', 'manifest+json'],
      ['/css/theme.css', 'text/css'],
      ['/css/landing.css', 'text/css'],
      ['/css/auth.css', 'text/css'],
      ['/css/dashboard.css', 'text/css'],
      ['/css/shared-trip.css', 'text/css'],
      ['/js/api-config.js', 'javascript'],
      ['/js/landing.js', 'javascript'],
      ['/js/auth.js', 'javascript'],
      ['/js/dashboard.js', 'javascript'],
      ['/js/shared-trip.js', 'javascript'],
      ['/socket.io/socket.io.js', 'javascript']
    ]) {
      await verify(`FRONTEND ${assetPath}`, async () => {
        const res = await fetch(`${base}${assetPath}`);
        assert.equal(res.status, 200);
        assert.ok((res.headers.get('content-type') || '').includes(expectedType));
      });
    }

    // Blocked sensitive paths
    for (const blockedPath of [
      '/server.js', '/db.js', '/mailer.js', '/package.json', '/.env',
      '/database/shewaydb.sql', '/scripts/auth-smoke.js',
      '/node_modules/express/package.json', '/js/../server.js', '/css/%2e%2e/server.js'
    ]) {
      await verify(`BLOCKED ${blockedPath}`, async () => {
        const res = await fetch(`${base}${blockedPath}`, { redirect: 'manual' });
        assert.ok([400, 403, 404].includes(res.status));
        return `HTTP ${res.status}`;
      });
    }

    // Dashboard auth redirect
    await verify('PROTECTED /dashboard.html', async () => {
      const res = await fetch(`${base}/dashboard.html`, { redirect: 'manual' });
      assert.equal(res.status, 302);
      assert.match(res.headers.get('location') || '', /auth\.html\?mode=login/);
    });

    // CSRF flow
    const csrfRes = await fetch(`${base}/api/auth/csrf`);
    assert.equal(csrfRes.status, 200);
    const csrfToken = (await csrfRes.json()).csrfToken;
    const csrfCookie = csrfRes.headers.get('set-cookie')?.split(';', 1)[0];
    assert.ok(csrfToken && csrfCookie?.startsWith('sheway_csrf='));

    await verify('CSRF missing header rejected', async () => {
      const res = await fetch(`${base}/api/messages`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: `sheway_token=dummy; ${csrfCookie}` },
        body: '{}'
      });
      assert.equal(res.status, 403);
    });
    await verify('CSRF mismatched header rejected', async () => {
      const res = await fetch(`${base}/api/messages`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-CSRF-Token': 'wrong-token',
          Cookie: `sheway_token=dummy; ${csrfCookie}`
        },
        body: '{}'
      });
      assert.equal(res.status, 403);
    });
    await verify('CSRF unauthorized Origin rejected', async () => {
      const res = await fetch(`${base}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: 'https://evil.example' },
        body: '{}'
      });
      assert.equal(res.status, 403);
    });
    await verify('CSRF valid token reaches auth check', async () => {
      const res = await fetch(`${base}/api/messages`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-CSRF-Token': csrfToken,
          Cookie: `sheway_token=dummy; ${csrfCookie}`
        },
        body: '{}'
      });
      assert.equal(res.status, 401);
    });

    // Removed endpoint
    await verify('REMOVED POST /api/emergency/trigger', async () => {
      const res = await fetch(`${base}/api/emergency/trigger`, { method: 'POST' });
      assert.equal(res.status, 404);
    });

    // Unauthenticated protection on all sensitive endpoints including KVKK & password change
    for (const [method, endpoint] of [
      ['GET', '/api/auth/me'],
      ['GET', '/api/journeys/active'],
      ['GET', '/api/maps/places?latitude=41&longitude=29'],
      ['POST', '/api/maps/route'],
      ['POST', '/api/journeys'],
      ['POST', '/api/messages'],
      ['POST', '/api/sos/trigger'],
      ['PUT', '/api/settings/online-status'],
      ['POST', '/api/auth/password/change'],
      ['GET', '/api/account/export'],
      ['DELETE', '/api/account']
    ]) {
      await verify(`AUTH ${method} ${endpoint}`, async () => {
        const res = await fetch(`${base}${endpoint}`, {
          method,
          headers: method === 'GET' ? {} : { 'Content-Type': 'application/json' },
          body: method === 'GET' ? undefined : '{}'
        });
        assert.equal(res.status, 401);
      });
    }

    // Rate limits (including newly added endpoints)
    await verify('RATE LIMIT POST /api/auth/google (16. -> 429)', async () => {
      let last;
      for (let i = 1; i <= 16; i += 1) {
        last = await fetch(`${base}/api/auth/google`, {
          method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}'
        });
      }
      assert.equal(last.status, 429);
      return `retry-after=${last.headers.get('retry-after')}s`;
    });
    await verify('RATE LIMIT POST /api/auth/verify-email (16. -> 429)', async () => {
      let last;
      for (let i = 1; i <= 16; i += 1) {
        last = await fetch(`${base}/api/auth/verify-email`, {
          method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token: 'bad' })
        });
      }
      assert.equal(last.status, 429);
      return `retry-after=${last.headers.get('retry-after')}s`;
    });
    await verify('RATE LIMIT GET /api/journeys/share/:token (61. -> 429)', async () => {
      let last;
      for (let i = 1; i <= 61; i += 1) {
        last = await fetch(`${base}/api/journeys/share/invalid`);
      }
      assert.equal(last.status, 429);
      return `retry-after=${last.headers.get('retry-after')}s`;
    });
    await verify('RATE LIMIT POST /api/auth/password/forgot (6. -> 429)', async () => {
      let last;
      for (let i = 1; i <= 6; i += 1) {
        last = await fetch(`${base}/api/auth/password/forgot`, {
          method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: 'bad' })
        });
      }
      assert.equal(last.status, 429);
    });

    // Socket.IO auth checks
    const fakeJwt = jwt.sign({ tokenVersion: 0 }, 'wrong-secret-key-longer-than-32-chars', { subject: '1', expiresIn: '5m' });
    for (const [label, opts] of [
      ['SOCKET cookie yok', {}],
      ['SOCKET bozuk JWT', { extraHeaders: { Cookie: 'sheway_token=invalid' } }],
      ['SOCKET yanlış imza JWT', { extraHeaders: { Cookie: `sheway_token=${fakeJwt}` } }],
      ['SOCKET yetkisiz Origin', { extraHeaders: { Origin: 'https://evil.example' } }]
    ]) {
      await verify(label, () => new Promise((resolve, reject) => {
        const s = connect(base, { forceNew: true, reconnection: false, timeout: 4000, ...opts });
        const timer = setTimeout(() => { s.disconnect(); reject(new Error('timeout')); }, 4500);
        s.on('connect', () => { clearTimeout(timer); s.disconnect(); reject(new Error('yetkisiz bağlantı kabul edildi')); });
        s.on('connect_error', (err) => { clearTimeout(timer); s.disconnect(); resolve(err.message); });
      }));
    }

    // Health check (honestly logs DB connectivity status)
    const health = await fetch(`${base}/api/health`);
    const healthBody = await health.json().catch(() => ({}));
    console.log(`INFO | GET /api/health -> HTTP ${health.status} ${JSON.stringify(healthBody)}`);
    console.log(`SUMMARY | security-hardening-check passed=${passed}`);
  } finally {
    child.kill();
  }
}

async function runProdHeaderCheck() {
  const port = 3191;
  const child = await startServer(port, {
    NODE_ENV: 'production',
    EMAIL_TRANSPORT: 'smtp',
    APP_BASE_URL: 'https://sheway.example'
  });
  try {
    const res = await fetch(`http://127.0.0.1:${port}/index.html`);
    assert.equal(res.headers.get('strict-transport-security'), 'max-age=31536000; includeSubDomains');
    console.log('PASS | PROD HEADER Strict-Transport-Security enabled');
  } finally {
    child.kill();
  }
}

(async () => {
  await runUnitChecks();
  await runHttpChecks();
  await runProdHeaderCheck();
})().catch((err) => {
  console.error('FAIL |', err);
  process.exitCode = 1;
});
