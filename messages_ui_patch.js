// ربط صندوق الرسائل بـ /api/messages مع الحفاظ على المحادثات المفتوحة ونافذة الدردشة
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

  window.RuyaMessages = {
    fetchMessages: fetchInboxMessages,
    refresh: async function () {
      if (typeof window.syncMessagesFromServer === "function") {
        await window.syncMessagesFromServer();
      }
      if (typeof window.renderMessagesList === "function") {
        await window.renderMessagesList();
      }
    }
  };
})();
