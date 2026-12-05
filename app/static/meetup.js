// 모임 페이지: 날짜·장소 올리기 → 중복 투표 → 확정

const meetupId = new URLSearchParams(location.search).get("id") ||
  decodeURIComponent(location.pathname.split("/").filter(Boolean)[1] || "");
const $ = (id) => document.getElementById(id);

// 링크로 받은 토큰(#admin=..., #me=...)은 이 기기에 저장하고 주소창에서 지운다.
(function takeHashTokens() {
  const params = new URLSearchParams(location.hash.slice(1));
  if (params.get("admin")) store.set("admin:" + meetupId, params.get("admin"));
  if (params.get("me")) store.set("me:" + meetupId, params.get("me"));
  if (location.hash) history.replaceState(null, "", location.pathname + location.search);
})();

const adminToken = () => store.get("admin:" + meetupId);
const myToken = () => store.get("me:" + meetupId);

let state = null;          // 서버에서 받은 모임 상태
let draft = new Map();     // 내 날짜 → { time_note, places[] } (저장 전 편집본)
let dirty = false;
let voteDraft = new Set(); // "날짜|장소"
let vdirty = false;
let viewYear, viewMonth;   // 캘린더에 보이는 달 (month는 0부터)

const key = (date, place) => date + "|" + place;

function authHeaders() {
  const hd = {};
  if (myToken()) hd["X-Participant-Token"] = myToken();
  if (adminToken()) hd["X-Admin-Token"] = adminToken();
  return hd;
}

async function load({ force = false } = {}) {
  try {
    const data = await api("GET", "/api/meetups/" + encodeURIComponent(meetupId), undefined, authHeaders());
    state = data;
    if (state.me === null && myToken()) store.del("me:" + meetupId); // 토큰이 더 이상 유효하지 않음
    if (!dirty || force || state.phase !== "collect") {
      draft = new Map((state.me?.entries || []).map((e) => [e.date, { time_note: e.time_note, places: [...e.places] }]));
      dirty = false;
    }
    if (!vdirty || force || state.phase !== "vote") {
      voteDraft = new Set((state.me?.votes || []).map((v) => key(v.date, v.place)));
      vdirty = false;
    }
    rememberMeetup(state.id, state.title);
    render();
  } catch (ex) {
    $("loading").classList.add("hidden");
    const box = $("fatal");
    box.replaceChildren(
      h("h2", {}, ex.status === 404 ? "모임을 찾을 수 없어요" : "불러오지 못했어요"),
      h("p", { class: "muted" }, ex.message),
      h("a", { href: window.MUP_CONFIG?.PAGES_MODE ? "./" : "/" }, "처음으로"),
    );
    box.classList.remove("hidden");
  }
}

// ---------- 그리기 ----------

function render() {
  $("loading").classList.add("hidden");
  $("page").classList.remove("hidden");
  document.title = state.title + " · meet_up_planner";
  $("title").textContent = state.title;
  $("note").textContent = state.note;
  $("note").classList.toggle("hidden", !state.note);

  const order = ["collect", "vote", "done"];
  const idx = order.indexOf(state.phase);
  for (const li of $("steps").children) {
    const i = order.indexOf(li.dataset.phase);
    li.className = i === idx ? "on" : i < idx ? "past" : "";
  }

  renderPeople();
  renderFinal();

  const joined = !!state.me;
  $("join").classList.toggle("hidden", joined || state.phase === "done");
  $("collect").classList.toggle("hidden", !(joined && state.phase === "collect"));
  $("vote").classList.toggle("hidden", state.phase !== "vote");
  if (state.phase === "collect" && joined) { renderCalendar(); renderEntries(); }
  if (state.phase === "vote") renderVote();
  renderOverview();
  renderAdmin();

  $("me-line").replaceChildren(
    ...(joined
      ? [
          `${state.me.name}(으)로 참가 중 · `,
          h("button", { class: "ghost", style: "padding:0;text-decoration:underline", onclick: () =>
            copyText(`${meetupPageUrl(meetupId)}#me=${encodeURIComponent(myToken())}`,
              "내 링크를 복사했어요. 본인만 쓰세요") }, "다른 기기에서 이어서 하기 링크 복사"),
        ]
      : []),
  );
}

