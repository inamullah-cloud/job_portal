const $ = (sel, el = document) => el.querySelector(sel);
const app = $("#app");
let token = localStorage.getItem("token");
let user = null;
let applyJobId = null;

// ---------- helpers ----------
const esc = (s) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const fmtDate = (iso) => new Date(iso).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });

function toast(msg, isError = false) {
  const t = $("#toast");
  t.textContent = msg;
  t.className = "show" + (isError ? " err" : "");
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => (t.className = ""), 2800);
}

async function api(path, { method = "GET", body, form } = {}) {
  const headers = {};
  if (token) headers.Authorization = "Bearer " + token;
  let payload;
  if (form) payload = form;
  else if (body) {
    headers["Content-Type"] = "application/json";
    payload = JSON.stringify(body);
  }
  const res = await fetch("/api" + path, { method, headers, body: payload });
  if (!res.ok) {
    let msg = "Something went wrong. Try again.";
    try {
      const d = await res.json();
      msg = typeof d.detail === "string" ? d.detail : d.detail?.[0]?.msg || msg;
    } catch {}
    throw new Error(msg);
  }
  return res.status === 204 ? null : res.json();
}

function setSession(data) {
  token = data.token;
  user = data.user;
  localStorage.setItem("token", token);
}

async function logout() {
  try { await api("/logout", { method: "POST" }); } catch {}
  token = null;
  user = null;
  localStorage.removeItem("token");
  location.hash = "#/jobs";
  renderNav();
  route();
}

// ---------- nav & router ----------
function renderNav() {
  const here = location.hash || "#/jobs";
  const link = (href, label) => `<a href="${href}" class="${here === href ? "on" : ""}">${label}</a>`;
  $("#nav").innerHTML = user
    ? `${link("#/jobs", "Jobs")}${link("#/dashboard", user.role === "company" ? "My jobs" : "My applications")}
       <span class="who">${esc(user.name)}</span><button id="logoutBtn">Log out</button>`
    : `${link("#/jobs", "Jobs")}${link("#/login", "Log in")}${link("#/register", "Sign up")}`;
  const btn = $("#logoutBtn");
  if (btn) btn.onclick = logout;
}

async function route() {
  const hash = location.hash || "#/jobs";
  renderNav();
  try {
    if (hash === "#/login") return authView("login");
    if (hash === "#/register") return authView("register");
    if (hash === "#/dashboard") {
      if (!user) return (location.hash = "#/login");
      return user.role === "company" ? companyView() : applicantView();
    }
    return await jobsView();
  } catch (e) {
    app.innerHTML = `<p class="empty">${esc(e.message)}</p>`;
  }
}

// ---------- auth ----------
function authView(mode) {
  const isReg = mode === "register";
  app.innerHTML = `
    <div class="card narrow">
      <h1>${isReg ? "Create your account" : "Log in"}</h1>
      <p class="sub">${isReg ? "Choose how you will use the portal." : "Welcome back."}</p>
      <form id="authForm" novalidate>
        ${isReg ? `
        <div class="seg" role="radiogroup" aria-label="Account type">
          <label><input type="radio" name="role" value="applicant" checked><span>I'm looking for a job</span></label>
          <label><input type="radio" name="role" value="company"><span>I'm hiring</span></label>
        </div>
        <label>Name <span class="opt">(or company name)</span><input name="name" autocomplete="name" required></label>` : ""}
        <label>Email<input name="email" type="email" autocomplete="email" required></label>
        <label>Password<input name="password" type="password" autocomplete="${isReg ? "new-password" : "current-password"}" minlength="6" required></label>
        <p class="error" id="authError" role="alert"></p>
        <button class="primary" style="width:100%">${isReg ? "Create account" : "Log in"}</button>
      </form>
      <p class="switch">${isReg ? 'Already have an account? <a href="#/login">Log in</a>' : 'New here? <a href="#/register">Create an account</a>'}</p>
    </div>`;
  $("#authForm").onsubmit = async (e) => {
    e.preventDefault();
    const f = Object.fromEntries(new FormData(e.target));
    try {
      setSession(await api(isReg ? "/register" : "/login", { method: "POST", body: f }));
      location.hash = "#/dashboard";
    } catch (err) {
      $("#authError").textContent = err.message;
    }
  };
}

