const express = require('express');
const http = require('http');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const https = require('https');
const cors = require('cors');
const { WebSocketServer } = require('ws');

const app = express();
const PORT = process.env.PORT || 3000;
const DB_FILE = process.env.DB_FILE
  ? path.resolve(process.env.DB_FILE)
  : (fs.existsSync('/data') ? '/data/db.json' : path.join(__dirname, 'db.json'));

function ensureDbDir() {
  const dir = path.dirname(DB_FILE);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
}

// الإعدادات المالية (مطابقة لواجهة التطبيق)
const RATES = {
  match: { femaleEarn: 110, maleCost: 40 },
  private: { femaleEarn: 200, maleCost: 90 }
};
const COINS_PER_USD = 1100;
const FREE_MATCHES_COUNT = 3;
const FREE_MATCH_SECONDS = 20;

const COIN_PACKAGES = [
  { id: 'pkg_1', baseCoins: 400, bonusCoins: 0, price: 4.00, offBadge: null, tagBadge: null },
  { id: 'pkg_2', baseCoins: 780, bonusCoins: 0, price: 6.00, offBadge: 'OFF 23%', tagBadge: null },
  { id: 'pkg_3', baseCoins: 1350, bonusCoins: 0, price: 10.00, offBadge: 'OFF 26%', tagBadge: 'Hot' },
  { id: 'pkg_4', baseCoins: 2400, bonusCoins: 0, price: 16.00, offBadge: 'OFF 33%', tagBadge: 'Best' },
  { id: 'pkg_5', baseCoins: 3320, bonusCoins: 0, price: 22.00, offBadge: 'OFF 34%', tagBadge: null },
  { id: 'pkg_6', baseCoins: 3950, bonusCoins: 0, price: 26.00, offBadge: 'OFF 35%', tagBadge: null },
  { id: 'pkg_7', baseCoins: 4720, bonusCoins: 0, price: 31.00, offBadge: 'OFF 36%', tagBadge: null },
  { id: 'pkg_8', baseCoins: 7950, bonusCoins: 0, price: 52.00, offBadge: 'OFF 37%', tagBadge: null }
];

app.use(cors());
app.use(express.json({ limit: '15mb' })); // يدعم رفع صور الملف الشخصي (Base64)

// خدمة Digital Asset Links الخاصة بـ TWA مع ترويسة JSON صريحة وبدون إعادة توجيه
app.use(
  '/.well-known',
  express.static(path.join(__dirname, '.well-known'), {
    setHeaders: (res, filePath) => {
      if (filePath.endsWith('assetlinks.json')) {
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
      }
    }
  })
);

app.use(express.static(__dirname));

// -------------------- قاعدة بيانات دائمة في ملف JSON --------------------
function loadDB() {
  ensureDbDir();
  if (!fs.existsSync(DB_FILE)) {
    const initial = { users: [], orders: [], withdrawals: [], sessions: {}, messages: [], posts: [] };
    fs.writeFileSync(DB_FILE, JSON.stringify(initial, null, 2), 'utf-8');
    return initial;
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(DB_FILE, 'utf-8'));
    if (!Array.isArray(parsed.users)) parsed.users = [];
    if (!Array.isArray(parsed.orders)) parsed.orders = [];
    if (!Array.isArray(parsed.withdrawals)) parsed.withdrawals = [];
    if (!parsed.sessions || typeof parsed.sessions !== 'object') parsed.sessions = {};
    if (!Array.isArray(parsed.messages)) parsed.messages = [];
    if (!Array.isArray(parsed.posts)) parsed.posts = [];
    return parsed;
  } catch {
    return { users: [], orders: [], withdrawals: [], sessions: {}, messages: [] };
  }
}

function saveDB(db) {
  ensureDbDir();
  const tmpFile = `${DB_FILE}.tmp`;
  fs.writeFileSync(tmpFile, JSON.stringify(db, null, 2), 'utf-8');
  fs.renameSync(tmpFile, DB_FILE);
}

function hashPassword(password) {
  return crypto.createHash('sha256').update(String(password) + '_ruya_salt').digest('hex');
}

function ensureSocialFields(u) {
  if (!u) return;
  if (!Array.isArray(u.followers)) u.followers = [];
  if (!Array.isArray(u.following)) u.following = [];
  if (!Array.isArray(u.friends)) u.friends = [];
  if (!Array.isArray(u.friendRequestsIncoming)) u.friendRequestsIncoming = [];
  if (!Array.isArray(u.friendRequestsOutgoing)) u.friendRequestsOutgoing = [];
}

function sanitizeUser(u) {
  if (!u) return null;
  ensureSocialFields(u);
  const { passwordHash, ...safe } = u;
  return {
    ...safe,
    followersCount: u.followers.length,
    followingCount: u.following.length,
    friendsCount: u.friends.length,
    incomingRequestsCount: u.friendRequestsIncoming.length
  };
}

function getUserByToken(req, db) {
  const auth = req.headers.authorization || '';
  const token = auth.startsWith('Bearer ') ? auth.slice(7).trim() : null;
  if (!token || !db.sessions[token]) return null;
  const email = db.sessions[token];
  return db.users.find(u => u.email === email) || null;
}

// -------------------- نقاط API: الحسابات والملف الشخصي --------------------
app.post('/api/auth/signup', (req, res) => {
  const { name, email, password, gender, avatarData, isVerified, ageConfirmed, faceMatched } = req.body || {};
  if (!name || !email || !password) {
    return res.status(400).json({ error: 'يرجى إدخال الاسم والبريد وكلمة المرور' });
  }
  const cleanEmail = String(email).trim().toLowerCase();
  const db = loadDB();
  if (db.users.some(u => u.email === cleanEmail)) {
    return res.status(409).json({ error: 'البريد مسجل مسبقاً' });
  }

  const userGender = gender === 'female' ? 'female' : 'male';
  if (userGender === 'female') {
    if (ageConfirmed !== true) {
      return res.status(400).json({ error: 'يجب تأكيد أن العمر لا يقل عن 18 عاماً' });
    }
    if (faceMatched !== true || isVerified !== true) {
      return res.status(400).json({ error: 'يجب إتمام بصمة الوجه ومطابقتها مع صورة البنت' });
    }
  }
  const newUser = {
    id: crypto.randomUUID(),
    name: String(name).trim(),
    email: cleanEmail,
    passwordHash: hashPassword(password),
    gender: userGender,
    avatarData: avatarData || null, // صورة الملف الشخصي للولد أو البنت
    isVerified: userGender === 'female' ? true : false,
    ageConfirmed: userGender === 'female' ? true : Boolean(ageConfirmed),
    faceMatched: userGender === 'female' ? true : false,
    country: 'العراق',
    flag: '🇮🇶',
    coins: 0,
    earningsCoins: 0,
    remainingSeconds: 20,
    weekCoins: 0,
    maxCoins: 0,
    planName: 'تجربة مجانية',
    freeMatchesLeft: userGender === 'male' ? FREE_MATCHES_COUNT : 0,
    freeMatchSecondsLeft: userGender === 'male' ? FREE_MATCH_SECONDS : 0,
    inviteClaimed: false,
    createdAt: new Date().toISOString()
  };

  db.users.push(newUser);
  let welcomeMessages = [];
  if (userGender === 'male') {
    welcomeMessages = generateWelcomeMessagesForMale(db, newUser);
  }
  const token = crypto.randomBytes(24).toString('hex');
  db.sessions[token] = newUser.email;
  saveDB(db);

  res.json({ token, user: sanitizeUser(newUser), welcomeMessages });
});

app.post('/api/auth/login', (req, res) => {
  const { email, password } = req.body || {};
  const cleanEmail = String(email || '').trim().toLowerCase();
  const db = loadDB();
  const found = db.users.find(u => u.email === cleanEmail && u.passwordHash === hashPassword(password));
  if (found && found.isBanned) return res.status(403).json({ error: 'هذا الحساب محظور من الإدارة' });
  if (!found) {
    return res.status(401).json({ error: 'البريد الإلكتروني أو كلمة المرور غير صحيحة' });
  }
  const token = crypto.randomBytes(24).toString('hex');
  db.sessions[token] = found.email;
  saveDB(db);
  res.json({ token, user: sanitizeUser(found) });
});

app.get('/api/auth/google/config', (_req, res) => {
  res.json({ clientId: process.env.GOOGLE_CLIENT_ID || '' });
});

function verifyGoogleIdToken(idToken) {
  return new Promise((resolve, reject) => {
    const url = `https://oauth2.googleapis.com/tokeninfo?id_token=${encodeURIComponent(idToken)}`;
    https.get(url, (resp) => {
      let raw = '';
      resp.on('data', (chunk) => { raw += chunk; });
      resp.on('end', () => {
        if (resp.statusCode !== 200) return reject(new Error('فشل التحقق من رمز Google'));
        try {
          const payload = JSON.parse(raw);
          const allowedAudiences = [
            process.env.GOOGLE_CLIENT_ID,
            ...(process.env.GOOGLE_ANDROID_CLIENT_IDS || '').split(',').map(s => s.trim())
          ].filter(Boolean);
          if (allowedAudiences.length && !allowedAudiences.includes(payload.aud)) {
            return reject(new Error('معرّف العميل (aud) غير مطابق لإعدادات الخادم'));
          }
          if (!payload.email || payload.email_verified !== 'true') {
            return reject(new Error('بريد Google غير موثق'));
          }
          resolve(payload);
        } catch {
          reject(new Error('تعذر قراءة استجابة Google'));
        }
      });
    }).on('error', () => reject(new Error('تعذر الاتصال بخدمة التحقق من Google')));
  });
}

