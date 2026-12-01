const express = require('express');
const path = require('path');

const app = express();
const PORT = process.env.PORT || 3000;

app.use(express.json());
app.use(express.static(path.join(__dirname)));

// Sağlık / Durum kontrolü
app.get('/api/health', (req, res) => {
  res.json({ ok: true, service: 'SheWay API', database: 'SheWayDB' });
});

// Kullanıcı adı ile arama (@hazal_ela vb.)
app.get('/api/users/search', (req, res) => {
  const query = (req.query.username || '').trim().toLowerCase();
  const sampleUsers = [
    { id: 1, full_name: 'Elanur Çiçek', username: '@hazal_ela' },
    { id: 2, full_name: 'Rabia Çakır', username: '@rabia_c' },
    { id: 3, full_name: 'Azra', username: '@azra_k' }
  ];

  const normalized = query.startsWith('@') ? query : `@${query}`;
  const matches = query
    ? sampleUsers.filter((u) => u.username.toLowerCase().includes(normalized))
    : sampleUsers;

  res.json({ users: matches });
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

// Tüm sayfa yollarında index.html veya ilgili dosyayı sunma
app.get('/', (req, res) => {
  res.sendFile(path.join(__dirname, 'index.html'));
});

app.listen(PORT, () => {
  console.log(`SheWay çalışıyor: http://localhost:${PORT}`);
});