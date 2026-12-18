const express = require("express");
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");

const app = express();
const PORT = process.env.PORT || 3000;
const GOOGLE_CLIENT_ID = process.env.GOOGLE_CLIENT_ID || "";
const ADMIN_USER = process.env.ADMIN_USER || "admin";
const ADMIN_PASS = process.env.ADMIN_PASS || "ruya123";
const ADMIN_TOKEN = process.env.ADMIN_TOKEN || "";

const DATA_FILE = path.join(__dirname, "users-data.json");
const VERIFY_DIR = path.join(__dirname, "uploads", "verifications");

fs.mkdirSync(VERIFY_DIR, { recursive: true });

app.use(express.json({ limit: "15mb" }));
app.use(express.static(__dirname));
app.use("/uploads", express.static(path.join(__dirname, "uploads")));

// جلسات المدير والمستخدمين في الذاكرة
const adminSessions = new Set();
const userSessions = new Map();

// 15 حساب بنات ترحيبي افتراضي لتكميل العدد حتى 15 رسالة عند تسجيل حساب شاب جديد
const FALLBACK_FEMALE_GREETERS = [
  { userId: "RY-900001", name: "مريم", verified: true, text: "أهلاً بك في رؤيا! نورت التطبيق 🌸" },
  { userId: "RY-900002", name: "سارة", verified: true, text: "مرحباً بك، يسعدنا انضمامك إلينا اليوم ✨" },
  { userId: "RY-900003", name: "نور", verified: true, text: "أهلاً وسهلاً فيك، نتمنى لك أوقاتاً لطيفة 😊" },
  { userId: "RY-900004", name: "لين", verified: false, text: "مرحباً! شلونك اليوم؟ حياك الله في رؤيا" },
  { userId: "RY-900005", name: "جنى", verified: true, text: "أهلاً بك، نتشرف بوجودك معنا 🌷" },
  { userId: "RY-900006", name: "فرح", verified: false, text: "مرحباً بك في Ruya، بداية موفقة لك!" },
  { userId: "RY-900007", name: "رغد", verified: true, text: "أهلاً فيك! أتمنى لك تجربة ممتعة هنا ✨" },
  { userId: "RY-900008", name: "دانا", verified: false, text: "مرحباً بك، نورت مجتمع رؤيا" },
  { userId: "RY-900009", name: "يارا", verified: true, text: "أهلاً وسهلاً، يسعدنا تواجدك معنا 💖" },
  { userId: "RY-900010", name: "هبة", verified: false, text: "مرحباً بك! حياك الله في التطبيق" },
  { userId: "RY-900011", name: "سلمى", verified: true, text: "أهلاً فيك، نتمنى لك محادثات جميلة 🌸" },
  { userId: "RY-900012", name: "تالا", verified: false, text: "مرحباً! أهلاً بك في Ruya رؤيا" },
  { userId: "RY-900013", name: "ميرا", verified: true, text: "أهلاً بك، نورتنا بوجودك ✨" },
  { userId: "RY-900014", name: "لمى", verified: false, text: "مرحباً بك، أتمنى لك يوماً سعيداً" },
  { userId: "RY-900015", name: "شهد", verified: true, text: "أهلاً وسهلاً بك في رؤيا 🌷" }
];

const WELCOME_TEMPLATES = [
  "أهلاً بك في رؤيا! نورت التطبيق 🌸",
  "مرحباً بك، يسعدنا انضمامك إلينا ✨",
  "أهلاً وسهلاً فيك، نتمنى لك أوقاتاً لطيفة 😊",
  "مرحباً! حياك الله في Ruya رؤيا"
];

function loadDb() {
  try {
    if (fs.existsSync(DATA_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(DATA_FILE, "utf8"));
      if (Array.isArray(parsed)) {
        return { users: parsed, withdrawals: [], orders: [], messagesByUser: {} };
      }
      return {
        users: Array.isArray(parsed.users) ? parsed.users : [],
        withdrawals: Array.isArray(parsed.withdrawals) ? parsed.withdrawals : [],
        orders: Array.isArray(parsed.orders) ? parsed.orders : [],
        messagesByUser:
          parsed.messagesByUser && typeof parsed.messagesByUser === "object"
            ? parsed.messagesByUser
            : {}
      };
    }
  } catch (err) {
    console.error("Error reading database file:", err);
  }
  return { users: [], withdrawals: [], orders: [], messagesByUser: {} };
}