app.post('/api/auth/google/native', async (req, res) => {
  try {
    const { idToken, gender, isVerified, ageConfirmed, faceMatched } = req.body || {};
    if (!idToken) return res.status(400).json({ error: 'idToken مطلوب' });
    const payload = await verifyGoogleIdToken(String(idToken).trim());
    const cleanEmail = String(payload.email).trim().toLowerCase();
    const db = loadDB();
    let user = db.users.find(u => u.email === cleanEmail);
    let isNew = false;
    if (user) {
      if (user.isBanned) return res.status(403).json({ error: 'هذا الحساب محظور من الإدارة' });
      user.googleId = user.googleId || payload.sub;
      user.authProvider = 'google_native';
      if (!user.avatarData && payload.picture) user.avatarData = payload.picture;
    } else {
      const userGender = gender === 'female' ? 'female' : 'male';
      if (userGender === 'female' && (ageConfirmed !== true || faceMatched !== true || isVerified !== true)) {
        return res.status(400).json({ error: 'يجب إكمال التوثيق الحي وتأكيد العمر 18+' });
      }
      isNew = true;
      user = {
        id: crypto.randomUUID(),
        name: String(payload.name || cleanEmail.split('@')[0]).trim(),
        email: cleanEmail,
        passwordHash: hashPassword(crypto.randomBytes(16).toString('hex')),
        authProvider: 'google_native',
        googleId: payload.sub,
        gender: userGender,
        avatarData: payload.picture || null,
        isVerified: userGender === 'female',
        ageConfirmed: userGender === 'female' ? true : Boolean(ageConfirmed),
        faceMatched: userGender === 'female' ? true : false,
        country: 'العراق',
        flag: '🇮🇶',
        coins: 0,
        earningsCoins: 0,
        remainingSeconds: 20,
        weekCoins: 0,
        maxCoins: 0,
        planName: 'تجربة مجانية',
        freeMatchesLeft: userGender === 'male' ? FREE_MATCHES_COUNT : 0,
        freeMatchSecondsLeft: userGender === 'male' ? FREE_MATCH_SECONDS : 0,
        inviteClaimed: false,
        createdAt: new Date().toISOString()
      };
      db.users.push(user);
      if (userGender === 'male') generateWelcomeMessagesForMale(db, user);
    }
    const token = crypto.randomBytes(24).toString('hex');
    db.sessions[token] = user.email;
    saveDB(db);
    res.json({ token, user: sanitizeUser(user), isNew });
  } catch (err) {
    res.status(401).json({ error: err.message || 'فشل تسجيل الدخول الأصلي عبر Google' });
  }
});

app.post('/api/auth/google', async (req, res) => {
  const { credential, name, avatarData, gender, isVerified, ageConfirmed, faceMatched } = req.body || {};
  let email, googleId;
  try {
    if (!process.env.GOOGLE_CLIENT_ID) throw new Error('GOOGLE_CLIENT_ID غير مضبوط');
    const payload = await verifyGoogleIdToken(String(credential || ''));
    email = payload.email;
    googleId = payload.sub;
  } catch (err) {
    return res.status(401).json({ error: err.message });
  }
  const cleanEmail = String(email || '').trim().toLowerCase();
  if (!cleanEmail || !cleanEmail.includes('@')) {
    return res.status(400).json({ error: 'بريد Google غير صالح' });
  }

  const db = loadDB();
  let user = db.users.find(u => u.email === cleanEmail);
  let isNew = false;

  if (user) {
    if (user.isBanned) return res.status(403).json({ error: 'هذا الحساب محظور من الإدارة' });
    if (!user.googleId && googleId) user.googleId = String(googleId);
    if (!user.avatarData && avatarData) user.avatarData = avatarData;
    user.authProvider = user.authProvider || 'google';
  } else {
    const userGender = gender === 'female' ? 'female' : 'male';
    if (userGender === 'female') {
      if (ageConfirmed !== true) {
        return res.status(400).json({ error: 'يجب تأكيد أن العمر لا يقل عن 18 عاماً' });
      }
      if (faceMatched !== true || isVerified !== true) {
        return res.status(400).json({ error: 'يجب إتمام بصمة الوجه ومطابقتها مع صورة البنت' });
      }
    }

    isNew = true;
    user = {
      id: crypto.randomUUID(),
      name: String(name || cleanEmail.split('@')[0]).trim(),
      email: cleanEmail,
      passwordHash: hashPassword(crypto.randomBytes(16).toString('hex')),
      authProvider: 'google',
      googleId: googleId ? String(googleId) : null,
      gender: userGender,
      avatarData: avatarData || null,
      isVerified: userGender === 'female' ? true : false,
      ageConfirmed: userGender === 'female' ? true : Boolean(ageConfirmed),
      faceMatched: userGender === 'female' ? true : false,
      country: 'العراق',
      flag: '🇮🇶',
      coins: 0,
      earningsCoins: 0,
      remainingSeconds: 20,
      weekCoins: 0,
      maxCoins: 0,
      planName: 'تجربة مجانية',
      freeMatchesLeft: userGender === 'male' ? FREE_MATCHES_COUNT : 0,
      freeMatchSecondsLeft: userGender === 'male' ? FREE_MATCH_SECONDS : 0,
      inviteClaimed: false,
      createdAt: new Date().toISOString()
    };
    db.users.push(user);
    if (userGender === 'male') {
      generateWelcomeMessagesForMale(db, user);
    }
  }

  const token = crypto.randomBytes(24).toString('hex');
  db.sessions[token] = user.email;
  saveDB(db);

  res.json({ token, user: sanitizeUser(user), isNew });
});

app.post('/api/auth/demo', (req, res) => {
  const gender = req.body?.gender === 'female' ? 'female' : 'male';
  const rnd = Math.floor(100 + Math.random() * 900);
  const db = loadDB();
  const newUser = {
    id: crypto.randomUUID(),
    name: gender === 'female' ? `مذيعة_${rnd}` : `مشترك_${rnd}`,
    email: `${gender}_${rnd}_${Date.now()}@live.app`,
    passwordHash: hashPassword('123'),
    gender,
    avatarData: null,
    isVerified: gender === 'female',
    country: 'العراق',
    flag: '🇮🇶',
    coins: gender === 'male' ? 500 : 0,
    earningsCoins: 0,
    remainingSeconds: gender === 'male' ? 20 : 9999,
    weekCoins: 0,
    maxCoins: 0,
    planName: gender === 'female' ? 'مقدمة برامج' : 'تجربة مجانية',
    freeMatchesLeft: gender === 'male' ? FREE_MATCHES_COUNT : 0,
    freeMatchSecondsLeft: gender === 'male' ? FREE_MATCH_SECONDS : 0,
    inviteClaimed: false,
    createdAt: new Date().toISOString()
  };
  db.users.push(newUser);
  const token = crypto.randomBytes(24).toString('hex');
  db.sessions[token] = newUser.email;
  saveDB(db);
  res.json({ token, user: sanitizeUser(newUser) });
});

app.get('/api/me', (req, res) => {
  const db = loadDB();
  const user = getUserByToken(req, db);
  if (!user) return res.status(401).json({ error: 'غير مصرح' });
  res.json({ user: sanitizeUser(user) });
});

app.post('/api/profile/update', (req, res) => {
  const db = loadDB();
  const user = getUserByToken(req, db);
  if (!user) return res.status(401).json({ error: 'غير مصرح' });

  const { name, avatarData } = req.body || {};
  if (name && String(name).trim().length >= 2) {
    user.name = String(name).trim();
  }
  if (avatarData !== undefined) {
    if (avatarData && !String(avatarData).startsWith('data:image/')) {
      return res.status(400).json({ error: 'صيغة الصورة غير مدعومة' });
    }
    user.avatarData = avatarData || null;
  }
  saveDB(db);
  res.json({ user: sanitizeUser(user), message: 'تم تحديث الملف الشخصي بنجاح' });
});

// -------------------- نقاط API: جلب المستخدمين الحقيقيين (عكس الجنس) --------------------
app.get('/api/rtc/config', (_req, res) => {
  const turnUser = process.env.TURN_USER || '000000002113117415';
  const turnPass = process.env.TURN_PASS || 'Kd74KJuD1SJiHHfA+y+Rev1du8';
  const iceServers = [
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:stun1.l.google.com:19302' },
    { urls: 'stun:stun2.l.google.com:19302' }
  ];
  if (process.env.TURN_URL) {
    const turnUrls = process.env.TURN_URL.split(',').map(s => s.trim()).filter(Boolean);
    if (turnUrls.length) {
      const turnEntry = { urls: turnUrls };
      if (turnUser) turnEntry.username = turnUser;
      if (turnPass) turnEntry.credential = turnPass;
      iceServers.push(turnEntry);
    }
  } else {
    iceServers.push(
      {
        urls: 'turn:free.expressturn.com:3478?transport=udp',
        username: turnUser,
        credential: turnPass
      },
      {
        urls: 'turn:free.expressturn.com:3478?transport=tcp',
        username: turnUser,
        credential: turnPass
      }
    );
  }
  res.json({ iceServers });
});

app.get('/api/users/directory', (req, res) => {
  const db = loadDB();
  const user = getUserByToken(req, db);
  if (!user) return res.status(401).json({ error: 'غير مصرح' });

  const targetGender = user.gender === 'male' ? 'female' : 'male';
  const users = (db.users || [])
    .filter(u => u.gender === targetGender && !u.isBanned && u.id !== user.id)
    .map(u => {
      const sockSet = userSockets.get(String(u.id));
      const isOnline = Boolean(sockSet && [...sockSet].some(c => c.readyState === 1));
      ensureSocialFields(user);
      ensureSocialFields(u);
      const uid = String(u.id);
      const isFollowing = user.following.includes(uid);
      let friendStatus = 'none';
      if (user.friends.includes(uid)) friendStatus = 'friends';
      else if (user.friendRequestsOutgoing.includes(uid)) friendStatus = 'sent';
      else if (user.friendRequestsIncoming.includes(uid)) friendStatus = 'incoming';

      return {
        id: u.id,
        name: u.name,
        gender: u.gender,
        avatarData: u.avatarData || null,
        isVerified: Boolean(u.isVerified),
        isOnline,
        country: u.country || 'العراق',
        flag: u.flag || '🇮🇶',
        createdAt: u.createdAt || new Date().toISOString(),
        followersCount: u.followers.length,
        followingCount: u.following.length,
        friendsCount: u.friends.length,
        isFollowing,
        friendStatus
      };
    });

  users.sort((a, b) => {
    if (a.isOnline !== b.isOnline) return a.isOnline ? -1 : 1;
    return new Date(b.createdAt) - new Date(a.createdAt);
  });
  res.json({ users, targetGender });
});

