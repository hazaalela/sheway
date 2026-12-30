const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const http = require('node:http');
const { Server } = require('socket.io');
const { io: connect } = require('socket.io-client');

// Gerçek ekran kodunu kontrollü konum, mikrofon ve API yanıtlarıyla çalıştırır.
const source = fs.readFileSync(path.join(__dirname, '..', 'js', 'dashboard.js'), 'utf8');
function section(start, end) {
  const from = source.indexOf(start);
  const to = source.indexOf(end, from);
  assert.ok(from >= 0 && to > from, 'Kontrol edilecek ekran bölümü bulunamadı.');
  return source.slice(from, to);
}

class Element {
  constructor() {
    this.listeners = {};
    this.children = [];
    this.style = {};
    this.value = '';
    this.textContent = '';
    this.disabled = false;
  }
  addEventListener(type, callback) { this.listeners[type] = callback; }
  click() { if (!this.disabled) return this.listeners.click?.(); }
  append(...items) { this.children.push(...items); }
  appendChild(item) { this.children.push(item); }
  prepend(item) { this.children.unshift(item); }
  replaceChildren(...items) { this.children = items; }
  add(item) { this.children.push(item); }
  setAttribute() {}
  get classList() { return { contains: () => true }; }
  get firstElementChild() { return this.children[0]; }
  get lastElementChild() { return this.children.at(-1); }
  remove() {}
}

function setup() {
  const elements = new Map();
  const calls = [];
  const get = (id) => {
    if (!elements.has(id)) elements.set(id, new Element());
    return elements.get(id);
  };
  let recognition;
  class SpeechRecognition {
    constructor() { recognition = this; }
    start() { this.onstart?.(); }
    stop() { this.onend?.(); }
  }
  const window = { SpeechRecognition, location: { href: '' }, alert() {} };
  const document = {
    hidden: false,
    getElementById: get,
    createElement: () => new Element(),
    addEventListener() {}
  };
  const apiRequest = async (url, options = {}) => {
    calls.push({ url, options });
    if (url === '/api/emergency-contacts') return { contacts: [{ contactName: 'Test', phone: '+905550000000', priorityOrder: 1 }] };
    if (url === '/api/sos/trigger') return { sosId: 1, notificationFailed: false };
    if (url === '/api/sos/history') return { history: [] };
    if (url === '/api/sos/1/location') return { notifiedCount: 1 };
    if (url === '/api/sos/1/cancel') return { ok: true };
    throw new Error('Beklenmeyen istek: ' + url);
  };
  const context = {
    window, document, apiRequest, currentUser: { userId: 1 },
    navigator: { geolocation: { getCurrentPosition: (ok) => ok({ coords: { latitude: 41, longitude: 29 } }) } },
    sessionStorage: { getItem: () => null },
    Option: class { constructor(text, value) { this.text = text; this.value = value; } },
    setTimeout, clearTimeout, Date, Promise
  };
  vm.runInNewContext(
    section('    // Acil Durum (YARDIM ET) & Onay', '    const armShakeSosBtn') +
    section('    // Sesli Acil Durum Algılama', '    // Simüle Edilmiş Sahte Arama'),
    context
  );
  return { get, calls, window, getRecognition: () => recognition };
}

const flush = () => new Promise((resolve) => setImmediate(resolve));