function saveDb(db) {
  try {
    fs.writeFileSync(DATA_FILE, JSON.stringify(db, null, 2), "utf8");
  } catch (err) {
    console.error("Error saving database file:", err);
  }
}

function loadUsers() {
  return loadDb().users;
}

function saveUsers(users) {
  const db = loadDb();
  db.users = users;
  saveDb(db);
}

function isFemaleGender(gender) {
  const g = String(gender || "").trim();
  return g === "أنثى" || g === "female";
}

function generateUniqueUserId(users) {
  const existing = new Set(users.map((u) => String(u.userId)));
  let candidate = "";
  do {
    const num = crypto.randomInt(100000, 999999);
    candidate = `RY-${num}`;
  } while (existing.has(candidate));
  return candidate;
}

function issueUserToken(userId) {
  const token = crypto.randomBytes(24).toString("hex");
  userSessions.set(token, String(userId));
  return token;
}

function resolveUserIdFromRequest(req) {
  const authHeader = req.headers["authorization"] || "";
  const bearerToken = authHeader.startsWith("Bearer ") ? authHeader.slice(7).trim() : "";
  if (bearerToken && userSessions.has(bearerToken)) {
    return userSessions.get(bearerToken);
  }
  const queryUserId = String(req.query?.userId || "").trim().toUpperCase();
  if (queryUserId) {
    return queryUserId.startsWith("RY-") ? queryUserId : `RY-${queryUserId}`;
  }
  return "";
}

function buildWelcomeMessagesForNewMale(users, targetUserId) {
  const registeredFemales = users.filter(
    (u) => u.userId !== targetUserId && isFemaleGender(u.gender) && !u.isBanned
  );

  const combined = [];
  const usedIds = new Set();

  registeredFemales.forEach((f, idx) => {
    if (combined.length >= 15) return;
    if (usedIds.has(f.userId)) return;
    usedIds.add(f.userId);
    combined.push({
      id: `msg-${Date.now()}-${idx + 1}`,
      senderId: f.userId,
      senderName: f.name || "حساب بنت",
      senderVerified: Boolean(f.verified),
      senderAvatar: "",
      text: WELCOME_TEMPLATES[idx % WELCOME_TEMPLATES.length],
      unread: true,
      createdAt: new Date(Date.now() - (15 - combined.length) * 45000).toISOString()
    });
  });

  for (let i = 0; i < FALLBACK_FEMALE_GREETERS.length && combined.length < 15; i++) {
    const g = FALLBACK_FEMALE_GREETERS[i];
    if (usedIds.has(g.userId)) continue;
    usedIds.add(g.userId);
    combined.push({
      id: `msg-${Date.now()}-fb-${i + 1}`,
      senderId: g.userId,
      senderName: g.name,
      senderVerified: g.verified,
      senderAvatar: "",
      text: g.text,
      unread: true,
      createdAt: new Date(Date.now() - (15 - combined.length) * 45000).toISOString()
    });
  }

  return combined.slice(0, 15);
}

function attachWelcomeMessagesIfNewMale(user) {
  const db = loadDb();
  if (!Array.isArray(db.messagesByUser[user.userId])) {
    if (!isFemaleGender(user.gender)) {
      db.messagesByUser[user.userId] = buildWelcomeMessagesForNewMale(db.users, user.userId);
    } else {
      db.messagesByUser[user.userId] = [];
    }
    saveDb(db);
  }
}

function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString("hex");
  const hash = crypto.scryptSync(password, salt, 64).toString("hex");
  return `${salt}:${hash}`;
}

function verifyPassword(password, stored) {
  if (!stored || !stored.includes(":")) return false;
  const [salt, originalHash] = stored.split(":");
  const derived = crypto.scryptSync(password, salt, 64).toString("hex");
  return crypto.timingSafeEqual(Buffer.from(originalHash, "hex"), Buffer.from(derived, "hex"));
}