// -------------------- نقاط API: الباقات والدفع --------------------
app.get('/api/packages', (_req, res) => {
  res.json({ packages: COIN_PACKAGES, rates: RATES, coinsPerUsd: COINS_PER_USD });
});

app.post('/api/payments/create-order', (req, res) => {
  const db = loadDB();
  const user = getUserByToken(req, db);
  if (!user) return res.status(401).json({ error: 'غير مصرح' });

  const pkg = COIN_PACKAGES.find(p => p.id === req.body?.packageId);
  if (!pkg) return res.status(404).json({ error: 'الباقة غير موجودة' });

  const order = {
    orderId: 'ORD-' + crypto.randomBytes(6).toString('hex').toUpperCase(),
    userEmail: user.email,
    packageId: pkg.id,
    baseCoins: pkg.baseCoins,
    bonusCoins: pkg.bonusCoins,
    totalCoins: pkg.baseCoins + pkg.bonusCoins,
    amountUsd: pkg.price,
    method: req.body?.method || 'بطاقة بنكية',
    status: 'pending',
    createdAt: new Date().toISOString()
  };
  db.orders.push(order);
  saveDB(db);
  res.json({ order });
});

app.post('/api/payments/confirm', (req, res) => {
  const db = loadDB();
  const user = getUserByToken(req, db);
  if (!user) return res.status(401).json({ error: 'غير مصرح' });

  const { orderId } = req.body || {};
  const order = db.orders.find(o => o.orderId === orderId && o.userEmail === user.email);
  if (!order) return res.status(404).json({ error: 'الطلب غير موجود' });
  if (order.status === 'paid') {
    return res.json({ order, user: sanitizeUser(user), alreadyPaid: true });
  }

  order.status = 'paid';
  order.paidAt = new Date().toISOString();
  user.coins = (user.coins || 0) + order.totalCoins;
  user.remainingSeconds = (user.remainingSeconds || 0) + order.totalCoins;
  user.planName = `باقة ${order.baseCoins} عُملة`;
  saveDB(db);

  res.json({ order, user: sanitizeUser(user) });
});

app.post('/api/rewards/invite', (req, res) => {
  const db = loadDB();
  const user = getUserByToken(req, db);
  if (!user) return res.status(401).json({ error: 'غير مصرح' });
  if (user.inviteClaimed) {
    return res.status(400).json({ error: 'تم استلام المكافأة مسبقاً' });
  }
  user.inviteClaimed = true;
  if (user.gender === 'female') {
    user.earningsCoins = (user.earningsCoins || 0) + 110;
  } else {
    user.coins = (user.coins || 0) + 110;
    user.remainingSeconds = (user.remainingSeconds || 0) + 110;
  }
  saveDB(db);
  res.json({ user: sanitizeUser(user) });
});

// -------------------- نقاط API: مزامنة الرصيد والمكالمة --------------------
app.post('/api/call/sync', (req, res) => {
  const db = loadDB();
  const user = getUserByToken(req, db);
  if (!user) return res.status(401).json({ error: 'غير مصرح' });

  const { mode, secondsElapsed, paidSeconds, usedFreeMatch } = req.body || {};
  const callMode = mode === 'match' ? 'match' : 'private';
  const rate = RATES[callMode];
  const secs = Math.max(0, Math.min(3600, Number(secondsElapsed) || 0));
  const billableSecs = paidSeconds !== undefined
    ? Math.max(0, Math.min(3600, Number(paidSeconds) || 0))
    : secs;

  if (usedFreeMatch && user.gender === 'male' && (user.freeMatchesLeft || 0) > 0) {
    user.freeMatchesLeft = Math.max(0, (user.freeMatchesLeft || 0) - 1);
    user.freeMatchSecondsLeft = user.freeMatchesLeft > 0 ? FREE_MATCH_SECONDS : 0;
  }

  if (user.gender === 'female') {
    const exactEarned = (rate.femaleEarn / 60) * secs;
    const prevRem = Number(user.earningsRemainder) || 0;
    const totalWithRem = prevRem + exactEarned;
    const earned = Math.floor(totalWithRem);
    user.earningsRemainder = Number((totalWithRem - earned).toFixed(6));
    user.earningsCoins = (user.earningsCoins || 0) + earned;
    user.weekCoins = (user.weekCoins || 0) + earned;
    user.maxCoins = Math.max(user.maxCoins || 0, user.weekCoins);
  } else if (billableSecs > 0) {
    const cost = Math.ceil((rate.maleCost / 60) * billableSecs);
    user.coins = Math.max(0, (user.coins || 0) - cost);
    user.remainingSeconds = Math.max(0, (user.remainingSeconds || 0) - billableSecs);
  }
  saveDB(db);
  res.json({ user: sanitizeUser(user) });
});

// -------------------- نقاط API: طلبات السحب (USDT) --------------------
app.post('/api/withdraw/request', (req, res) => {
  const db = loadDB();
  const user = getUserByToken(req, db);
  if (!user) return res.status(401).json({ error: 'غير مصرح' });
  if (user.gender !== 'female') {
    return res.status(403).json({ error: 'السحب متاح فقط لحسابات الأنثى' });
  }

  const amount = Number(req.body?.amount) || 0;
  const walletAddress = String(req.body?.walletAddress || '').trim();
  const network = String(req.body?.network || 'TRC20').toUpperCase();

  if (amount < 12000) return res.status(400).json({ error: 'الحد الأدنى للسحب 12,000 حبة' });
  if ((user.earningsCoins || 0) < amount) return res.status(400).json({ error: 'رصيدك غير كافٍ' });
  if (!walletAddress || walletAddress.length < 10) {
    return res.status(400).json({ error: 'يرجى إدخال عنوان محفظة USDT صحيح' });
  }

  user.earningsCoins -= amount;
  const usdAmount = Number((amount / COINS_PER_USD).toFixed(2));
  const withdrawal = {
    id: 'WD-' + crypto.randomBytes(5).toString('hex').toUpperCase(),
    userEmail: user.email,
    amountCoins: amount,
    amountUsd: usdAmount,
    feePercent: 2,
    netUsd: Number((usdAmount * 0.98).toFixed(2)),
    walletAddress,
    network,
    status: 'pending_review',
    createdAt: new Date().toISOString()
  };
  db.withdrawals.push(withdrawal);
  saveDB(db);

  res.json({ withdrawal, user: sanitizeUser(user) });
});

// -------------------- خادم WebSocket --------------------
const server = http.createServer(app);
// -------------------- نقاط API: المتابعة والأصدقاء والإشعارات --------------------
function formatSocialUser(u, me) {
  ensureSocialFields(u);
  ensureSocialFields(me);
  const uid = String(u.id);
  const sockSet = userSockets.get(uid);
  const isOnline = Boolean(sockSet && [...sockSet].some(c => c.readyState === 1));
  let friendStatus = 'none';
  if (me.friends.includes(uid)) friendStatus = 'friends';
  else if (me.friendRequestsOutgoing.includes(uid)) friendStatus = 'sent';
  else if (me.friendRequestsIncoming.includes(uid)) friendStatus = 'incoming';

  return {
    id: u.id,
    name: u.name,
    gender: u.gender,
    avatarData: u.avatarData || null,
    isVerified: Boolean(u.isVerified),
    isOnline,
    country: u.country || 'العراق',
    flag: u.flag || '🇮🇶',
    isFollowing: me.following.includes(uid),
    friendStatus
  };
}

app.post('/api/social/follow', (req, res) => {
  const db = loadDB();
  const me = getUserByToken(req, db);
  if (!me) return res.status(401).json({ error: 'غير مصرح' });
  const targetId = String((req.body || {}).targetUserId || '');
  const target = db.users.find(u => String(u.id) === targetId);
  if (!target || String(target.id) === String(me.id)) {
    return res.status(400).json({ error: 'مستخدم غير صالح' });
  }
  ensureSocialFields(me);
  ensureSocialFields(target);

  const already = me.following.includes(targetId);
  if (already) {
    me.following = me.following.filter(id => id !== targetId);
    target.followers = target.followers.filter(id => id !== String(me.id));
  } else {
    me.following.push(targetId);
    if (!target.followers.includes(String(me.id))) target.followers.push(String(me.id));
    sendToUser(target.id, {
      type: 'social-notification',
      kind: 'follow',
      fromUser: { id: me.id, name: me.name, avatarData: me.avatarData || null },
      text: `${me.name} بدأ بمتابعتك الآن`
    });
  }
  saveDB(db);
  res.json({
    isFollowing: !already,
    followersCount: target.followers.length,
    me: sanitizeUser(me)
  });
});

