// 두 페이지가 함께 쓰는 도우미

/** DOM 요소를 만든다. 문자열 자식은 항상 textContent로 넣어 HTML 주입을 막는다. */
function h(tag, attrs, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === false || v == null) continue;
    if (k === "class") el.className = v;
    else if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else if (k in el && typeof v !== "string") el[k] = v;
    else el.setAttribute(k, v === true ? "" : v);
  }
  for (const c of children.flat()) {
    if (c == null || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return el;
}

const API_BASE = (window.MUP_CONFIG?.API_BASE || "").replace(/\/+$/, "");

function meetupPageHref(id) {
  if (window.MUP_CONFIG?.PAGES_MODE) return "./meetup.html?id=" + encodeURIComponent(id);
  return "/m/" + encodeURIComponent(id);
}

function meetupPageUrl(id) {
  if (window.MUP_CONFIG?.PAGES_MODE) return new URL(meetupPageHref(id), location.href).href;
  return `${location.origin}${meetupPageHref(id)}`;
}

async function api(method, path, body, headers = {}) {
  const res = await fetch(API_BASE + path, {
    method,
    headers: { "Content-Type": "application/json", ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  let data = null;
  try { data = await res.json(); } catch { /* 본문 없음 */ }
  if (!res.ok) {
    let msg = "요청을 처리하지 못했습니다";
    if (data && typeof data.detail === "string") msg = data.detail;
    else if (data && Array.isArray(data.detail) && data.detail[0]) {
      msg = String(data.detail[0].msg || msg).replace(/^Value error, /, "");
    }
    const err = new Error(msg);
    err.status = res.status;
    throw err;
  }
  return data;
}

// 이 기기에 저장하는 값: 모임장 토큰, 참가자 토큰, 최근 본 모임
const store = {
  get(key) { try { return localStorage.getItem("mup:" + key); } catch { return null; } },
  set(key, v) { try { localStorage.setItem("mup:" + key, v); } catch { /* 저장 불가 */ } },
  del(key) { try { localStorage.removeItem("mup:" + key); } catch { /* 저장 불가 */ } },
};

function rememberMeetup(id, title) {
  let list = [];
  try { list = JSON.parse(store.get("recent") || "[]"); } catch { list = []; }
  list = list.filter((x) => x.id !== id);
  list.unshift({ id, title });
  store.set("recent", JSON.stringify(list.slice(0, 10)));
}

function recentMeetups() {
  try { return JSON.parse(store.get("recent") || "[]"); } catch { return []; }
}

let toastTimer;
function toast(msg) {
  let el = document.getElementById("toast");
  if (!el) {
    el = h("div", { id: "toast", class: "toast", role: "status" });
    document.body.append(el);
  }
  el.textContent = msg;
  el.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove("show"), 2200);
}

async function copyText(text, okMsg) {
  try {
    await navigator.clipboard.writeText(text);
    toast(okMsg || "복사했어요");
  } catch {
    window.prompt("아래 링크를 복사하세요", text);
  }
}

const DOW = ["일", "월", "화", "수", "목", "금", "토"];

/** "2026-12-24" → "12월 24일 (목)" */
function fmtDate(iso) {
  const [y, m, d] = iso.split("-").map(Number);
  const dt = new Date(y, m - 1, d);
  return `${m}월 ${d}일 (${DOW[dt.getDay()]})`;
}

function todayIso() {
  const t = new Date();
  return isoOf(t.getFullYear(), t.getMonth(), t.getDate());
}

function isoOf(y, m0, d) {
  return `${y}-${String(m0 + 1).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}