function saveBase64Image(dataUrl, prefix) {
  const match = /^data:image\/(png|jpeg|jpg|webp);base64,(.+)$/i.exec(String(dataUrl || ""));
  if (!match) return null;
  const ext = match[1].toLowerCase() === "jpeg" ? "jpg" : match[1].toLowerCase();
  const fileName = `${prefix}-${Date.now()}.${ext}`;
  const filePath = path.join(VERIFY_DIR, fileName);
  fs.writeFileSync(filePath, Buffer.from(match[2], "base64"));
  return fileName;
}

function sanitizeUser(user, token = "") {
  return {
    userId: user.userId,
    id: user.userId,
    name: user.name,
    email: user.email,
    gender: user.gender,
    provider: user.provider,
    verified: Boolean(user.verified),
    isVerified: Boolean(user.verified),
    isBanned: Boolean(user.isBanned),
    verificationStatus: user.verificationStatus || (user.verified ? "verified" : "none"),
    coins: Number(user.coins || 0),
    earningsCoins: Number(user.earningsCoins || 0),
    verificationFiles: user.verificationFiles || null,
    createdAt: user.createdAt,
    ...(token ? { token } : {})
  };
}

function isAdminAuthorized(req) {
  const authHeader = req.headers["authorization"] || "";
  const bearerToken = authHeader.startsWith("Bearer ") ? authHeader.slice(7).trim() : "";
  const xToken = String(req.headers["x-admin-token"] || "").trim();

  if (ADMIN_TOKEN && (xToken === ADMIN_TOKEN || bearerToken === ADMIN_TOKEN)) {
    return true;
  }
  if (bearerToken && adminSessions.has(bearerToken)) {
    return true;
  }
  return false;
}

function requireAdmin(req, res, next) {
  if (!isAdminAuthorized(req)) {
    return res.status(403).json({ error: "غير مصرح. يرجى تسجيل الدخول للوحة الإدارة." });
  }
  next();
}

// ---------- إعدادات عامة ----------
app.get("/api/config", (req, res) => {
  res.json({
    googleClientId: GOOGLE_CLIENT_ID
  });
});

// ---------- تسجيل الدخول وإنشاء الحساب ----------
app.post("/api/auth/register", (req, res) => {
  const { name, email, password, gender } = req.body || {};
  if (!name || !email || !password) {
    return res.status(400).json({ error: "الاسم والبريد الإلكتروني وكلمة المرور مطلوبة." });
  }

  const normalizedEmail = String(email).trim().toLowerCase();
  const db = loadDb();

  if (db.users.some((u) => u.email === normalizedEmail)) {
    return res.status(409).json({ error: "هذا البريد الإلكتروني مسجل مسبقاً." });
  }

  const resolvedGender = gender === "أنثى" ? "أنثى" : "ذكر";
  const newUser = {
    userId: generateUniqueUserId(db.users),
    name: String(name).trim(),
    email: normalizedEmail,
    gender: resolvedGender,
    passwordHash: hashPassword(String(password)),
    provider: "البريد وكلمة المرور",
    verified: false,
    isBanned: false,
    coins: 0,
    earningsCoins: 0,
    verificationStatus: "none",
    createdAt: new Date().toISOString()
  };

  db.users.push(newUser);
  db.messagesByUser[newUser.userId] = !isFemaleGender(resolvedGender)
    ? buildWelcomeMessagesForNewMale(db.users, newUser.userId)
    : [];
  saveDb(db);

  const token = issueUserToken(newUser.userId);
  return res.status(201).json({ user: sanitizeUser(newUser, token), token });
});

app.post("/api/auth/login", (req, res) => {
  const { email, password } = req.body || {};
  if (!email || !password) {
    return res.status(400).json({ error: "يرجى إدخال البريد الإلكتروني وكلمة المرور." });
  }

  const normalizedEmail = String(email).trim().toLowerCase();
  const users = loadUsers();
  const user = users.find((u) => u.email === normalizedEmail);

  if (!user || !verifyPassword(String(password), user.passwordHash)) {
    return res.status(401).json({ error: "البريد الإلكتروني أو كلمة المرور غير صحيحة." });
  }
  if (user.isBanned) {
    return res.status(403).json({ error: "تم حظر هذا الحساب من قبل الإدارة." });
  }

  const token = issueUserToken(user.userId);
  return res.json({ user: sanitizeUser(user, token), token });
});