app.post('/api/social/friend-request', (req, res) => {
  const db = loadDB();
  const me = getUserByToken(req, db);
  if (!me) return res.status(401).json({ error: 'غير مصرح' });
  const targetId = String((req.body || {}).targetUserId || '');
  const target = db.users.find(u => String(u.id) === targetId);
  if (!target || String(target.id) === String(me.id)) {
    return res.status(400).json({ error: 'مستخدم غير صالح' });
  }
  ensureSocialFields(me);
  ensureSocialFields(target);

  const myId = String(me.id);
  let status = 'none';

  if (me.friends.includes(targetId)) {
    status = 'friends';
  } else if (me.friendRequestsOutgoing.includes(targetId)) {
    me.friendRequestsOutgoing = me.friendRequestsOutgoing.filter(id => id !== targetId);
    target.friendRequestsIncoming = target.friendRequestsIncoming.filter(id => id !== myId);
    status = 'none';
  } else if (me.friendRequestsIncoming.includes(targetId)) {
    me.friendRequestsIncoming = me.friendRequestsIncoming.filter(id => id !== targetId);
    target.friendRequestsOutgoing = target.friendRequestsOutgoing.filter(id => id !== myId);
    if (!me.friends.includes(targetId)) me.friends.push(targetId);
    if (!target.friends.includes(myId)) target.friends.push(myId);
    status = 'friends';
    sendToUser(target.id, {
      type: 'social-notification',
      kind: 'friend-accept',
      fromUser: { id: me.id, name: me.name, avatarData: me.avatarData || null },
      text: `${me.name} قبل طلب الصداقة! أصبحتما أصدقاء`
    });
  } else {
    me.friendRequestsOutgoing.push(targetId);
    if (!target.friendRequestsIncoming.includes(myId)) target.friendRequestsIncoming.push(myId);
    status = 'sent';
    sendToUser(target.id, {
      type: 'social-notification',
      kind: 'friend-request',
      fromUser: { id: me.id, name: me.name, avatarData: me.avatarData || null },
      text: `${me.name} أرسل لك طلب صداقة`
    });
  }

  saveDB(db);
  res.json({ friendStatus: status, me: sanitizeUser(me) });
});

app.post('/api/social/friend-respond', (req, res) => {
  const db = loadDB();
  const me = getUserByToken(req, db);
  if (!me) return res.status(401).json({ error: 'غير مصرح' });
  const { targetUserId, action } = req.body || {};
  const targetId = String(targetUserId || '');
  const target = db.users.find(u => String(u.id) === targetId);
  if (!target) return res.status(404).json({ error: 'المستخدم غير موجود' });

  ensureSocialFields(me);
  ensureSocialFields(target);
  const myId = String(me.id);

  me.friendRequestsIncoming = me.friendRequestsIncoming.filter(id => id !== targetId);
  target.friendRequestsOutgoing = target.friendRequestsOutgoing.filter(id => id !== myId);

  if (action === 'accept') {
    if (!me.friends.includes(targetId)) me.friends.push(targetId);
    if (!target.friends.includes(myId)) target.friends.push(myId);
    sendToUser(target.id, {
      type: 'social-notification',
      kind: 'friend-accept',
      fromUser: { id: me.id, name: me.name, avatarData: me.avatarData || null },
      text: `${me.name} قبل طلب الصداقة!`
    });
  }

  saveDB(db);
  res.json({ ok: true, me: sanitizeUser(me) });
});

app.post('/api/social/unfriend', (req, res) => {
  const db = loadDB();
  const me = getUserByToken(req, db);
  if (!me) return res.status(401).json({ error: 'غير مصرح' });
  const targetId = String((req.body || {}).targetUserId || '');
  const target = db.users.find(u => String(u.id) === targetId);
  ensureSocialFields(me);
  me.friends = me.friends.filter(id => id !== targetId);
  if (target) {
    ensureSocialFields(target);
    target.friends = target.friends.filter(id => id !== String(me.id));
  }
  saveDB(db);
  res.json({ ok: true, friendStatus: 'none', me: sanitizeUser(me) });
});

app.get('/api/social/lists', (req, res) => {
  const db = loadDB();
  const me = getUserByToken(req, db);
  if (!me) return res.status(401).json({ error: 'غير مصرح' });
  ensureSocialFields(me);
  const byIds = (ids) => (ids || [])
    .map(id => db.users.find(u => String(u.id) === String(id)))
    .filter(Boolean)
    .map(u => formatSocialUser(u, me));

  res.json({
    followers: byIds(me.followers),
    following: byIds(me.following),
    friends: byIds(me.friends),
    requests: byIds(me.friendRequestsIncoming)
  });
});

const wss = new WebSocketServer({ server, path: '/ws' });
const userSockets = new Map();
const rooms = new Map();

function sendToUser(targetUserId, payload) {
  const set = userSockets.get(String(targetUserId));
  if (!set) return false;
  let delivered = false;
  set.forEach(client => {
    if (client.readyState === 1) {
      client.send(JSON.stringify(payload));
      delivered = true;
    }
  });
  return delivered;
}

function broadcastPresence(userId, isOnline) {
  const payload = JSON.stringify({
    type: 'presence-update',
    userId: String(userId),
    isOnline: Boolean(isOnline)
  });
  userSockets.forEach((set, uid) => {
    if (String(uid) === String(userId)) return;
    set.forEach(client => {
      if (client.readyState === 1) client.send(payload);
    });
  });
}

function isUserOnline(userId) {
  const sockSet = userSockets.get(String(userId));
  return Boolean(sockSet && [...sockSet].some(c => c.readyState === 1));
}

wss.on('connection', (ws) => {
  let currentUserId = null;
  let currentRoom = null;

  ws.on('message', (raw) => {
    let msg;
    try { msg = JSON.parse(raw.toString()); } catch { return; }

    if (msg.type === 'ping') {
      if (ws.readyState === 1) ws.send(JSON.stringify({ type: 'pong' }));
      return;
    }

    if (msg.type === 'register' && msg.userId) {
      currentUserId = String(msg.userId);
      if (!userSockets.has(currentUserId)) userSockets.set(currentUserId, new Set());
      userSockets.get(currentUserId).add(ws);
      if (ws.readyState === 1) {
        ws.send(JSON.stringify({ type: 'registered', userId: currentUserId }));
      }
      broadcastPresence(currentUserId, true);
      return;
    }

    if (msg.type === 'call-invite' && msg.toUserId) {
      const delivered = sendToUser(msg.toUserId, {
        type: 'incoming-call',
        roomId: String(msg.roomId || ''),
        mode: msg.mode || 'private',
        caller: Object.assign({}, msg.caller || {}, currentUserId ? { id: currentUserId } : {})
      });
      if (!delivered && currentUserId) {
        let missedMsg = null;
        try {
          const db = loadDB();
          const callerUser = (db.users || []).find(u => String(u.id) === String(currentUserId));
          const calleeUser = (db.users || []).find(u => String(u.id) === String(msg.toUserId));
          if (callerUser && calleeUser) {
            db.messages = db.messages || [];
            missedMsg = {
              id: 'MISS-' + crypto.randomBytes(5).toString('hex').toUpperCase(),
              threadId: String(calleeUser.id),
              senderId: String(callerUser.id),
              senderEmail: callerUser.email,
              senderName: callerUser.name,
              senderAvatar: callerUser.avatarData || null,
              senderVerified: Boolean(callerUser.isVerified),
              recipientId: String(calleeUser.id),
              recipientEmail: calleeUser.email,
              recipientName: calleeUser.name,
              text: 'مكالمة فيديو فائتة',
              isMissedCall: true,
              callMode: msg.mode || 'private',
              unread: true,
              createdAt: new Date().toISOString()
            };
            db.messages.push(missedMsg);
            saveDB(db);
          }
        } catch (e) {}
        sendToUser(currentUserId, {
          type: 'call-offline',
          toUserId: String(msg.toUserId),
          roomId: String(msg.roomId || ''),
          missedCallMessage: missedMsg
        });
      }
      return;
    }

    if (msg.type === 'call-accept' && msg.toUserId) {
      sendToUser(msg.toUserId, {
        type: 'call-accepted',
        roomId: String(msg.roomId || ''),
        fromUserId: currentUserId
      });
      return;
    }

    if (msg.type === 'call-reject' && msg.toUserId) {
      sendToUser(msg.toUserId, {
        type: 'call-rejected',
        roomId: String(msg.roomId || ''),
        fromUserId: currentUserId
      });
      return;
    }

    if (msg.type === 'call-end' && msg.toUserId) {
      sendToUser(msg.toUserId, {
        type: 'call-ended',
        roomId: String(msg.roomId || ''),
        fromUserId: currentUserId
      });
      return;
    }

    if (msg.type === 'join' && msg.roomId) {
      currentRoom = String(msg.roomId);
      if (!rooms.has(currentRoom)) rooms.set(currentRoom, new Set());
      const peers = rooms.get(currentRoom);
      peers.add(ws);
      peers.forEach(client => {
        if (client !== ws && client.readyState === 1) {
          client.send(JSON.stringify({ type: 'peer-joined', roomId: currentRoom }));
        }
      });
      return;
    }

    if (msg.type === 'gift-sent' && msg.toUserId && msg.gift) {
      const db = loadDB();
      const sender = (db.users || []).find(u => String(u.id) === String(currentUserId));
      const recipient = (db.users || []).find(u => String(u.id) === String(msg.toUserId));
      const gCoins = Math.max(0, Math.floor(Number(msg.gift.coins) || 0));
      let senderSafe = null;
      if (sender && gCoins > 0) {
        if (sender.gender !== 'female') {
          sender.coins = Math.max(0, (Number(sender.coins) || 0) - gCoins);
        }
        if (recipient && recipient.gender === 'female') {
          recipient.earningsCoins = (Number(recipient.earningsCoins) || 0) + gCoins;
          recipient.weekCoins = (Number(recipient.weekCoins) || 0) + gCoins;
          recipient.maxCoins = Math.max(Number(recipient.maxCoins) || 0, Number(recipient.weekCoins) || 0);
        }
        saveDB(db);
        senderSafe = sanitizeUser(sender);
      }
      sendToUser(msg.toUserId, {
        type: 'gift-received',
        roomId: String(msg.roomId || ''),
        fromUserId: currentUserId,
        senderName: sender ? sender.name : 'مستخدم',
        gift: msg.gift,
        recipientBalance: recipient && recipient.gender === 'female' ? {
          earningsCoins: recipient.earningsCoins || 0,
          weekCoins: recipient.weekCoins || 0,
          maxCoins: recipient.maxCoins || 0
        } : null
      });
      if (senderSafe && currentUserId) {
        sendToUser(currentUserId, { type: 'balance-updated', user: senderSafe });
      }
      return;
    }

    if (msg.type === 'chat-typing' && msg.toUserId) {
      sendToUser(msg.toUserId, {
        type: 'chat-typing',
        fromUserId: currentUserId,
        typing: Boolean(msg.typing)
      });
      return;
    }

    if (msg.type === 'signal' && msg.toUserId) {
      sendToUser(msg.toUserId, {
        type: 'signal',
        roomId: String(msg.roomId || ''),
        fromUserId: currentUserId,
        data: msg.data
      });
      return;
    }

    if (currentRoom && rooms.has(currentRoom)) {
      const peers = rooms.get(currentRoom);
      peers.forEach(client => {
        if (client !== ws && client.readyState === 1) {
          client.send(JSON.stringify(msg));
        }
      });
    }
  });

  ws.on('close', () => {
    if (currentUserId && userSockets.has(currentUserId)) {
      const set = userSockets.get(currentUserId);
      set.delete(ws);
      if (set.size === 0) {
        userSockets.delete(currentUserId);
        broadcastPresence(currentUserId, false);
      }
    }
    if (currentRoom && rooms.has(currentRoom)) {
      const peers = rooms.get(currentRoom);
      peers.delete(ws);
      peers.forEach(client => {
        if (client.readyState === 1) {
          client.send(JSON.stringify({ type: 'peer-left' }));
        }
      });
      if (peers.size === 0) rooms.delete(currentRoom);
    }
  });
});