function renderPeople() {
  const ps = state.participants;
  $("pcount").textContent = ps.length ? `${ps.length}명` : "";
  const box = $("people");
  if (!ps.length) {
    box.replaceChildren(h("span", { class: "muted small" }, "아직 아무도 참가하지 않았어요. 초대 링크를 보내 보세요."));
    $("pstatus").textContent = "";
    return;
  }
  const doneKey = state.phase === "collect" ? "submitted" : "voted";
  const doneCount = ps.filter((p) => p[doneKey]).length;
  $("pstatus").textContent =
    state.phase === "collect" ? `${doneCount}/${ps.length}명 올림` :
    state.phase === "vote" ? `${doneCount}/${ps.length}명 투표` : "";
  box.replaceChildren(
    ...ps.map((p) =>
      h("span", { class: "chip" + (state.phase !== "done" && p[doneKey] ? " ok" : "") + (state.me?.name === p.name ? " me" : "") },
        p.name, state.phase !== "done" && p[doneKey] ? " ✓" : ""),
    ),
  );
}

function renderFinal() {
  const box = $("final");
  if (state.phase !== "done" || !state.final) { box.classList.add("hidden"); return; }
  const f = state.final;
  const day = state.dates.find((d) => d.date === f.date);
  const cand = state.candidates.find((c) => c.date === f.date && c.place === f.place);
  const times = (day?.people || []).filter((p) => p.time_note).map((p) => `${p.name}: ${p.time_note}`);
  box.replaceChildren(
    h("div", { class: "muted" }, "약속이 정해졌어요 🎉"),
    h("div", { class: "big" }, fmtDate(f.date)),
    h("div", { class: "big", style: "font-size:1.25rem" }, f.place),
    cand ? h("p", { class: "muted", style: "margin-top:10px" }, `함께 가능한 사람: ${cand.voters.join(", ") || "-"}`) : null,
    times.length ? h("p", { class: "muted small" }, `시간 메모 — ${times.join(" · ")}`) : null,
  );
  box.classList.remove("hidden");
}

function othersOn(date) {
  const d = state.dates.find((x) => x.date === date);
  return (d?.people || []).filter((p) => p.name !== state.me?.name);
}

function renderCalendar() {
  if (viewYear === undefined) {
    const first = [...draft.keys()].sort()[0] || state.dates[0]?.date;
    const base = first && first >= todayIso() ? first : todayIso();
    viewYear = Number(base.slice(0, 4));
    viewMonth = Number(base.slice(5, 7)) - 1;
  }
  $("month").textContent = `${viewYear}년 ${viewMonth + 1}월`;
  const today = todayIso();
  const total = Math.max(state.participants.length, 1);
  const startDow = new Date(viewYear, viewMonth, 1).getDay();
  const days = new Date(viewYear, viewMonth + 1, 0).getDate();

  const cells = DOW.map((d, i) => h("div", { class: "dow" + (i === 0 ? " sun" : i === 6 ? " sat" : "") }, d));
  for (let i = 0; i < startDow; i++) cells.push(h("div", { class: "day blank" }));
  for (let d = 1; d <= days; d++) {
    const iso = isoOf(viewYear, viewMonth, d);
    const mine = draft.has(iso);
    const count = othersOn(iso).length + (mine ? 1 : 0);
    const ratio = count / total;
    const past = iso < today;
    let cls = "day";
    if (past) cls += " past";
    if (mine) cls += " mine";
    if (count > 0) cls += ratio >= 1 ? " heat3" : ratio >= 0.5 ? " heat2" : " heat1";
    if (iso === today) cls += " today";
    cells.push(
      h("button", {
        class: cls, type: "button", disabled: past,
        "aria-pressed": mine ? "true" : "false",
        "aria-label": `${fmtDate(iso)}${count ? `, ${count}명 가능` : ""}`,
        onclick: () => toggleDate(iso),
      }, String(d), h("span", { class: "cnt" }, count ? `${count}명` : "")),
    );
  }
  $("cal").replaceChildren(...cells);
}