app.post("/api/auth/google", async (req, res) => {
  try {
    const { credential } = req.body || {};
    if (!credential) {
      return res.status(400).json({ error: "رمز Google مفقود." });
    }

    const tokenInfoUrl = `https://oauth2.googleapis.com/tokeninfo?id_token=${encodeURIComponent(credential)}`;
    const response = await fetch(tokenInfoUrl);
    if (!response.ok) {
      return res.status(401).json({ error: "تعذر التحقق من رمز Google." });
    }

    const payload = await response.json();
    if (!payload.email || payload.email_verified !== "true") {
      return res.status(401).json({ error: "حساب Google غير موثق." });
    }

    if (GOOGLE_CLIENT_ID && payload.aud !== GOOGLE_CLIENT_ID) {
      return res.status(401).json({ error: "معرف عميل Google غير مطابق." });
    }

    const normalizedEmail = String(payload.email).trim().toLowerCase();
    const db = loadDb();
    let user = db.users.find((u) => u.email === normalizedEmail);
    let isNewUser = false;

    if (!user) {
      isNewUser = true;
      user = {
        userId: generateUniqueUserId(db.users),
        name: payload.name || normalizedEmail.split("@")[0],
        email: normalizedEmail,
        gender: "غير محدد",
        passwordHash: null,
        provider: "Google",
        verified: false,
        isBanned: false,
        coins: 0,
        earningsCoins: 0,
        verificationStatus: "none",
        createdAt: new Date().toISOString()
      };
      db.users.push(user);
      db.messagesByUser[user.userId] = !isFemaleGender(user.gender)
        ? buildWelcomeMessagesForNewMale(db.users, user.userId)
        : [];
      saveDb(db);
    }

    if (user.isBanned) {
      return res.status(403).json({ error: "تم حظر هذا الحساب من قبل الإدارة." });
    }

    if (!isNewUser) {
      attachWelcomeMessagesIfNewMale(user);
    }

    const token = issueUserToken(user.userId);
    return res.json({ user: sanitizeUser(user, token), token });
  } catch (err) {
    console.error("Google auth error:", err);
    return res.status(500).json({ error: "خطأ داخلي أثناء مصادقة Google." });
  }
});

// ---------- صندوق الرسائل ----------
app.get("/api/messages", (req, res) => {
  const targetId = resolveUserIdFromRequest(req);
  if (!targetId) {
    return res.json({ messages: [] });
  }
  const db = loadDb();
  const messages = Array.isArray(db.messagesByUser[targetId]) ? db.messagesByUser[targetId] : [];
  return res.json({ messages });
});

// ---------- رفع طلب توثيق حساب البنت (سيلفي + صورة مطابقة) ----------
app.post("/api/verification/submit", (req, res) => {
  const { userId, selfieData, matchPhotoData } = req.body || {};
  if (!userId || !selfieData || !matchPhotoData) {
    return res.status(400).json({ error: "يرجى إرسال رقم الـ ID وصورة السيلفي والصورة المطابقة." });
  }

  const users = loadUsers();
  const user = users.find((u) => String(u.userId).toUpperCase() === String(userId).trim().toUpperCase());
  if (!user) {
    return res.status(404).json({ error: "المستخدم غير موجود." });
  }

  const selfieFile = saveBase64Image(selfieData, `${user.userId}-selfie`);
  const matchFile = saveBase64Image(matchPhotoData, `${user.userId}-match`);
  if (!selfieFile || !matchFile) {
    return res.status(400).json({ error: "صيغة الصور غير مدعومة (يجب أن تكون PNG أو JPG أو WebP)." });
  }

  user.verificationStatus = "pending";
  user.verified = false;
  user.verificationFiles = {
    selfieFile,
    matchFile,
    selfieUrl: `/uploads/verifications/${selfieFile}`,
    matchUrl: `/uploads/verifications/${matchFile}`,
    submittedAt: new Date().toISOString()
  };

  saveUsers(users);
  return res.json({ user: sanitizeUser(user) });
});