// -------------------- نقاط API: إرسال الهدايا أثناء المكالمة أو الدردشة --------------------
app.post('/api/gifts/send', (req, res) => {
  const db = loadDB();
  const user = getUserByToken(req, db);
  if (!user) return res.status(401).json({ error: 'غير مصرح' });

  const { recipientId, recipientEmail, roomId, gift } = req.body || {};
  const gCoins = Math.max(0, Math.floor(Number(gift && gift.coins) || 0));
  if (!gift || gCoins <= 0) {
    return res.status(400).json({ error: 'بيانات الهدية غير صالحة' });
  }

  const targetKey = String(recipientId || recipientEmail || '').trim();
  const recipient = (db.users || []).find(u =>
    String(u.id) === targetKey ||
    (recipientEmail && String(u.email).toLowerCase() === String(recipientEmail).toLowerCase())
  );

  if (user.gender !== 'female') {
    if ((Number(user.coins) || 0) < gCoins) {
      return res.status(400).json({ error: 'رصيد الكوينات غير كافٍ' });
    }
    user.coins = Math.max(0, (Number(user.coins) || 0) - gCoins);
  }

  if (recipient && recipient.gender === 'female') {
    recipient.earningsCoins = (Number(recipient.earningsCoins) || 0) + gCoins;
    recipient.weekCoins = (Number(recipient.weekCoins) || 0) + gCoins;
    recipient.maxCoins = Math.max(Number(recipient.maxCoins) || 0, Number(recipient.weekCoins) || 0);
  }

  const giftPayload = {
    id: gift.id || 'gift',
    name: gift.name || 'هدية',
    emoji: gift.emoji || '🎁',
    coins: gCoins
  };

  db.messages = db.messages || [];
  const msg = {
    id: 'GIFT-' + crypto.randomBytes(5).toString('hex').toUpperCase(),
    threadId: recipient ? String(recipient.id) : targetKey,
    senderId: String(user.id),
    senderEmail: user.email,
    senderName: user.name,
    senderAvatar: user.avatarData || null,
    senderVerified: Boolean(user.isVerified),
    recipientId: recipient ? String(recipient.id) : targetKey,
    recipientEmail: recipient ? recipient.email : (recipientEmail || targetKey),
    recipientName: recipient ? recipient.name : 'مستخدم',
    text: `أرسل هدية ${giftPayload.emoji} ${giftPayload.name} (${gCoins} 🪙)`,
    gift: giftPayload,
    unread: true,
    createdAt: new Date().toISOString()
  };
  db.messages.push(msg);
  saveDB(db);

  if (recipient) {
    sendToUser(String(recipient.id), {
      type: 'gift-received',
      roomId: String(roomId || ''),
      fromUserId: String(user.id),
      senderName: user.name,
      gift: giftPayload,
      message: msg,
      recipientBalance: recipient.gender === 'female' ? {
        earningsCoins: recipient.earningsCoins || 0,
        weekCoins: recipient.weekCoins || 0,
        maxCoins: recipient.maxCoins || 0
      } : null
    });
  }

  res.json({
    ok: true,
    gift: giftPayload,
    message: msg,
    user: sanitizeUser(user),
    recipientBalance: recipient && recipient.gender === 'female' ? {
      earningsCoins: recipient.earningsCoins || 0,
      weekCoins: recipient.weekCoins || 0,
      maxCoins: recipient.maxCoins || 0
    } : null
  });
});

// -------------------- نقاط API: الرسائل --------------------
const WELCOME_GREETINGS = [
  'أهلاً بك! نورت التطبيق ✨',
  'مرحباً، كيف حالك اليوم؟',
  'هلا بيك، تحب نحكي؟',
  'أهلاً وسهلاً! يسعدني تواصلك'
];

function generateWelcomeMessagesForMale(db, maleUser) {
  const femaleUsers = (db.users || []).filter(
    u => u.gender === 'female' && !u.isBanned && u.email !== maleUser.email
  );
  if (!femaleUsers.length) return [];

  const created = [];
  femaleUsers.slice(0, 8).forEach((girl, idx) => {
    const text = WELCOME_GREETINGS[idx % WELCOME_GREETINGS.length];
    const msg = {
      id: 'MSG-' + crypto.randomBytes(5).toString('hex').toUpperCase(),
      recipientEmail: maleUser.email,
      senderId: girl.id,
      senderEmail: girl.email,
      senderName: girl.name,
      senderAvatar: girl.avatarData || null,
      senderVerified: !!girl.isVerified,
      text,
      isWelcome: true,
      unread: true,
      createdAt: new Date(Date.now() + idx * 1000).toISOString()
    };
    created.push(msg);
  });

  db.messages = db.messages || [];
  db.messages.push(...created);
  return created;
}

app.get('/api/messages', (req, res) => {
  const db = loadDB();
  const user = getUserByToken(req, db);
  if (!user) return res.status(401).json({ error: 'غير مصرح' });

  const myId = String(user.id || '');
  const myEmail = String(user.email || '').toLowerCase();
  const allMsgs = db.messages || [];

  // Two-way filter: messages sent TO me or BY me
  const relevant = allMsgs.filter(m => {
    const rId = String(m.recipientId || '');
    const rEmail = String(m.recipientEmail || '').toLowerCase();
    const sId = String(m.senderId || '');
    const sEmail = String(m.senderEmail || '').toLowerCase();
    return (rId && rId === myId) || (rEmail && rEmail === myEmail) ||
           (sId && sId === myId) || (sEmail && sEmail === myEmail);
  });

  // Group into conversation threads by the OTHER participant
  const threadMap = new Map();
  relevant.forEach(m => {
    const sId = String(m.senderId || '');
    const sEmail = String(m.senderEmail || '').toLowerCase();
    const isFromMe = (sId && sId === myId) || (sEmail && sEmail === myEmail);
    const otherId = isFromMe ? String(m.recipientId || m.threadId || '') : String(m.senderId || m.senderEmail || '');
    const otherEmail = isFromMe ? String(m.recipientEmail || '').toLowerCase() : String(m.senderEmail || '').toLowerCase();
    const key = otherId || otherEmail || 'support';

    if (!threadMap.has(key)) {
      const otherUser = (db.users || []).find(u =>
        (otherId && String(u.id) === otherId) ||
        (otherEmail && String(u.email).toLowerCase() === otherEmail)
      );
      threadMap.set(key, {
        id: otherUser ? String(otherUser.id) : key,
        partnerId: otherUser ? String(otherUser.id) : key,
        partnerEmail: otherUser ? otherUser.email : (otherEmail || key),
        partnerName: otherUser ? otherUser.name : (isFromMe ? (m.recipientName || 'مستخدم') : (m.senderName || 'مستخدم')),
        partnerAvatar: otherUser ? (otherUser.avatarData || null) : (isFromMe ? null : (m.senderAvatar || null)),
        partnerGender: otherUser ? otherUser.gender : null,
        partnerVerified: otherUser ? Boolean(otherUser.isVerified) : Boolean(m.senderVerified),
        partnerOnline: otherUser ? isUserOnline(otherUser.id) : false,
        unread: 0,
        lastTime: m.createdAt || new Date().toISOString(),
        lastText: m.text || '',
        messages: []
      });
    }
    const th = threadMap.get(key);
    th.messages.push({
      id: m.id,
      from: isFromMe ? 'user' : 'other',
      senderId: m.senderId,
      senderName: m.senderName,
      text: m.text,
      imageData: m.imageData || null,
      gift: m.gift || null,
      isMissedCall: Boolean(m.isMissedCall),
      createdAt: m.createdAt,
      unread: Boolean(m.unread)
    });
    if (!isFromMe && m.unread) th.unread += 1;
    if (!th.lastTime || new Date(m.createdAt) >= new Date(th.lastTime)) {
      th.lastTime = m.createdAt;
      th.lastText = m.text;
    }
  });

  // Sort messages inside each thread chronologically, and threads by latest activity
  const threads = Array.from(threadMap.values()).map(th => {
    th.messages.sort((a, b) => new Date(a.createdAt || 0) - new Date(b.createdAt || 0));
    return th;
  }).sort((a, b) => new Date(b.lastTime || 0) - new Date(a.lastTime || 0));

  res.json({
    messages: relevant.sort((a, b) => new Date(a.createdAt || 0) - new Date(b.createdAt || 0)),
    threads,
    user: sanitizeUser(user)
  });
});