function toggleDate(iso) {
  if (draft.has(iso)) {
    const e = draft.get(iso);
    if ((e.places.length || e.time_note) && !confirm(`${fmtDate(iso)}에 적은 시간·장소도 함께 지울까요?`)) return;
    draft.delete(iso);
  } else {
    draft.set(iso, { time_note: "", places: [] });
  }
  markDirty();
  renderCalendar();
  renderEntries();
}

function markDirty() {
  dirty = true;
  showDirty();
}

function showDirty() {
  $("dirty").textContent = dirty ? "저장하지 않은 변경이 있어요" : "";
  $("save-bar").classList.toggle("idle", !dirty);
}

function renderEntries() {
  const dates = [...draft.keys()].sort();
  $("entries-empty").classList.toggle("hidden", dates.length > 0);
  showDirty();
  $("entries").replaceChildren(...dates.map(renderEntry));
}

function renderEntry(date) {
  const e = draft.get(date);
  const input = h("input", { type: "text", maxlength: "60", placeholder: "장소 (예: 대전역, 강남역 근처)", class: "grow" });
  const add = (value) => {
    const v = (value ?? input.value).replace(/\s+/g, " ").trim();
    if (!v) return;
    if (e.places.includes(v)) { toast("이미 있는 장소예요"); return; }
    if (e.places.length >= 5) { toast("날짜마다 장소는 5개까지예요"); return; }
    e.places.push(v);
    markDirty();
    renderEntries();
  };
  input.addEventListener("keydown", (ev) => {
    if (ev.key === "Enter" && !ev.isComposing) { ev.preventDefault(); add(); }
  });

  // 같은 날짜에 다른 친구가 올린 장소는 한 번에 추가할 수 있게 보여준다
  const day = state.dates.find((d) => d.date === date);
  const suggestions = (day?.places || []).map((p) => p.place).filter((p) => !e.places.includes(p));
  const others = othersOn(date);

  return h("div", { class: "entry" },
    h("div", { class: "entry-head" },
      h("strong", {}, fmtDate(date)),
      h("span", { class: "muted small grow" }, others.length ? `다른 친구 ${others.length}명도 가능` : ""),
      h("button", { class: "ghost danger", type: "button", onclick: () => toggleDate(date) }, "빼기"),
    ),
    h("div", { class: "row" },
      h("input", {
        type: "text", maxlength: "40", class: "grow", value: e.time_note,
        placeholder: "가능한 시간 (선택, 예: 오후 3시 이후)",
        oninput: (ev) => { e.time_note = ev.target.value; markDirty(); },
      }),
    ),
    h("div", { class: "chips", style: "margin-top:8px" },
      ...e.places.map((p) =>
        h("span", { class: "chip ok" }, p,
          h("button", { type: "button", "aria-label": `${p} 삭제`, onclick: () => {
            e.places = e.places.filter((x) => x !== p); markDirty(); renderEntries();
          } }, "×")),
      ),
    ),
    h("div", { class: "row" }, input, h("button", { type: "button", onclick: () => add() }, "장소 추가")),
    suggestions.length
      ? h("div", { class: "row small", style: "margin-top:6px" },
          h("span", { class: "muted" }, "친구들이 올린 곳:"),
          ...suggestions.map((s) => h("button", { type: "button", class: "chip", style: "border:0", onclick: () => add(s) }, "+ " + s)))
      : null,
  );
}

