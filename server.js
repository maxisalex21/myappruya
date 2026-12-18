require('dotenv').config();
const express = require('express');
const cors = require('cors');
const jwt = require('jsonwebtoken');
const bcrypt = require('bcryptjs');
const { OAuth2Client } = require('google-auth-library');
const { nanoid } = require('nanoid');
const http = require('http');
const WebSocket = require('ws');

const app = express();
const server = http.createServer(app);
const wss = new WebSocket.Server({ server, path: '/ws' });

app.use(cors({ origin: process.env.CLIENT_ORIGIN || '*' }));
app.use(express.json({ limit: '10mb' }));

const JWT_SECRET = process.env.JWT_SECRET || 'dev_secret_change_me';
const GOOGLE_CLIENT_ID = process.env.GOOGLE_CLIENT_ID || '';
const googleClient = new OAuth2Client(GOOGLE_CLIENT_ID);

// ============ قاعدة البيانات (في الذاكرة) ============
const users = new Map();
const usersByEmail = new Map();
const messages = [];

const RATES = {
  match:   { femaleEarn: 110, maleCost: 40 },
  private: { femaleEarn: 200, maleCost: 90 }
};
const FREE_MATCHES_COUNT = 3;
const FREE_MATCH_SECONDS = 20;

// ============ أدوات مساعدة ============
function generateUserId() {
  let id;
  do {
    id = 'RY-' + nanoid(6).replace(/[^A-Za-z0-9]/g, '').toUpperCase();
  } while (users.has(id));
  return id;
}

function publicUser(u) {
  if (!u) return null;
  return {
    id: u.id,
    name: u.name,
    email: u.email,
    gender: u.gender,
    avatarData: u.avatarData || null,
    isVerified: !!u.isVerified,
    coins: u.coins || 0,
    earningsCoins: u.earningsCoins || 0,
    remainingSeconds: u.remainingSeconds || 0,
    weekCoins: u.weekCoins || 0,
    maxCoins: u.maxCoins || 0,
    freeMatchesLeft: u.freeMatchesLeft || 0,
    freeMatchSecondsLeft: u.freeMatchSecondsLeft || 0,
    provider: u.provider || 'local',
    createdAt: u.createdAt
  };
}

function signToken(user) {
  return jwt.sign({ uid: user.id, email: user.email }, JWT_SECRET, { expiresIn: '30d' });
}

function authMiddleware(req, res, next) {
  const h = req.headers.authorization || '';
  const token = h.startsWith('Bearer ') ? h.slice(7) : null;
  if (!token) return res.status(401).json({ error: 'غير مصرح' });
  try {
    const payload = jwt.verify(token, JWT_SECRET);
    const user = users.get(payload.uid);
    if (!user) return res.status(401).json({ error: 'المستخدم غير موجود' });
    req.user = user;
    next();
  } catch {
    return res.status(401).json({ error: 'جلسة منتهية' });
  }
}

function createUser({ name, email, password, gender, avatarData, provider, googleId, isVerified }) {
  const id = generateUserId();
  const user = {
    id,
    name: name || 'مستخدم',
    email: (email || '').toLowerCase(),
    passwordHash: password ? bcrypt.hashSync(password, 10) : null,
    googleId: googleId || null,
    provider: provider || 'local',
    gender: gender || 'male',
    avatarData: avatarData || null,
    isVerified: !!isVerified,
    coins: 0,
    earningsCoins: 0,
    remainingSeconds: 20,
    weekCoins: 0,
    maxCoins: 0,
    freeMatchesLeft: gender === 'male' ? FREE_MATCHES_COUNT : 0,
    freeMatchSecondsLeft: FREE_MATCH_SECONDS,
    createdAt: Date.now()
  };
  users.set(id, user);
  if (user.email) usersByEmail.set(user.email, id);
  return user;
}

// ============ المصادقة ============
app.post('/api/auth/signup', (req, res) => {
  const { name, email, password, gender, avatarData, isVerified } = req.body || {};
  if (!name || !email || !password) return res.status(400).json({ error: 'بيانات ناقصة' });
  if (usersByEmail.has(email.toLowerCase())) return res.status(409).json({ error: 'البريد مستخدم مسبقاً' });
  const user = createUser({ name, email, password, gender, avatarData, provider: 'local', isVerified });
  res.json({ token: signToken(user), user: publicUser(user) });
});

app.post('/api/auth/login', (req, res) => {
  const { email, password } = req.body || {};
  const uid = usersByEmail.get((email || '').toLowerCase());
  if (!uid) return res.status(401).json({ error: 'بيانات الدخول خاطئة' });
  const user = users.get(uid);
  if (!user.passwordHash || !bcrypt.compareSync(password || '', user.passwordHash)) {
    return res.status(401).json({ error: 'بيانات الدخول خاطئة' });
  }
  res.json({ token: signToken(user), user: publicUser(user) });
});

