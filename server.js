const express = require("express");
const cors = require("cors");
const http = require("http");
const { WebSocketServer } = require("ws");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const app = express();
const PORT = process.env.PORT || 3000;
const ADMIN_TOKEN = process.env.ADMIN_TOKEN || "CHANGE_ME_ADMIN_TOKEN";

const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, "data");
const DB_FILE = path.join(DATA_DIR, "db.json");

app.use(cors());
app.use(express.json({ limit: "2mb" }));
app.use(express.static(path.join(__dirname, "public")));

const server = http.createServer(app);
const wss = new WebSocketServer({ server, path: "/ws" });
const userSockets = new Map();

function sendWs(userId, payload) {
  const sockets = userSockets.get(userId);
  if (!sockets) return;
  const msg = JSON.stringify(payload);
  for (const ws of sockets) {
    if (ws.readyState === 1) ws.send(msg);
  }
}

wss.on("connection", (ws, req) => {
  try {
    const url = new URL(req.url, "http://localhost");
    const userId = url.searchParams.get("userId") || "anonymous";
    if (!userSockets.has(userId)) userSockets.set(userId, new Set());
    userSockets.get(userId).add(ws);

    ws.send(JSON.stringify({ type: "connected", userId }));

    ws.on("close", () => {
      const set = userSockets.get(userId);
      if (set) {
        set.delete(ws);
        if (set.size === 0) userSockets.delete(userId);
      }
    });
  } catch (e) {
    ws.close();
  }
});

function ensureDb() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  if (!fs.existsSync(DB_FILE)) {
    const initial = {
      settings: {
        approvalEtaMinutes: 10,
        usdtAddress: process.env.USDT_ADDRESS || "PUT_YOUR_USDT_WALLET_ADDRESS_HERE",
        usdtNetwork: process.env.USDT_NETWORK || "TRC20",
        usdtQrUrl: process.env.USDT_QR_URL || "",
        cardRateIqDPerCredit: 1,
        usdtRateCreditPerUsd: 1000
      },
      packages: [
        { id: "pkg_1", name: "باقة البداية", credits: 5000, price: 5000 },
        { id: "pkg_2", name: "باقة الاتصال", credits: 15000, price: 15000 },
        { id: "pkg_3", name: "باقة VIP", credits: 50000, price: 50000 }
      ],
      users: {
        "youth_1": { id: "youth_1", name: "حساب شباب تجريبي", accountType: "youth", balance: 0 },
        "regular_1": { id: "regular_1", name: "حساب عادي", accountType: "regular", balance: 0 }
      },
      orders: [],
      usedCardCodes: [],
      purchases: []
    };
    fs.writeFileSync(DB_FILE, JSON.stringify(initial, null, 2), "utf8");
  }
}

function readDb() {
  ensureDb();
  return JSON.parse(fs.readFileSync(DB_FILE, "utf8"));
}

function writeDb(db) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const tmp = DB_FILE + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify(db, null, 2), "utf8");
  fs.renameSync(tmp, DB_FILE);
}

function requireAdmin(req, res, next) {
  const token = req.headers["x-admin-token"];
  if (!token || token !== ADMIN_TOKEN) {
    return res.status(401).json({ error: "غير مصرح للأدمن" });
  }
  next();
}

function getOrCreateUser(db, userId, accountType = "youth", name = "") {
  if (!db.users[userId]) {
    db.users[userId] = {
      id: userId,
      name: name || userId,
      accountType: accountType === "youth" ? "youth" : "regular",
      balance: 0
    };
  }
  return db.users[userId];
}

app.get("/api/health", (req, res) => {
  res.json({ ok: true, service: "ruya-live-chat", wsClients: wss.clients.size });
});

app.get("/api/config", (req, res) => {
  const db = readDb();
  res.json({
    settings: db.settings,
    packages: db.packages
  });
});

app.get("/api/wallet/:userId", (req, res) => {
  const db = readDb();
  const user = getOrCreateUser(db, req.params.userId, req.query.accountType || "youth");
  writeDb(db);
  const orders = db.orders.filter((o) => o.userId === user.id).slice(-30).reverse();
  const purchases = db.purchases.filter((p) => p.userId === user.id).slice(-30).reverse();
  res.json({ user, orders, purchases });
});

