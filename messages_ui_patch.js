
// ربط خانة الرسائل بـ /api/messages بحيث تكون فارغة افتراضياً للبنات وللحسابات غير الجديدة،
// وتعرض الرسائل الترحيبية الواردة من حسابات البنات المسجلة عند تسجيل حساب شاب جديد.
(function initMessagesInbox() {
  const apiBase = window.location.origin.startsWith("http")
    ? window.location.origin
    : "http://localhost:3000";

  function getAuthToken() {
    return localStorage.getItem("ruya_token") || localStorage.getItem("token") || "";
  }

  async function fetchInboxMessages() {
    const token = getAuthToken();
    if (!token) return [];
    try {
      const res = await fetch(`${apiBase}/api/messages`, {
        headers: { Authorization: `Bearer ${token}` }
      });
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
      <div class="text-center py-12 px-4 text-slate-400">
        <div class="text-3xl mb-2">✉️</div>
        <div class="text-sm font-bold text-slate-600">لا توجد رسائل حالياً</div>
        <div class="text-xs mt-1">صندوق الرسائل فارغ</div>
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
        const avatarHtml = m.senderAvatar
          ? `<img src="${m.senderAvatar}" alt="${m.senderName}" class="w-11 h-11 rounded-full object-cover border border-pink-200">`
          : `<div class="w-11 h-11 rounded-full bg-pink-100 text-pink-700 font-black flex items-center justify-center text-base">${(m.senderName || "ب")[0]}</div>`;

        const badgeHtml = m.senderVerified
          ? `<span class="text-[10px] bg-emerald-100 text-emerald-700 px-1.5 py-0.5 rounded-full font-bold mr-1">موثقة ✓</span>`
          : "";

        const unreadHtml = m.unread
          ? `<span class="inline-block w-2 h-2 rounded-full bg-rose-500 ml-1"></span>`
          : "";

        return `
          <div class="flex items-center justify-between gap-3 p-3.5 bg-white rounded-2xl border border-slate-100 shadow-sm">
            <div class="flex items-center gap-3 min-w-0">
              ${avatarHtml}
              <div class="min-w-0">
                <div class="text-xs font-black text-slate-900 truncate">
                  ${m.senderName || "حساب بنت"}${badgeHtml}
                </div>
                <div class="text-xs text-slate-600 truncate mt-0.5">${m.text || ""}</div>
              </div>
            </div>
            <div class="text-[11px] text-slate-400 shrink-0 flex items-center">
              ${unreadHtml}
              <span>${new Date(m.createdAt || Date.now()).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}</span>
            </div>
          </div>
        `;
      })
      .join("");
  }

  window.RuyaMessages = {
    refresh: async function (selector = "#messages-list-container, #messages-list, [data-messages-inbox]") {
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