async function checkChatFlow() {
  const elements = new Map();
  const get = (id) => {
    if (!elements.has(id)) elements.set(id, new Element());
    return elements.get(id);
  };
  const handlers = {};
  const socket = { on: (event, callback) => { handlers[event] = callback; } };
  const messages = [];
  const conversation = { conversationId: 7, otherUsername: 'arkadas', otherFullName: 'Arkadaş', unreadCount: 0 };
  const document = {
    hidden: false, getElementById: get, createElement: () => new Element(),
    createTextNode: (text) => ({ textContent: text }),
    head: { appendChild: (script) => script.onload() }, addEventListener() {}
  };
  const window = {
    location: { href: 'http://localhost:3000/dashboard.html', origin: 'http://localhost:3000' },
    shewayApiUrl: (url) => url, io: () => socket, setInterval() {}, alert() {}
  };
  const apiRequest = async (url, options = {}) => {
    if (url === '/api/conversations') return { conversations: messages.length ? [conversation] : [] };
    if (url === '/api/conversations/7/messages') return { messages: [...messages] };
    if (url === '/api/messages') {
      const body = JSON.parse(options.body);
      messages.push({ senderId: 1, messageText: body.messageText, sentAt: '2026-01-01T10:00:00Z' });
      return { conversationId: 7 };
    }
    throw new Error('Beklenmeyen istek: ' + url);
  };
  const context = {
    document, window, apiRequest, URL, Date, currentUser: { userId: 1 },
    preferences: { readReceipts: true },
    openView() {}, loadNotifications() {}, refreshFriendships() {}
  };
  vm.runInNewContext(
    "let selectedRecipient = null, selectedConversationId = null, conversations = [];" +
    "const conversationsList = document.getElementById('conversationsList'), chatPartnerName = document.getElementById('chatPartnerName'), chatPartnerHandle = document.getElementById('chatPartnerHandle'), chatSendBtn = document.getElementById('chatSendBtn'), unreadMessageBadge = document.getElementById('unreadMessageBadge');" +
    section('    function openConversationWithUser', '    function renderRelationshipRow') +
    section('    // Özel Mesajlaşma (DM)', '    // Acil Durum (YARDIM ET) & Onay'),
    context
  );
  context.openConversationWithUser({ username: 'arkadas', fullName: 'Arkadaş' });
  get('chatInput').value = 'Merhaba';
  await get('chatForm').listeners.submit({ preventDefault() {} });
  assert.equal(messages[0].messageText, 'Merhaba');
  messages.push({ senderId: 2, messageText: 'Selam', sentAt: '2026-01-01T10:01:00Z' });
  await handlers['conversations:changed']();
  assert.equal(get('chatMessages').children.length, 2);
}

async function checkSocketEvents() {
  const server = http.createServer();
  const socketServer = new Server(server);
  let client;
  try {
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    await new Promise((resolve, reject) => {
      let connectionError = '';
      const timeout = setTimeout(() => reject(new Error('Socket.IO olayları zamanında alınamadı. ' + connectionError)), 5000);
      const received = new Set();
      socketServer.on('connection', (socket) => {
        socket.emit('conversations:changed');
        socket.emit('notifications:changed');
      });
      client = connect('http://127.0.0.1:' + server.address().port, { forceNew: true });
      client.on('connect_error', (error) => { connectionError = error.message; });
      ['conversations:changed', 'notifications:changed'].forEach((event) => client.on(event, () => {
        received.add(event);
        if (received.size === 2) { clearTimeout(timeout); resolve(); }
      }));
    });
  } finally {
    client?.disconnect();
    await new Promise((resolve) => socketServer.close(resolve));
  }
}

(async () => {
  const app = setup();
  app.get('triggerSosBtn').click();
  await flush();
  assert.ok(app.calls.some((call) => call.url === '/api/sos/trigger'));
  const location = app.calls.find((call) => call.url === '/api/sos/1/location');
  assert.deepEqual(JSON.parse(location.options.body), { latitude: 41, longitude: 29 });
  app.get('sosSmsContact').value = '+905550000000';
  app.get('smsFallbackBtn').click();
  assert.match(app.window.location.href, /^sms:\+905550000000\?/);
  assert.match(decodeURIComponent(app.window.location.href), /41,29/);
  await app.get('cancelSosBtn').click();
  assert.ok(app.calls.some((call) => call.url === '/api/sos/1/cancel'));
  assert.equal(app.get('triggerSosBtn').disabled, false);

  const voice = setup();
  voice.get('simulateKeywordBtn').click();
  await flush();
  assert.equal(voice.calls.length, 0, 'Ekran testi gerçek SOS oluşturmamalı.');
  voice.get('startVoiceBtn').click();
  assert.equal(voice.get('micStatusLabel').textContent, 'Dinleme aktif');
  const result = Object.assign([{ transcript: 'yardım' }], { isFinal: true });
  voice.getRecognition().onresult({ resultIndex: 0, results: [result] });
  await flush();
  assert.ok(voice.calls.some((call) => call.url === '/api/sos/trigger' && JSON.parse(call.options.body).triggerType === 'voice'));
  voice.get('stopVoiceBtn').click();
  assert.equal(voice.get('micStatusLabel').textContent, 'Mikrofon Kapalı');
  await checkChatFlow();
  await checkSocketEvents();
  console.log('Kontrollü SOS, SMS taslağı, sesli algılama ve Socket.IO olay kontrolleri geçti.');
})().catch((error) => { console.error(error); process.exitCode = 1; });