function renderVote() {
  const total = state.participants.length;
  const byDate = new Map();
  for (const c of state.candidates) {
    if (!byDate.has(c.date)) byDate.set(c.date, []);
    byDate.get(c.date).push(c);
  }
  const top = state.candidates[0];
  const topVotes = top ? top.voters.length : 0;
  const isAdmin = state.is_admin;
  const canVote = !!state.me;

  const blocks = [...byDate.keys()].sort().map((date) => {
    const day = state.dates.find((d) => d.date === date);
    return h("div", { class: "date-block" },
      h("div", { class: "date-title" },
        h("h3", { style: "margin:0" }, fmtDate(date)),
        h("span", { class: "muted small" }, `${day ? day.people.length : 0}명이 가능한 날`),
      ),
      ...byDate.get(date).map((c) => {
        const k = key(c.date, c.place);
        const checked = voteDraft.has(k);
        const n = c.voters.length;
        const box = h("input", {
          type: "checkbox", checked, disabled: !canVote,
          "aria-label": `${fmtDate(c.date)} ${c.place}`,
          onchange: (ev) => {
            ev.target.checked ? voteDraft.add(k) : voteDraft.delete(k);
            vdirty = true;
            renderVote();
          },
        });
        return h("label", { class: "cand" + (checked ? " checked" : ""), style: "font-weight:400;margin:8px 0 0" },
          box,
          h("div", { class: "body" },
            h("div", {},
              h("span", { class: "place" }, c.place),
              total > 0 && n === total ? h("span", { class: "badge" }, "전원 가능") : null,
              n > 0 && n === topVotes ? h("span", { class: "badge", style: "background:var(--brand-soft);color:var(--brand)" }, "최다 득표") : null,
            ),
            h("div", { class: "bar" }, h("i", { style: `width:${total ? (n / total) * 100 : 0}%` })),
            h("div", { class: "muted small" },
              `${n}/${total}표`, n ? ` · ${c.voters.join(", ")}` : "",
              ` · 제안: ${c.proposers.join(", ")}`),
          ),
          isAdmin
            ? h("button", { type: "button", onclick: (ev) => { ev.preventDefault(); finalize(c); } }, "이걸로 확정")
            : null,
        );
      }),
    );
  });

  $("cands").replaceChildren(
    ...(blocks.length ? blocks : [h("p", { class: "muted" }, "장소 후보가 없어요.")]),
  );
  $("vote-bar").classList.toggle("hidden", !canVote);
  $("vote-bar").classList.toggle("idle", !vdirty);
  $("vdirty").textContent = vdirty ? `${voteDraft.size}곳 선택 · 저장하지 않았어요` : `${voteDraft.size}곳 선택`;
}

function renderOverview() {
  const total = state.participants.length;
  const show = state.phase === "collect" || state.phase === "done";
  $("overview-card").classList.toggle("hidden", !show || !state.dates.length);
  if (!show) return;
  $("overview").replaceChildren(
    ...state.dates.map((d) =>
      h("div", { class: "date-block" },
        h("div", { class: "date-title" },
          h("h3", { style: "margin:0" }, fmtDate(d.date)),
          h("span", { class: "muted small" }, `${d.people.length}/${total}명 가능`),
        ),
        h("p", { class: "small" }, d.people.map((p) => (p.time_note ? `${p.name}(${p.time_note})` : p.name)).join(", ")),
        ...d.places.map((p) =>
          h("div", { class: "place-line" }, "📍 ", p.place, " ", h("span", { class: "muted" }, `— ${p.proposers.join(", ")}`))),
        d.places.length ? null : h("div", { class: "muted small" }, "아직 장소 후보가 없어요"),
      ),
    ),
  );
}

function renderAdmin() {
  const box = $("admin");
  box.classList.toggle("hidden", !state.is_admin);
  if (!state.is_admin) return;
  const ps = state.participants;
  const body = [];
  if (state.phase === "collect") {
    const done = ps.filter((p) => p.submitted).length;
    body.push(
      h("p", {}, `${ps.length}명 중 ${done}명이 날짜·장소를 올렸어요. 모두 올리면 투표를 시작하세요.`),
      h("button", { class: "primary", disabled: state.candidates.length === 0, onclick: () => {
        const missing = ps.filter((p) => !p.submitted).map((p) => p.name);
        if (missing.length && !confirm(`아직 안 올린 사람: ${missing.join(", ")}\n그래도 투표를 시작할까요?`)) return;
        changePhase("vote");
      } }, "투표 시작하기"),
      state.candidates.length === 0 ? h("p", { class: "muted small" }, "장소 후보가 하나 이상 있어야 투표를 열 수 있어요.") : null,
    );
  } else if (state.phase === "vote") {
    const done = ps.filter((p) => p.voted).length;
    body.push(
      h("p", {}, `${ps.length}명 중 ${done}명이 투표했어요. 후보 옆 ‘이걸로 확정’을 누르면 약속이 정해져요.`),
      h("button", { onclick: () => {
        if (confirm("날짜·장소 올리기 단계로 돌아갈까요? 지금까지의 투표는 남아 있어요.")) changePhase("collect");
      } }, "날짜·장소 다시 받기"),
    );
  } else {
    body.push(
      h("p", {}, "약속이 확정됐어요."),
      h("button", { onclick: () => {
        if (confirm("확정을 취소하고 투표 단계로 돌아갈까요?")) changePhase("vote");
      } }, "확정 취소"),
    );
  }
  $("admin-body").replaceChildren(...body);
}