app.post('/api/messages/send', (req, res) => {
  const db = loadDB();
  const user = getUserByToken(req, db);
  if (!user) return res.status(401).json({ error: 'غير مصرح' });

  const { threadId, recipientId, recipientEmail, text, imageData, giftId, giftName, giftEmoji, giftCoins } = req.body || {};
  const cleanImage = (typeof imageData === 'string' && imageData.startsWith('data:image/')) ? imageData : null;
  const cleanText = String(text || (cleanImage ? '[صورة]' : '')).trim();
  const targetKey = String(recipientId || threadId || recipientEmail || '').trim();
  if (!cleanText && !cleanImage) return res.status(400).json({ error: 'النص أو الصورة مطلوبة' });

  // Find recipient user in DB by id or email
  const recipient = (db.users || []).find(u =>
    String(u.id) === targetKey ||
    String(u.email).toLowerCase() === targetKey.toLowerCase() ||
    (recipientEmail && String(u.email).toLowerCase() === String(recipientEmail).toLowerCase())
  );

  // Handle gift coin deduction from sender & EXACT value crediting to female recipient
  const gCoins = Math.max(0, Math.floor(Number(giftCoins) || 0));
  let giftObj = null;
  if (gCoins > 0) {
    if (user.gender !== 'female') {
      if ((Number(user.coins) || 0) < gCoins) {
        return res.status(400).json({ error: 'رصيد الكوينات غير كافٍ' });
      }
      user.coins = Math.max(0, (Number(user.coins) || 0) - gCoins);
    }
    if (recipient && recipient.gender === 'female') {
      recipient.earningsCoins = (Number(recipient.earningsCoins) || 0) + gCoins;
      recipient.weekCoins = (Number(recipient.weekCoins) || 0) + gCoins;
      recipient.maxCoins = Math.max(Number(recipient.maxCoins) || 0, Number(recipient.weekCoins) || 0);
    }
    giftObj = {
      id: giftId || 'gift',
      name: giftName || 'هدية',
      emoji: giftEmoji || '🎁',
      coins: gCoins
    };
  }

  db.messages = db.messages || [];
  const msg = {
    id: 'MSG-' + crypto.randomBytes(5).toString('hex').toUpperCase(),
    threadId: recipient ? String(recipient.id) : targetKey,
    senderId: String(user.id),
    senderEmail: user.email,
    senderName: user.name,
    senderAvatar: user.avatarData || null,
    senderVerified: Boolean(user.isVerified),
    recipientId: recipient ? String(recipient.id) : targetKey,
    recipientEmail: recipient ? recipient.email : (recipientEmail || targetKey),
    recipientName: recipient ? recipient.name : 'مستخدم',
    text: cleanText,
    imageData: cleanImage,
    gift: giftObj,
    unread: true,
    createdAt: new Date().toISOString()
  };
  db.messages.push(msg);
  saveDB(db);

  // Real-time WebSocket push to recipient if online using sendToUser (userSockets)
  try {
    if (recipient && typeof sendToUser === 'function') {
      sendToUser(String(recipient.id), {
        type: 'new-message',
        message: msg,
        recipientBalance: recipient.gender === 'female' ? {
          earningsCoins: recipient.earningsCoins || 0,
          weekCoins: recipient.weekCoins || 0,
          maxCoins: recipient.maxCoins || 0
        } : null
      });
    }
  } catch (e) {}

  res.json({
    ok: true,
    message: msg,
    user: sanitizeUser(user)
  });
});

app.post('/api/messages/read', (req, res) => {
  const db = loadDB();
  const user = getUserByToken(req, db);
  if (!user) return res.status(401).json({ error: 'غير مصرح' });

  const { messageId, partnerId, threadId } = req.body || {};
  const myId = String(user.id || '');
  const myEmail = String(user.email || '').toLowerCase();
  const targetPartner = String(partnerId || threadId || '').trim();

  db.messages = db.messages || [];
  db.messages.forEach(m => {
    const isToMe = String(m.recipientId || '') === myId || String(m.recipientEmail || '').toLowerCase() === myEmail;
    if (!isToMe) return;
    if (messageId && m.id === messageId) m.unread = false;
    else if (targetPartner && (String(m.senderId || '') === targetPartner || String(m.senderEmail || '').toLowerCase() === targetPartner.toLowerCase())) {
      m.unread = false;
    } else if (!messageId && !targetPartner) {
      m.unread = false;
    }
  });
  saveDB(db);
  if (targetPartner) {
    sendToUser(targetPartner, {
      type: 'messages-read',
      byUserId: myId,
      readAt: new Date().toISOString()
    });
  }
  res.json({ ok: true });
});

// -------------------- لوحة الإدارة --------------------
const ADMIN_USER = process.env.ADMIN_USER || 'admin';
const ADMIN_PASS = process.env.ADMIN_PASS || 'ruya123';
const adminSessions = new Set();

function requireAdmin(req, res, next) {
  const auth = req.headers.authorization || '';
  const token = auth.startsWith('Bearer ') ? auth.slice(7).trim() : null;
  if (!token || !adminSessions.has(token)) {
    return res.status(401).json({ error: 'غير مصرح بالدخول إلى لوحة الإدارة' });
  }
  next();
}

app.get('/admin', (_req, res) => {
  res.sendFile(path.join(__dirname, 'admin.html'));
});

app.post('/api/admin/login', (req, res) => {
  const { username, password } = req.body || {};
  if (String(username || '').trim() !== ADMIN_USER || String(password || '') !== ADMIN_PASS) {
    return res.status(401).json({ error: 'اسم المستخدم أو كلمة المرور الخاصة بالإدارة غير صحيحة' });
  }
  const token = crypto.randomBytes(24).toString('hex');
  adminSessions.add(token);
  res.json({ token });
});

app.get('/api/admin/overview', requireAdmin, (_req, res) => {
  const db = loadDB();
  res.json({
    users: (db.users || []).map(sanitizeUser),
    withdrawals: db.withdrawals || [],
    orders: db.orders || []
  });
});

app.post('/api/admin/users/update', requireAdmin, (req, res) => {
  const { userId, isVerified, isBanned } = req.body || {};
  const db = loadDB();
  const user = (db.users || []).find(u => u.id === userId);
  if (!user) return res.status(404).json({ error: 'المستخدم غير موجود' });
  if (typeof isVerified === 'boolean') user.isVerified = isVerified;
  if (typeof isBanned === 'boolean') user.isBanned = isBanned;
  saveDB(db);
  res.json({ user: sanitizeUser(user) });
});

app.post('/api/admin/withdrawals/decision', requireAdmin, (req, res) => {
  const { withdrawalId, decision } = req.body || {};
  if (!['approved', 'rejected'].includes(decision)) {
    return res.status(400).json({ error: 'قرار غير صالح' });
  }
  const db = loadDB();
  const w = (db.withdrawals || []).find(item => item.id === withdrawalId);
  if (!w) return res.status(404).json({ error: 'طلب السحب غير موجود' });
  if (w.status !== 'pending_review') {
    return res.status(400).json({ error: 'تمت معالجة هذا الطلب مسبقاً' });
  }
  w.status = decision;
  w.decidedAt = new Date().toISOString();
  if (decision === 'rejected') {
    const user = (db.users || []).find(u => u.email === w.userEmail);
    if (user) {
      user.earningsCoins = (user.earningsCoins || 0) + Number(w.amountCoins || 0);
    }
  }
  saveDB(db);
  res.json({ withdrawal: w });
});


// ==================== Ruya v16 Safety, Ledger, Backup & FCM ====================
function requireAuth(req, res, next) {
  const db = loadDB();
  const user = getUserByToken(req, db);
  if (!user) return res.status(401).json({ error: 'غير مصرح' });
  req.user = user;
  req.db = db;
  next();
}


function recordLedgerEntry(db, userId, entry) {
  db.ledger = db.ledger || [];
  db.ledger.unshift({
    id: 'led_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6),
    userId: String(userId),
    type: entry.type || 'info',
    title: entry.title || 'عملية',
    coins: Number(entry.coins || 0),
    status: entry.status || 'completed',
    createdAt: new Date().toISOString()
  });
  if (db.ledger.length > 5000) db.ledger = db.ledger.slice(0, 5000);
}

app.get('/api/safety/state', requireAuth, (req, res) => {
  const db = loadDB();
  const me = (db.users || []).find(u => u.id === req.user.id);
  const blockedIds = Array.isArray(me && me.blockedUsers) ? me.blockedUsers.map(String) : [];
  const blockedUsers = (db.users || [])
    .filter(u => blockedIds.includes(String(u.id)))
    .map(u => ({ id: u.id, name: u.name, gender: u.gender, avatarData: u.avatarData || null }));
  res.json({ blockedIds, blockedUsers });
});

app.post('/api/safety/block', requireAuth, (req, res) => {
  const { targetUserId, reason, unblock } = req.body || {};
  if (!targetUserId) return res.status(400).json({ error: 'معرف المستخدم مطلوب' });
  const db = loadDB();
  const me = (db.users || []).find(u => u.id === req.user.id);
  if (!me) return res.status(404).json({ error: 'المستخدم غير موجود' });
  me.blockedUsers = Array.isArray(me.blockedUsers) ? me.blockedUsers.map(String) : [];
  const tid = String(targetUserId);
  if (unblock) {
    me.blockedUsers = me.blockedUsers.filter(id => id !== tid);
  } else {
    if (!me.blockedUsers.includes(tid)) me.blockedUsers.push(tid);
    db.reports = db.reports || [];
    db.reports.unshift({
      id: 'rep_' + Date.now(),
      reporterId: String(me.id),
      targetUserId: tid,
      reason: String(reason || 'حظر المستخدم').slice(0, 300),
      createdAt: new Date().toISOString()
    });
  }
  saveDB(db);
  res.json({ ok: true, blockedIds: me.blockedUsers });
});