// ---------- jobs (public) ----------
async function jobsView() {
  app.innerHTML = `
    <h1>Open roles</h1>
    <p class="sub">Browse jobs and apply with your CV.</p>
    <input id="q" type="search" placeholder="Search by title, company or location" aria-label="Search jobs">
    <div id="list" class="list" aria-live="polite"></div>`;

  const load = async () => {
    const jobs = await api("/jobs?q=" + encodeURIComponent($("#q").value));
    $("#list").innerHTML = jobs.length
      ? jobs.map(jobCard).join("")
      : `<p class="empty">No jobs match your search.</p>`;
  };
  let timer;
  $("#q").oninput = () => { clearTimeout(timer); timer = setTimeout(load, 250); };
  $("#list").onclick = (e) => {
    const b = e.target.closest("[data-apply]");
    if (b) openApply(Number(b.dataset.apply), b.dataset.title);
  };
  await load();
}

function jobCard(j) {
  let action = "";
  if (!user) action = `<a href="#/login">Log in to apply</a>`;
  else if (user.role === "applicant")
    action = j.applied
      ? `<span class="badge applied">Applied</span>`
      : `<button class="primary" data-apply="${j.id}" data-title="${esc(j.title)}">Apply</button>`;
  return `
    <article class="card">
      <h3>${esc(j.title)}</h3>
      <p class="meta">${esc(j.company_name)} · ${esc(j.location)} · ${esc(j.job_type)} · Posted ${fmtDate(j.created_at)}</p>
      <p class="desc">${esc(j.description)}</p>
      ${action}
    </article>`;
}

// ---------- apply dialog ----------
function openApply(id, title) {
  applyJobId = id;
  $("#applyTitle").textContent = "Apply to " + title;
  $("#applyError").textContent = "";
  $("#applyForm").reset();
  $("#applyDlg").showModal();
}
$("#applyCancel").onclick = () => $("#applyDlg").close();
$("#applyForm").onsubmit = async (e) => {
  e.preventDefault();
  const file = e.target.cv.files[0];
  if (!file || !file.name.toLowerCase().endsWith(".pdf")) {
    $("#applyError").textContent = "Choose a PDF file.";
    return;
  }
  if (file.size > 5 * 1024 * 1024) {
    $("#applyError").textContent = "CV is too large. Maximum size is 5 MB.";
    return;
  }
  const btn = e.target.querySelector(".primary");
  btn.disabled = true;
  try {
    await api(`/jobs/${applyJobId}/apply`, { method: "POST", form: new FormData(e.target) });
    $("#applyDlg").close();
    toast("Application sent");
    route();
  } catch (err) {
    $("#applyError").textContent = err.message;
  } finally {
    btn.disabled = false;
  }
};

// ---------- applicant dashboard ----------
async function applicantView() {
  const apps = await api("/my/applications");
  app.innerHTML = `
    <h1>My applications</h1>
    <p class="sub">Track where each application stands.</p>
    <div class="list">${
      apps.length
        ? apps.map(trackCard).join("")
        : `<p class="empty">You have not applied yet. <a href="#/jobs">Browse open roles</a></p>`
    }</div>`;
}

const STATUS_TEXT = { applied: "Applied", shortlisted: "Shortlisted", rejected: "Not selected" };

function trackCard(a) {
  const decided = a.status !== "applied";
  const tone = a.status === "shortlisted" ? "good" : "bad";
  return `
    <article class="card">
      <div class="row between">
        <h3>${esc(a.title)}</h3>
        <span class="badge ${a.status}">${STATUS_TEXT[a.status]}</span>
      </div>
      <p class="meta">${esc(a.company_name)} · ${esc(a.location)} · Applied ${fmtDate(a.created_at)}</p>
      <div class="track" aria-label="Status: ${STATUS_TEXT[a.status]}">
        <div class="step done"><span class="dot"></span>Applied</div>
        <div class="bar ${decided ? "done" : ""}"></div>
        <div class="step ${decided ? "done " + tone : ""}"><span class="dot"></span>${decided ? STATUS_TEXT[a.status] : "Awaiting decision"}</div>
      </div>
    </article>`;
}