app.post("/api/topup/card", (req, res) => {
  const { userId, accountType, carrier, cardCode, amountIqD } = req.body || {};
  if (!userId || !carrier || !cardCode || !amountIqD) {
    return res.status(400).json({ error: "يرجى إدخال جميع الحقول المطلوبة" });
  }
  const db = readDb();
  const user = getOrCreateUser(db, String(userId).trim(), accountType);
  if (user.accountType !== "youth") {
    return res.status(403).json({ error: "هذه الميزة متاحة فقط لحسابات الشباب" });
  }

  const normalizedCarrier = String(carrier).toLowerCase();
  if (!["asia", "zain"].includes(normalizedCarrier)) {
    return res.status(400).json({ error: "نوع الكارت يجب أن يكون Asia أو Zain" });
  }

  const cleanCode = String(cardCode).replace(/\s+/g, "").trim();
  if (cleanCode.length < 6) {
    return res.status(400).json({ error: "رقم الكارت غير صحيح" });
  }

  const codeHash = crypto.createHash("sha256").update(normalizedCarrier + ":" + cleanCode).digest("hex");
  if (db.usedCardCodes.includes(codeHash)) {
    return res.status(409).json({ error: "تم استخدام رقم الكارت هذا مسبقاً" });
  }

  const pendingCount = db.orders.filter((o) => o.userId === user.id && o.status === "pending").length;
  if (pendingCount >= 2) {
    return res.status(429).json({ error: "لديك طلبات معلقة بانتظار الموافقة (الحد الأقصى 2)" });
  }

  const amount = Number(amountIqD);
  if (!Number.isFinite(amount) || amount <= 0) {
    return res.status(400).json({ error: "قيمة الكارت غير صالحة" });
  }

  const credits = Math.round(amount * (db.settings.cardRateIqDPerCredit || 1));
  const order = {
    id: "CRD_" + Date.now() + "_" + crypto.randomBytes(3).toString("hex"),
    userId: user.id,
    method: "card",
    carrier: normalizedCarrier,
    cardCodeMasked: cleanCode.slice(0, 3) + "****" + cleanCode.slice(-3),
    codeHash,
    amountIqD: amount,
    credits,
    status: "pending",
    rejectReason: "",
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString()
  };

  db.usedCardCodes.push(codeHash);
  db.orders.push(order);
  writeDb(db);
  sendWs(user.id, { type: "order_created", order });
  res.json({ ok: true, order });
});

app.post("/api/topup/usdt", (req, res) => {
  const { userId, accountType, network, amountUsd, txHash } = req.body || {};
  if (!userId || !amountUsd || !txHash) {
    return res.status(400).json({ error: "يرجى إدخال المبلغ ورقم العملية (TxID)" });
  }
  const db = readDb();
  const user = getOrCreateUser(db, String(userId).trim(), accountType);
  if (user.accountType !== "youth") {
    return res.status(403).json({ error: "هذه الميزة متاحة فقط لحسابات الشباب" });
  }

  const cleanTx = String(txHash).trim();
  if (db.orders.some((o) => o.method === "usdt" && o.txHash === cleanTx)) {
    return res.status(409).json({ error: "رقم العملية TxID مسجل مسبقاً" });
  }

  const usd = Number(amountUsd);
  if (!Number.isFinite(usd) || usd <= 0) {
    return res.status(400).json({ error: "مبلغ USDT غير صالح" });
  }

  const credits = Math.round(usd * (db.settings.usdtRateCreditPerUsd || 1000));
  const order = {
    id: "USDT_" + Date.now() + "_" + crypto.randomBytes(3).toString("hex"),
    userId: user.id,
    method: "usdt",
    network: network || db.settings.usdtNetwork || "TRC20",
    amountUsd: usd,
    txHash: cleanTx,
    credits,
    status: "pending",
    rejectReason: "",
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString()
  };

  db.orders.push(order);
  writeDb(db);
  sendWs(user.id, { type: "order_created", order });
  res.json({ ok: true, order });
});