// ---------- البحث بالـ ID ----------
app.get("/api/users/by-id/:userId", (req, res) => {
  const queryId = String(req.params.userId || "").trim().toUpperCase();
  if (!queryId) {
    return res.status(400).json({ error: "يرجى إدخال معرف صحيح." });
  }

  const normalizedQuery = queryId.startsWith("RY-") ? queryId : `RY-${queryId}`;
  const users = loadUsers();
  const found = users.find(
    (u) => String(u.userId).toUpperCase() === queryId || String(u.userId).toUpperCase() === normalizedQuery
  );

  if (!found) {
    return res.status(404).json({ error: "لم يتم العثور على أي حساب بهذا الـ ID." });
  }

  return res.json({
    user: {
      userId: found.userId,
      name: found.name,
      gender: found.gender,
      provider: found.provider,
      verified: Boolean(found.verified)
    }
  });
});

// ---------- مسارات لوحة الإدارة (admin.html) ----------
app.post("/api/admin/login", (req, res) => {
  const { username, password } = req.body || {};
  if (username === ADMIN_USER && password === ADMIN_PASS) {
    const token = crypto.randomBytes(24).toString("hex");
    adminSessions.add(token);
    return res.json({ token, username: ADMIN_USER });
  }
  return res.status(401).json({ error: "اسم المستخدم أو كلمة مرور الإدارة غير صحيحة." });
});

app.get("/api/admin/overview", requireAdmin, (req, res) => {
  const db = loadDb();
  return res.json({
    users: db.users.map((u) => sanitizeUser(u)),
    withdrawals: db.withdrawals,
    orders: db.orders
  });
});

app.post("/api/admin/users/update", requireAdmin, (req, res) => {
  const { userId, isVerified, isBanned } = req.body || {};
  if (!userId) {
    return res.status(400).json({ error: "معرف المستخدم مطلوب." });
  }

  const users = loadUsers();
  const user = users.find((u) => String(u.userId).toUpperCase() === String(userId).trim().toUpperCase());
  if (!user) {
    return res.status(404).json({ error: "المستخدم غير موجود." });
  }

  if (typeof isVerified === "boolean") {
    user.verified = isVerified;
    user.verificationStatus = isVerified ? "verified" : "rejected";
  }
  if (typeof isBanned === "boolean") {
    user.isBanned = isBanned;
  }

  saveUsers(users);
  return res.json({ user: sanitizeUser(user) });
});

app.post("/api/admin/withdrawals/decision", requireAdmin, (req, res) => {
  const { withdrawalId, decision } = req.body || {};
  if (!withdrawalId || !["approved", "rejected"].includes(decision)) {
    return res.status(400).json({ error: "بيانات قرار السحب غير صحيحة." });
  }

  const db = loadDb();
  const wd = db.withdrawals.find((w) => String(w.id) === String(withdrawalId));
  if (!wd) {
    return res.status(404).json({ error: "طلب السحب غير موجود." });
  }

  wd.status = decision;
  saveDb(db);
  return res.json({ withdrawal: wd });
});

// مسارات المراجعة المباشرة للتوثيق
app.get("/api/admin/verifications", requireAdmin, (req, res) => {
  const users = loadUsers();
  const requests = users
    .filter((u) => u.verificationStatus === "pending" || u.verificationFiles)
    .map((u) => sanitizeUser(u));
  return res.json({ requests });
});

app.post("/api/admin/verifications/review", requireAdmin, (req, res) => {
  const { userId, action } = req.body || {};
  if (!userId || !["approve", "reject"].includes(action)) {
    return res.status(400).json({ error: "بيانات المراجعة غير صحيحة." });
  }

  const users = loadUsers();
  const user = users.find((u) => String(u.userId).toUpperCase() === String(userId).trim().toUpperCase());
  if (!user) {
    return res.status(404).json({ error: "المستخدم غير موجود." });
  }

  user.verified = action === "approve";
  user.verificationStatus = action === "approve" ? "verified" : "rejected";
  saveUsers(users);

  return res.json({ user: sanitizeUser(user) });
});

app.get("/admin", (req, res) => {
  res.sendFile(path.join(__dirname, "admin.html"));
});

app.get("*", (req, res) => {
  res.sendFile(path.join(__dirname, "index.html"));
});

app.listen(PORT, () => {
  console.log(`Ruya server running on port ${PORT}`);
});
