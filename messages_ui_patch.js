// ربط خانة الرسائل بـ /api/messages بحيث تكون فارغة افتراضياً للبنات وللحسابات غير الجديدة،
// وتعرض الرسائل الترحيبية الواردة من حسابات البنات المسجلة عند تسجيل حساب شاب جديد (حتى 15 حساباً).
(function initMessagesInbox() {
  const apiBase = window.location.origin.startsWith("http")
    ? window.location.origin
    : "http://localhost:3000";

  function escapeHtml(str) {
    return String(str || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function getAuthToken() {
    return localStorage.getItem("ruya_token") || localStorage.getItem("token") || "";
  }

  function getCurrentUser() {
    try {
      const raw = localStorage.getItem("ruya_user");
      return raw ? JSON.parse(raw) : null;
    } catch {
      return null;
    }
  }

  async function fetchInboxMessages() {
    const token = getAuthToken();
    const user = getCurrentUser();
    const query = user?.userId ? `?userId=${encodeURIComponent(user.userId)}` : "";
    const headers = token ? { Authorization: `Bearer ${token}` } : {};

    if (!token && !user?.userId) return [];

    try {
      const res = await fetch(`${apiBase}/api/messages${query}`, { headers });
      if (!res.ok) return [];
      const data = await res.json();
      return Array.isArray(data.messages) ? data.messages : [];
    } catch {
      return [];
    }
  }

  function renderEmptyInbox(container) {
    if (!container) return;
    container.innerHTML = `
      <div class="text-center py-12 px-4 text-slate-400" style="text-align:center; padding:32px 16px; color:#8b7886;">
        <div class="text-3xl mb-2" style="font-size:2rem; margin-bottom:8px;">✉️</div>
        <div class="text-sm font-bold text-slate-600" style="font-size:0.95rem; font-weight:800; color:#3b2d38;">لا توجد رسائل حالياً</div>
        <div class="text-xs mt-1" style="font-size:0.82rem; margin-top:4px;">صندوق الرسائل فارغ</div>
      </div>
    `;
  }

  function renderInboxList(container, messages) {
    if (!container) return;
    if (!messages || messages.length === 0) {
      renderEmptyInbox(container);
      return;
    }

    container.innerHTML = messages
      .map((m) => {
        const safeName = escapeHtml(m.senderName || "حساب بنت");
        const safeText = escapeHtml(m.text || "");
        const avatarHtml = m.senderAvatar
          ? `<img src="${escapeHtml(m.senderAvatar)}" alt="${safeName}" style="width:44px; height:44px; border-radius:999px; object-fit:cover; border:1px solid #f7c4da; flex-shrink:0;">`
          : `<div style="width:44px; height:44px; border-radius:999px; background:#fce4ee; color:#b81860; font-weight:900; display:flex; align-items:center; justify-content:center; font-size:1rem; flex-shrink:0;">${safeName[0] || "ب"}</div>`;

        const badgeHtml = m.senderVerified
          ? `<span style="font-size:0.72rem; background:#e6f9ef; color:#0e7a43; padding:2px 7px; border-radius:999px; font-weight:800; margin-right:6px;">موثقة ✓</span>`
          : "";

        const unreadHtml = m.unread
          ? `<span style="display:inline-block; width:8px; height:8px; border-radius:999px; background:#e02478; margin-left:5px;"></span>`
          : "";

        return `
          <div style="display:flex; align-items:center; justify-content:space-between; gap:12px; padding:12px 14px; background:#fff8fb; border-radius:16px; border:1px solid #edd7e1;">
            <div style="display:flex; align-items:center; gap:10px; min-width:0;">
              ${avatarHtml}
              <div style="min-width:0;">
                <div style="font-size:0.88rem; font-weight:900; color:#1f1720; white-space:nowrap; overflow:hidden; text-overflow:ellipsis;">
                  ${safeName}${badgeHtml}
                </div>
                <div style="font-size:0.82rem; color:#6e5d6a; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; margin-top:2px;">${safeText}</div>
              </div>
            </div>
            <div style="font-size:0.75rem; color:#8b7886; flex-shrink:0; display:flex; align-items:center;">
              ${unreadHtml}
              <span>${new Date(m.createdAt || Date.now()).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}</span>
            </div>
          </div>
        `;
      })
      .join("");
  }

  window.RuyaMessages = {
    refresh: async function (selector = "#messages-list") {
      const container = document.querySelector(selector);
      if (!container) return;
      const msgs = await fetchInboxMessages();
      renderInboxList(container, msgs);
    }
  };

  document.addEventListener("DOMContentLoaded", () => {
    window.RuyaMessages.refresh();
  });
})();