app.post('/api/safety/report', requireAuth, (req, res) => {
  const { targetUserId, reason, blockAlso } = req.body || {};
  if (!targetUserId) return res.status(400).json({ error: 'معرف المستخدم مطلوب' });
  const db = loadDB();
  const me = (db.users || []).find(u => u.id === req.user.id);
  if (!me) return res.status(404).json({ error: 'المستخدم غير موجود' });
  const tid = String(targetUserId);
  db.reports = db.reports || [];
  db.reports.unshift({
    id: 'rep_' + Date.now(),
    reporterId: String(me.id),
    targetUserId: tid,
    reason: String(reason || 'بلاغ إساءة').slice(0, 300),
    createdAt: new Date().toISOString()
  });
  if (blockAlso) {
    me.blockedUsers = Array.isArray(me.blockedUsers) ? me.blockedUsers.map(String) : [];
    if (!me.blockedUsers.includes(tid)) me.blockedUsers.push(tid);
  }
  saveDB(db);
  res.json({ ok: true, blockedIds: me.blockedUsers || [] });
});

app.get('/api/ledger', requireAuth, (req, res) => {
  const db = loadDB();
  const uid = String(req.user.id);
  const items = (db.ledger || []).filter(item => String(item.userId) === uid).slice(0, 80);
  res.json({ items });
});

app.post('/api/device/fcm-token', requireAuth, (req, res) => {
  const { fcmToken, platform } = req.body || {};
  if (!fcmToken) return res.status(400).json({ error: 'FCM token مطلوب' });
  const db = loadDB();
  const me = (db.users || []).find(u => u.id === req.user.id);
  if (!me) return res.status(404).json({ error: 'المستخدم غير موجود' });
  me.fcmTokens = Array.isArray(me.fcmTokens) ? me.fcmTokens : [];
  const entry = { token: String(fcmToken).slice(0, 500), platform: String(platform || 'android'), updatedAt: new Date().toISOString() };
  me.fcmTokens = [entry, ...me.fcmTokens.filter(x => x.token !== entry.token)].slice(0, 5);
  saveDB(db);
  res.json({ ok: true, count: me.fcmTokens.length });
});

app.get('/api/admin/backup-snapshot', requireAdmin, (_req, res) => {
  const db = loadDB();
  res.json({
    exportedAt: new Date().toISOString(),
    usersCount: (db.users || []).length,
    messagesCount: (db.messages || []).length,
    withdrawalsCount: (db.withdrawals || []).length,
    reportsCount: (db.reports || []).length
  });
});


// ==================== Ruya Manual Top-Up System (Cards + USDT) - Merged ====================
const TOPUP_ADMIN_TOKEN = process.env.ADMIN_TOKEN || process.env.ADMIN_PASS || 'ruya123';
const DEFAULT_USDT_ADDRESS = process.env.USDT_ADDRESS || 'TYourTRC20WalletAddressHere';
const DEFAULT_USDT_NETWORK = process.env.USDT_NETWORK || 'TRC20';

function ensureTopupDB(db) {
  if (!Array.isArray(db.topupRequests)) db.topupRequests = [];
  if (!Array.isArray(db.usedCardHashes)) db.usedCardHashes = [];
  if (!Array.isArray(db.usedTxIds)) db.usedTxIds = [];
  if (!db.topupSettings || typeof db.topupSettings !== 'object') {
    db.topupSettings = {
      usdtAddress: DEFAULT_USDT_ADDRESS,
      usdtNetwork: DEFAULT_USDT_NETWORK,
      usdtRateIqd: 1500
    };
  }
}

function hashCardCode(code) {
  return crypto.createHash('sha256').update(String(code || '').replace(/\s+/g, '') + '_ruya_card').digest('hex');
}

function requireAdminOrToken(req, res, next) {
  const auth = req.headers.authorization || '';
  const token = auth.startsWith('Bearer ') ? auth.slice(7).trim() : null;
  if (token && (adminSessions.has(token) || token === TOPUP_ADMIN_TOKEN)) {
    return next();
  }
  return res.status(401).json({ error: 'غير مصرح بالدخول إلى لوحة الإدارة' });
}

app.get('/api/topup/config', (_req, res) => {
  const db = loadDB();
  ensureTopupDB(db);
  res.json({
    usdtAddress: db.topupSettings.usdtAddress,
    usdtNetwork: db.topupSettings.usdtNetwork,
    usdtRateIqd: db.topupSettings.usdtRateIqd,
    packages: COIN_PACKAGES
  });
});

app.get('/api/topup/my-requests', (req, res) => {
  const db = loadDB();
  ensureTopupDB(db);
  const user = getUserByToken(req, db);
  if (!user) return res.status(401).json({ error: 'غير مصرح' });
  const list = db.topupRequests
    .filter(r => String(r.userId) === String(user.id) || String(r.userEmail).toLowerCase() === String(user.email).toLowerCase())
    .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
  res.json({ requests: list, walletBalanceUsd: Number(user.walletUsd || 0), coins: Number(user.coins || 0) });
});

app.post('/api/topup/submit-card', (req, res) => {
  const db = loadDB();
  ensureTopupDB(db);
  const user = getUserByToken(req, db);
  if (!user) return res.status(401).json({ error: 'غير مصرح' });
  if (user.gender === 'female') {
    return res.status(403).json({ error: 'الشحن اليدوي متاح لحسابات الشباب فقط' });
  }
  const { carrier, amountIqd, cardCode, notes } = req.body || {};
  const cleanCode = String(cardCode || '').replace(/\s+/g, '');
  if (!cleanCode || cleanCode.length < 8) {
    return res.status(400).json({ error: 'يرجى إدخال رقم كارت شحن صحيح' });
  }
  const codeHash = hashCardCode(cleanCode);
  if (db.usedCardHashes.includes(codeHash)) {
    return res.status(409).json({ error: 'هذا الكارت مستخدم أو مرسل مسبقاً' });
  }
  const reqObj = {
    id: 'TP-CARD-' + crypto.randomBytes(4).toString('hex').toUpperCase(),
    userId: String(user.id),
    userEmail: user.email,
    userName: user.name,
    method: 'card',
    carrier: carrier === 'zain' ? 'زين' : 'آسيا سيل',
    amountIqd: Number(amountIqd) || 0,
    cardCodeMasked: cleanCode.slice(0, 3) + '****' + cleanCode.slice(-3),
    cardCodeHash: codeHash,
    cardCodeRaw: cleanCode,
    notes: String(notes || '').slice(0, 200),
    status: 'pending',
    createdAt: new Date().toISOString()
  };
  db.usedCardHashes.push(codeHash);
  db.topupRequests.unshift(reqObj);
  saveDB(db);
  res.json({ ok: true, request: { ...reqObj, cardCodeRaw: undefined } });
});

app.post('/api/topup/submit-usdt', (req, res) => {
  const db = loadDB();
  ensureTopupDB(db);
  const user = getUserByToken(req, db);
  if (!user) return res.status(401).json({ error: 'غير مصرح' });
  if (user.gender === 'female') {
    return res.status(403).json({ error: 'الشحن اليدوي متاح لحسابات الشباب فقط' });
  }
  const { amountUsd, txId, network, notes } = req.body || {};
  const cleanTx = String(txId || '').trim();
  const usd = Number(amountUsd) || 0;
  if (usd <= 0) return res.status(400).json({ error: 'يرجى إدخال مبلغ USDT صحيح' });
  if (!cleanTx || cleanTx.length < 8) return res.status(400).json({ error: 'يرجى إدخال رقم العملية (TxID) صحيح' });
  if (db.usedTxIds.includes(cleanTx.toLowerCase())) {
    return res.status(409).json({ error: 'رقم العملية (TxID) مستخدم أو مرسل مسبقاً' });
  }
  const reqObj = {
    id: 'TP-USDT-' + crypto.randomBytes(4).toString('hex').toUpperCase(),
    userId: String(user.id),
    userEmail: user.email,
    userName: user.name,
    method: 'usdt',
    network: String(network || db.topupSettings.usdtNetwork || 'TRC20').toUpperCase(),
    amountUsd: usd,
    txId: cleanTx,
    notes: String(notes || '').slice(0, 200),
    status: 'pending',
    createdAt: new Date().toISOString()
  };
  db.usedTxIds.push(cleanTx.toLowerCase());
  db.topupRequests.unshift(reqObj);
  saveDB(db);
  res.json({ ok: true, request: reqObj });
});

app.get('/api/admin/topup/list', requireAdminOrToken, (_req, res) => {
  const db = loadDB();
  ensureTopupDB(db);
  res.json({ requests: db.topupRequests, settings: db.topupSettings });
});

app.post('/api/admin/topup/settings', requireAdminOrToken, (req, res) => {
  const db = loadDB();
  ensureTopupDB(db);
  const { usdtAddress, usdtNetwork, usdtRateIqd } = req.body || {};
  if (usdtAddress) db.topupSettings.usdtAddress = String(usdtAddress).trim();
  if (usdtNetwork) db.topupSettings.usdtNetwork = String(usdtNetwork).trim().toUpperCase();
  if (usdtRateIqd && Number(usdtRateIqd) > 0) db.topupSettings.usdtRateIqd = Number(usdtRateIqd);
  saveDB(db);
  res.json({ ok: true, settings: db.topupSettings });
});