// ============ Google OAuth ============
app.post('/api/auth/google', async (req, res) => {
  try {
    const { credential } = req.body || {};
    if (!credential) return res.status(400).json({ error: 'رمز Google مفقود' });
    if (!GOOGLE_CLIENT_ID) return res.status(500).json({ error: 'GOOGLE_CLIENT_ID غير مهيأ في الخادم' });

    const ticket = await googleClient.verifyIdToken({
      idToken: credential,
      audience: GOOGLE_CLIENT_ID
    });
    const payload = ticket.getPayload();
    const email = (payload.email || '').toLowerCase();
    const googleId = payload.sub;
    const name = payload.name || email.split('@')[0];
    const picture = payload.picture || null;

    let user;
    const existingId = usersByEmail.get(email);
    if (existingId) {
      user = users.get(existingId);
      if (!user.googleId) user.googleId = googleId;
      if (!user.avatarData && picture) user.avatarData = picture;
      res.json({ token: signToken(user), user: publicUser(user), isNew: false });
    } else {
      user = createUser({
        name, email, gender: 'male',
        avatarData: picture,
        provider: 'google',
        googleId,
        isVerified: false
      });
      res.json({ token: signToken(user), user: publicUser(user), isNew: true });
    }
  } catch (err) {
    console.error('Google auth error:', err.message);
    res.status(401).json({ error: 'فشل التحقق من حساب Google' });
  }
});

// ============ دخول تجريبي ============
app.post('/api/auth/demo', (req, res) => {
  const { gender } = req.body || {};
  const rnd = Math.floor(100 + Math.random() * 900);
  const user = createUser({
    name: gender === 'female' ? `مذيعة_${rnd}` : `مشترك_${rnd}`,
    email: `${gender}${rnd}_${Date.now()}@demo.local`,
    password: 'demo',
    gender: gender === 'female' ? 'female' : 'male',
    provider: 'demo',
    isVerified: gender === 'female'
  });
  res.json({ token: signToken(user), user: publicUser(user) });
});

// ============ الملف الشخصي ============
app.post('/api/profile/update', authMiddleware, (req, res) => {
  const { avatarData, name } = req.body || {};
  if (avatarData !== undefined) req.user.avatarData = avatarData;
  if (name) req.user.name = name;
  res.json({ user: publicUser(req.user) });
});

// ============ البحث بالـ ID ============
app.get('/api/users/search', authMiddleware, (req, res) => {
  const q = (req.query.id || '').trim().toUpperCase();
  if (!q) return res.json({ user: null });

  let found = users.get(q);
  if (!found) {
    for (const u of users.values()) {
      if (u.id.startsWith(q)) { found = u; break; }
    }
  }
  if (!found) return res.json({ user: null });
  res.json({ user: publicUser(found) });
});

// ============ الرسائل ============
app.get('/api/messages', authMiddleware, (req, res) => {
  res.json({ messages });
});

// ============ مزامنة المكالمة ============
app.post('/api/call/sync', authMiddleware, (req, res) => {
  const { mode = 'private', secondsElapsed = 0 } = req.body || {};
  const u = req.user;
  const rates = RATES[mode] || RATES.private;

  if (u.gender === 'female') {
    const earned = (rates.femaleEarn / 60) * secondsElapsed;
    u.earningsCoins = (u.earningsCoins || 0) + earned;
    u.weekCoins = (u.weekCoins || 0) + earned;
    u.maxCoins = Math.max(u.maxCoins || 0, u.earningsCoins);
  } else {
    const cost = (rates.maleCost / 60) * secondsElapsed;
    u.coins = Math.max(0, (u.coins || 0) - cost);
    u.remainingSeconds = Math.max(0, (u.remainingSeconds || 0) - secondsElapsed);
  }
  res.json({ user: publicUser(u) });
});

// ============ إعدادات عامة للواجهة ============
app.get('/api/config', (req, res) => {
  res.json({ googleClientId: GOOGLE_CLIENT_ID });
});

// ============ WebSocket ============
wss.on('connection', (ws) => {
  ws.on('message', (raw) => {
    try {
      const msg = JSON.parse(raw.toString());
      if (msg.type === 'join') ws.roomId = msg.roomId;
    } catch {}
  });
});

// ============ التشغيل ============
const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
  console.log(`✅ Ruya backend on http://localhost:${PORT}`);
  console.log(`   Google Client ID: ${GOOGLE_CLIENT_ID ? '✔ configured' : '✘ missing'}`);
});