// ---------- 동작 ----------

async function changePhase(phase) {
  try {
    await api("POST", `/api/meetups/${encodeURIComponent(meetupId)}/phase`, { phase }, authHeaders());
    await load({ force: true });
  } catch (ex) { toast(ex.message); }
}

async function finalize(c) {
  if (!confirm(`${fmtDate(c.date)} · ${c.place}(으)로 확정할까요?`)) return;
  try {
    await api("POST", `/api/meetups/${encodeURIComponent(meetupId)}/final`, { date: c.date, place: c.place }, authHeaders());
    await load({ force: true });
    window.scrollTo({ top: 0, behavior: "smooth" });
  } catch (ex) { toast(ex.message); }
}

$("join-form").addEventListener("submit", async (ev) => {
  ev.preventDefault();
  $("join-err").textContent = "";
  try {
    const res = await api("POST", `/api/meetups/${encodeURIComponent(meetupId)}/participants`, { name: $("join-name").value });
    store.set("me:" + meetupId, res.token);
    await load({ force: true });
    toast(`${res.name}님, 환영해요!`);
  } catch (ex) { $("join-err").textContent = ex.message; }
});

$("save").addEventListener("click", async () => {
  const entries = [...draft.entries()].sort(([a], [b]) => a.localeCompare(b))
    .map(([date, e]) => ({ date, time_note: e.time_note, places: e.places }));
  const btn = $("save");
  btn.disabled = true;
  try {
    await api("PUT", `/api/meetups/${encodeURIComponent(meetupId)}/me`, { entries }, authHeaders());
    dirty = false;
    await load({ force: true });
    toast(entries.length ? "저장했어요" : "모든 날짜를 뺐어요");
  } catch (ex) { toast(ex.message); }
  btn.disabled = false;
});

$("save-votes").addEventListener("click", async () => {
  const votes = [...voteDraft].map((k) => {
    const i = k.indexOf("|");
    return { date: k.slice(0, i), place: k.slice(i + 1) };
  });
  try {
    await api("PUT", `/api/meetups/${encodeURIComponent(meetupId)}/me/votes`, { votes }, authHeaders());
    vdirty = false;
    await load({ force: true });
    toast(votes.length ? `${votes.length}곳에 투표했어요` : "투표를 모두 취소했어요");
  } catch (ex) { toast(ex.message); }
});

$("prev").addEventListener("click", () => {
  if (--viewMonth < 0) { viewMonth = 11; viewYear--; }
  renderCalendar();
});
$("next").addEventListener("click", () => {
  if (++viewMonth > 11) { viewMonth = 0; viewYear++; }
  renderCalendar();
});

$("share").addEventListener("click", () =>
  copyText(meetupPageUrl(meetupId), "초대 링크를 복사했어요"));
$("copy-admin").addEventListener("click", () =>
  copyText(`${meetupPageUrl(meetupId)}#admin=${encodeURIComponent(adminToken())}`,
    "관리 링크를 복사했어요. 친구들에게는 보내지 마세요"));
$("refresh").addEventListener("click", () => load());

window.addEventListener("beforeunload", (ev) => {
  if (dirty || vdirty) { ev.preventDefault(); ev.returnValue = ""; }
});

// 다른 친구들의 변경을 주기적으로 받아온다. 편집 중인 내용은 덮어쓰지 않는다.
setInterval(() => { if (document.visibilityState === "visible") load(); }, 20000);
document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") load(); });

load();
