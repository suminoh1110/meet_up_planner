const form = document.getElementById("create");
const err = document.getElementById("err");

form.addEventListener("submit", async (e) => {
  e.preventDefault();
  err.textContent = "";
  const btn = form.querySelector("button");
  btn.disabled = true;
  try {
    const title = document.getElementById("title").value;
    const note = document.getElementById("note").value;
    const res = await api("POST", "/api/meetups", { title, note });
    store.set("admin:" + res.id, res.admin_token);
    rememberMeetup(res.id, title.trim());
    location.href = "/m/" + encodeURIComponent(res.id);
  } catch (ex) {
    err.textContent = ex.message;
    btn.disabled = false;
  }
});

const recent = recentMeetups();
if (recent.length) {
  document.getElementById("recent-card").classList.remove("hidden");
  const box = document.getElementById("recent");
  for (const m of recent) {
    box.append(h("a", { href: "/m/" + encodeURIComponent(m.id) }, m.title || m.id));
  }
}