// ---------- company dashboard ----------
async function companyView() {
  app.innerHTML = `
    <h1>My jobs</h1>
    <p class="sub">Post roles and review who applied.</p>
    <details class="card" id="postBox">
      <summary><strong>Post a new job</strong></summary>
      <form id="jobForm" style="margin-top:1rem">
        <label>Job title<input name="title" required minlength="3" maxlength="100"></label>
        <div class="row stack-sm">
          <label style="flex:2;min-width:160px">Location<input name="location" required minlength="2" maxlength="80"></label>
          <label style="flex:1;min-width:140px">Type
            <select name="job_type"><option>Full-time</option><option>Part-time</option><option>Contract</option><option>Internship</option></select>
          </label>
        </div>
        <label>Description<textarea name="description" rows="5" required minlength="10" maxlength="4000"></textarea></label>
        <p class="error" id="jobError" role="alert"></p>
        <button class="primary">Publish job</button>
      </form>
    </details>
    <div id="myJobs" class="list"></div>`;

  $("#jobForm").onsubmit = async (e) => {
    e.preventDefault();
    try {
      await api("/jobs", { method: "POST", body: Object.fromEntries(new FormData(e.target)) });
      toast("Job published");
      companyView();
    } catch (err) {
      $("#jobError").textContent = err.message;
    }
  };

  const jobs = await api("/my/jobs");
  const box = $("#myJobs");
  box.innerHTML = jobs.length
    ? jobs.map((j) => `
      <article class="card" data-job="${j.id}">
        <h3>${esc(j.title)}</h3>
        <p class="meta">${esc(j.location)} · ${esc(j.job_type)} · Posted ${fmtDate(j.created_at)}</p>
        <div class="row between">
          <div class="stats"><span><b>${j.applicant_count}</b> applicants</span><span><b>${j.shortlisted_count}</b> shortlisted</span></div>
          <button class="small" data-toggle="${j.id}" aria-expanded="false">View applicants</button>
        </div>
        <div class="applicants" hidden></div>
      </article>`).join("")
    : `<p class="empty">No jobs yet. Open "Post a new job" above to add your first.</p>`;

  box.onclick = async (e) => {
    const t = e.target.closest("[data-toggle]");
    if (t) return toggleApplicants(t);
    const s = e.target.closest("[data-status]");
    if (s) return setStatus(s);
    const c = e.target.closest("[data-cv]");
    if (c) return downloadCv(c.dataset.cv, c.dataset.name);
  };
}

async function toggleApplicants(btn) {
  const card = btn.closest("[data-job]");
  const panel = $(".applicants", card);
  const open = !panel.hidden;
  if (open) {
    panel.hidden = true;
    btn.textContent = "View applicants";
    btn.setAttribute("aria-expanded", "false");
    return;
  }
  await loadApplicants(card.dataset.job, panel);
  panel.hidden = false;
  btn.textContent = "Hide applicants";
  btn.setAttribute("aria-expanded", "true");
}

async function loadApplicants(jobId, panel) {
  const rows = await api(`/jobs/${jobId}/applications`);
  panel.dataset.jobId = jobId;
  panel.innerHTML = rows.length
    ? rows.map((a) => `
      <div class="applicant">
        <div class="row between">
          <strong>${esc(a.applicant_name)}</strong>
          <span class="badge ${a.status}">${STATUS_TEXT[a.status]}</span>
        </div>
        <p class="meta">${esc(a.applicant_email)} · Applied ${fmtDate(a.created_at)}</p>
        ${a.note ? `<p class="note">${esc(a.note)}</p>` : ""}
        <div class="row">
          <button class="small" data-cv="${a.id}" data-name="${esc(a.cv_name)}">Download CV</button>
          ${a.status !== "shortlisted" ? `<button class="small good" data-status="shortlisted" data-id="${a.id}">Shortlist</button>` : ""}
          ${a.status !== "rejected" ? `<button class="small bad" data-status="rejected" data-id="${a.id}">Reject</button>` : ""}
          ${a.status !== "applied" ? `<button class="small ghost" data-status="applied" data-id="${a.id}">Reset</button>` : ""}
        </div>
      </div>`).join("")
    : `<p class="empty" style="border:0">No applications yet.</p>`;
}

async function setStatus(btn) {
  const panel = btn.closest(".applicants");
  try {
    await api(`/applications/${btn.dataset.id}`, { method: "PATCH", body: { status: btn.dataset.status } });
    await loadApplicants(panel.dataset.jobId, panel);
    // refresh the shortlisted count on the card
    const rows = await api("/my/jobs");
    const j = rows.find((r) => String(r.id) === panel.dataset.jobId);
    if (j) $(".stats", panel.closest("[data-job]")).innerHTML =
      `<span><b>${j.applicant_count}</b> applicants</span><span><b>${j.shortlisted_count}</b> shortlisted</span>`;
    toast("Status updated");
  } catch (err) {
    toast(err.message, true);
  }
}

async function downloadCv(id, name) {
  try {
    const res = await fetch(`/api/applications/${id}/cv`, { headers: { Authorization: "Bearer " + token } });
    if (!res.ok) throw new Error("Could not download the CV.");
    const url = URL.createObjectURL(await res.blob());
    const a = document.createElement("a");
    a.href = url;
    a.download = name || "cv.pdf";
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  } catch (err) {
    toast(err.message, true);
  }
}

// ---------- boot ----------
(async function init() {
  if (token) {
    try { user = await api("/me"); }
    catch { token = null; localStorage.removeItem("token"); }
  }
  window.addEventListener("hashchange", route);
  route();
})();