app.post("/api/packages/buy", (req, res) => {
  const { userId, packageId } = req.body || {};
  const db = readDb();
  const user = db.users[userId];
  if (!user) return res.status(404).json({ error: "المستخدم غير موجود" });
  if (user.accountType !== "youth") {
    return res.status(403).json({ error: "الشراء من الرصيد الداخلي متاح لحسابات الشباب فقط" });
  }
  const pkg = db.packages.find((p) => p.id === packageId);
  if (!pkg) return res.status(404).json({ error: "الباقة غير موجودة" });
  if (user.balance < pkg.price) {
    return res.status(400).json({ error: "رصيدك غير كافٍ لشراء هذه الباقة" });
  }

  user.balance -= pkg.price;
  const purchase = {
    id: "BUY_" + Date.now() + "_" + crypto.randomBytes(3).toString("hex"),
    userId: user.id,
    packageId: pkg.id,
    packageName: pkg.name,
    price: pkg.price,
    credits: pkg.credits,
    createdAt: new Date().toISOString()
  };
  db.purchases.push(purchase);
  writeDb(db);
  sendWs(user.id, { type: "balance_updated", balance: user.balance, purchase });
  res.json({ ok: true, balance: user.balance, purchase });
});

// Admin endpoints
app.get("/api/admin/orders", requireAdmin, (req, res) => {
  const db = readDb();
  res.json({ orders: [...db.orders].reverse(), settings: db.settings });
});

app.post("/api/admin/settings", requireAdmin, (req, res) => {
  const db = readDb();
  const { usdtAddress, usdtNetwork, usdtQrUrl, approvalEtaMinutes, cardRateIqDPerCredit, usdtRateCreditPerUsd } = req.body || {};
  if (typeof usdtAddress === "string") db.settings.usdtAddress = usdtAddress.trim();
  if (typeof usdtNetwork === "string") db.settings.usdtNetwork = usdtNetwork.trim();
  if (typeof usdtQrUrl === "string") db.settings.usdtQrUrl = usdtQrUrl.trim();
  if (approvalEtaMinutes) db.settings.approvalEtaMinutes = Number(approvalEtaMinutes);
  if (cardRateIqDPerCredit) db.settings.cardRateIqDPerCredit = Number(cardRateIqDPerCredit);
  if (usdtRateCreditPerUsd) db.settings.usdtRateCreditPerUsd = Number(usdtRateCreditPerUsd);
  writeDb(db);
  res.json({ ok: true, settings: db.settings });
});

app.post("/api/admin/orders/:id/approve", requireAdmin, (req, res) => {
  const db = readDb();
  const order = db.orders.find((o) => o.id === req.params.id);
  if (!order) return res.status(404).json({ error: "الطلب غير موجود" });
  if (order.status !== "pending") {
    return res.status(409).json({ error: "تمت معالجة هذا الطلب مسبقاً" });
  }

  const user = getOrCreateUser(db, order.userId, "youth");
  const customCredits = req.body && req.body.credits ? Number(req.body.credits) : order.credits;
  user.balance += customCredits;
  order.credits = customCredits;
  order.status = "approved";
  order.updatedAt = new Date().toISOString();

  writeDb(db);
  sendWs(user.id, { type: "order_approved", order, balance: user.balance });
  res.json({ ok: true, order, balance: user.balance });
});

app.post("/api/admin/orders/:id/reject", requireAdmin, (req, res) => {
  const db = readDb();
  const order = db.orders.find((o) => o.id === req.params.id);
  if (!order) return res.status(404).json({ error: "الطلب غير موجود" });
  if (order.status !== "pending") {
    return res.status(409).json({ error: "تمت معالجة هذا الطلب مسبقاً" });
  }

  order.status = "rejected";
  order.rejectReason = (req.body && req.body.reason) || "الكارت أو التحويل غير صحيح";
  order.updatedAt = new Date().toISOString();

  writeDb(db);
  sendWs(order.userId, { type: "order_rejected", order });
  res.json({ ok: true, order });
});

server.listen(PORT, () => {
  console.log("Ruya live chat & top-up server running on port " + PORT);
});