app.post('/api/admin/topup/decision', requireAdminOrToken, (req, res) => {
  const { requestId, decision, coinsToAdd, adminNote } = req.body || {};
  if (!['approved', 'rejected'].includes(decision)) {
    return res.status(400).json({ error: 'قرار غير صالح' });
  }
  const db = loadDB();
  ensureTopupDB(db);
  const item = db.topupRequests.find(r => r.id === requestId);
  if (!item) return res.status(404).json({ error: 'طلب الشحن غير موجود' });
  if (item.status !== 'pending') return res.status(400).json({ error: 'تمت معالجة هذا الطلب مسبقاً' });

  item.status = decision;
  item.decidedAt = new Date().toISOString();
  item.adminNote = String(adminNote || '').slice(0, 200);

  const user = (db.users || []).find(u => String(u.id) === String(item.userId) || String(u.email).toLowerCase() === String(item.userEmail).toLowerCase());
  if (decision === 'approved' && user) {
    let added = Math.max(0, Math.floor(Number(coinsToAdd) || 0));
    if (added <= 0) {
      if (item.method === 'usdt') {
        added = Math.floor((Number(item.amountUsd) || 0) * COINS_PER_USD);
      } else {
        const approxUsd = (Number(item.amountIqd) || 0) / (Number(db.topupSettings.usdtRateIqd) || 1500);
        added = Math.floor(approxUsd * COINS_PER_USD);
      }
    }
    item.coinsAdded = added;
    user.coins = (Number(user.coins) || 0) + added;
    user.remainingSeconds = (Number(user.remainingSeconds) || 0) + added;
    if (typeof recordLedgerEntry === 'function') {
      recordLedgerEntry(db, user.id, {
        type: 'topup',
        title: item.method === 'usdt' ? `شحن USDT (${item.amountUsd}$)` : `شحن كارت ${item.carrier} (${item.amountIqd} د.ع)`,
        coins: added,
        status: 'completed'
      });
    }
    if (typeof sendToUser === 'function') {
      sendToUser(String(user.id), {
        type: 'balance-updated',
        user: sanitizeUser(user)
      });
      sendToUser(String(user.id), {
        type: 'social-notification',
        kind: 'topup-approved',
        text: `✅ تمت الموافقة على طلب الشحن وإضافة ${added} عُملة لرصيدك!`
      });
    }
  } else if (decision === 'rejected' && user && typeof sendToUser === 'function') {
    sendToUser(String(user.id), {
      type: 'social-notification',
      kind: 'topup-rejected',
      text: `❌ تم رفض طلب الشحن ${item.id}${item.adminNote ? ': ' + item.adminNote : ''}`
    });
  }

  saveDB(db);
  res.json({ ok: true, request: item });
});


// ==================== Ruya Posts & Private Comments System ====================
function ensurePostsDB(db) {
  if (!Array.isArray(db.posts)) db.posts = [];
}

function formatPostForViewer(post, viewer, db) {
  const viewerId = viewer ? String(viewer.id) : '';
  const isOwner = viewerId && String(post.authorId) === viewerId;
  const author = (db.users || []).find(u => String(u.id) === String(post.authorId));
  const likes = Array.isArray(post.likes) ? post.likes.map(String) : [];
  const allComments = Array.isArray(post.comments) ? post.comments : [];

  // الخصوصية الصارمة: صاحب المنشور يرى جميع التعليقات، وغيره يرى تعليقه فقط
  const visibleComments = allComments
    .filter(c => isOwner || (viewerId && String(c.userId) === viewerId))
    .map(c => {
      const cUser = (db.users || []).find(u => String(u.id) === String(c.userId));
      return {
        id: c.id,
        userId: c.userId,
        userName: cUser ? cUser.name : (c.userName || 'مستخدم'),
        userAvatar: cUser ? (cUser.avatarData || null) : (c.userAvatar || null),
        userGender: cUser ? cUser.gender : (c.userGender || 'male'),
        text: c.text,
        createdAt: c.createdAt,
        isMine: viewerId && String(c.userId) === viewerId
      };
    });

  return {
    id: post.id,
    authorId: post.authorId,
    authorName: author ? author.name : (post.authorName || 'مستخدم'),
    authorAvatar: author ? (author.avatarData || null) : (post.authorAvatar || null),
    authorGender: author ? author.gender : (post.authorGender || 'male'),
    authorVerified: author ? Boolean(author.isVerified) : Boolean(post.authorVerified),
    authorOnline: author ? isUserOnline(author.id) : false,
    caption: post.caption || '',
    imageData: post.imageData || null,
    likesCount: likes.length,
    isLiked: viewerId ? likes.includes(viewerId) : false,
    commentsCount: allComments.length,
    visibleComments,
    isOwner,
    createdAt: post.createdAt
  };
}

app.get('/api/posts', (req, res) => {
  const db = loadDB();
  ensurePostsDB(db);
  const me = getUserByToken(req, db);
  if (!me) return res.status(401).json({ error: 'غير مصرح' });

  const authorFilter = req.query.authorId ? String(req.query.authorId) : null;
  let list = db.posts.slice().sort((a, b) => new Date(b.createdAt || 0) - new Date(a.createdAt || 0));
  if (authorFilter) {
    list = list.filter(p => String(p.authorId) === authorFilter);
  }
  const posts = list.map(p => formatPostForViewer(p, me, db));
  res.json({ posts });
});

app.post('/api/posts', (req, res) => {
  const db = loadDB();
  ensurePostsDB(db);
  const me = getUserByToken(req, db);
  if (!me) return res.status(401).json({ error: 'غير مصرح' });

  const { caption, imageData } = req.body || {};
  const cleanCaption = String(caption || '').trim().slice(0, 300);
  const cleanImage = (typeof imageData === 'string' && imageData.startsWith('data:image/')) ? imageData : null;

  if (!cleanCaption && !cleanImage) {
    return res.status(400).json({ error: 'يرجى كتابة نص أو اختيار صورة للمنشور' });
  }

  const newPost = {
    id: 'POST-' + crypto.randomBytes(5).toString('hex').toUpperCase(),
    authorId: String(me.id),
    authorName: me.name,
    authorAvatar: me.avatarData || null,
    authorGender: me.gender,
    authorVerified: Boolean(me.isVerified),
    caption: cleanCaption,
    imageData: cleanImage,
    likes: [],
    comments: [],
    createdAt: new Date().toISOString()
  };

  db.posts.unshift(newPost);
  saveDB(db);
  res.json({ ok: true, post: formatPostForViewer(newPost, me, db) });
});

app.post('/api/posts/:id/like', (req, res) => {
  const db = loadDB();
  ensurePostsDB(db);
  const me = getUserByToken(req, db);
  if (!me) return res.status(401).json({ error: 'غير مصرح' });

  const post = db.posts.find(p => String(p.id) === String(req.params.id));
  if (!post) return res.status(404).json({ error: 'المنشور غير موجود' });

  if (!Array.isArray(post.likes)) post.likes = [];
  const myId = String(me.id);
  const idx = post.likes.indexOf(myId);
  let isLiked = false;
  if (idx >= 0) {
    post.likes.splice(idx, 1);
    isLiked = false;
  } else {
    post.likes.push(myId);
    isLiked = true;
    if (String(post.authorId) !== myId && typeof sendToUser === 'function') {
      sendToUser(String(post.authorId), {
        type: 'social-notification',
        kind: 'post-like',
        text: `❤️ ${me.name} أعجب بمنشورك`
      });
    }
  }

  saveDB(db);
  res.json({ ok: true, likesCount: post.likes.length, isLiked });
});

app.post('/api/posts/:id/comments', (req, res) => {
  const db = loadDB();
  ensurePostsDB(db);
  const me = getUserByToken(req, db);
  if (!me) return res.status(401).json({ error: 'غير مصرح' });

  const post = db.posts.find(p => String(p.id) === String(req.params.id));
  if (!post) return res.status(404).json({ error: 'المنشور غير موجود' });

  const cleanText = String((req.body || {}).text || '').trim().slice(0, 300);
  if (!cleanText) return res.status(400).json({ error: 'يرجى كتابة التعليق أولاً' });

  if (!Array.isArray(post.comments)) post.comments = [];
  const comment = {
    id: 'CMT-' + crypto.randomBytes(4).toString('hex').toUpperCase(),
    userId: String(me.id),
    userName: me.name,
    userAvatar: me.avatarData || null,
    userGender: me.gender,
    text: cleanText,
    createdAt: new Date().toISOString()
  };
  post.comments.push(comment);
  saveDB(db);

  if (String(post.authorId) !== String(me.id) && typeof sendToUser === 'function') {
    sendToUser(String(post.authorId), {
      type: 'social-notification',
      kind: 'post-comment',
      text: `💬 ${me.name} علّق على منشورك`
    });
  }

  res.json({ ok: true, post: formatPostForViewer(post, me, db) });
});

app.delete('/api/posts/:id', (req, res) => {
  const db = loadDB();
  ensurePostsDB(db);
  const me = getUserByToken(req, db);
  if (!me) return res.status(401).json({ error: 'غير مصرح' });

  const idx = db.posts.findIndex(p => String(p.id) === String(req.params.id));
  if (idx < 0) return res.status(404).json({ error: 'المنشور غير موجود' });
  if (String(db.posts[idx].authorId) !== String(me.id)) {
    return res.status(403).json({ error: 'لا يمكنك حذف منشور لا يخصك' });
  }
  db.posts.splice(idx, 1);
  saveDB(db);
  res.json({ ok: true });
});

app.get('/api/health', (_req, res) => {
  res.json({ ok: true, timestamp: new Date().toISOString() });
});

app.get('*', (_req, res) => {
  res.sendFile(path.join(__dirname, 'index.html'));
});

server.listen(PORT, () => {
  console.log(`Ruya رؤيا server running on http://localhost:${PORT}`);
  console.log(`Database file: ${DB_FILE}`);
});
