/* =====================================================================
   app.js — كل منطق الواجهة. لا يوجد backend خاص: المتصفح يكلّم Supabase مباشرة،
   وسياسات RLS في قاعدة البيانات هي التي تمنع الطالب من رؤية ما لا يخصه.
   ===================================================================== */
const { SUPABASE_URL, SUPABASE_ANON_KEY, USERNAME_DOMAIN } = window.APP_CONFIG;
const db = supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY);

const $ = (sel) => document.querySelector(sel);
const ROLE_LABEL = { student: "طالب", admin: "أدمن", super_admin: "سوبر أدمن" };

let me = null;        // صف profiles للمستخدم الحالي
let activity = null;  // صف النشاط الوحيد

/* ---------- أدوات صغيرة ---------- */

// تهريب HTML: أي نص يكتبه الطالب يُعرض كنص عادي ولا يُنفَّذ كشيفرة (حماية من XSS)
const esc = (s) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

const fmtTime = (iso) =>
  new Date(iso).toLocaleString("ar", { dateStyle: "medium", timeStyle: "short" });

let toastTimer;
function toast(msg) {
  const t = $("#toast");
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (t.hidden = true), 2600);
}

// أخطاء قاعدة البيانات تُعرض بجملة مفهومة بدل نص تقني
function fail(error, fallback = "حدث خطأ، حاول مرة أخرى.") {
  console.error(error);
  toast(fallback);
}

/* ---------- تحويل رقم الهاتف إلى بريد داخلي ----------
   Supabase يعتمد البريد في المصادقة؛ فنحوّل الرقم إلى صيغة موحّدة ثم نُلحق بها نطاقاً وهمياً.
   النتيجة: 0933123456 → 0933123456@school.local
   التوحيد يجعل الأشكال التالية كلها تدخل نفس الحساب:
   0933123456 / 933123456 / +963 933 123 456 / 00963933123456 / أرقام عربية ٠٩٣٣... */
function phoneToEmail(input) {
  let d = input
    .replace(/[٠-٩]/g, (c) => c.charCodeAt(0) - 0x0660) // أرقام هندية-عربية → لاتينية
    .replace(/\D/g, "");                                  // حذف كل ما ليس رقماً (مسافات، +، -)
  if (d.startsWith("00")) d = d.slice(2);                 // 00963... → 963...
  if (d.startsWith("963")) d = "0" + d.slice(3);          // مفتاح سوريا → صفر محلي
  if (d.length === 9 && d.startsWith("9")) d = "0" + d;   // 933123456 → 0933123456
  return `${d}@${USERNAME_DOMAIN}`;
}

/* ---------- تسجيل الدخول والخروج ---------- */
$("#login-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const err = $("#login-error");
  err.hidden = true;

  const id = phoneToEmail($("#username").value);

  const btn = e.submitter;
  btn.disabled = true;
  const { error } = await db.auth.signInWithPassword({ email: id, password: $("#password").value });
  btn.disabled = false;

  if (error) {
    err.textContent = "رقم الهاتف أو كلمة المرور غير صحيحة.";
    err.hidden = false;
    return;
  }
  $("#password").value = "";
  boot();
});

$("#logout").addEventListener("click", async () => {
  await db.auth.signOut();
  location.reload();
});

/* ---------- الإقلاع وتوجيه كل دور لواجهته ---------- */
async function boot() {
  const { data: { session } } = await db.auth.getSession();
  if (!session) {
    $("#app").hidden = true;
    $("#login-screen").hidden = false;
    return;
  }

  const [{ data: profile }, { data: act }] = await Promise.all([
    db.from("profiles").select("*").eq("id", session.user.id).single(),
    db.from("activity").select("*").eq("id", 1).single(),
  ]);
  if (!profile) { await db.auth.signOut(); return boot(); }

  me = profile;
  activity = act;
  $("#login-screen").hidden = true;
  $("#app").hidden = false;
  $("#activity-title").textContent = activity.title;
  $("#user-name").textContent = me.full_name || "";
  $("#role-chip").textContent = ROLE_LABEL[me.role];

  if (me.role === "student") {
    $("#tabs").hidden = true;
    renderStudent();
  } else {
    setupAdminTabs();
  }
}

/* =====================================================================
   واجهة الطالب
   ===================================================================== */
async function renderStudent() {
  const view = $("#view");
  view.innerHTML = `<p class="empty">جارٍ التحميل…</p>`;

  const [{ data: qs, error: e1 }, { data: ans, error: e2 }] = await Promise.all([
    db.from("questions").select("*").order("position").order("id"),
    db.from("answers").select("*"), // RLS تُرجع إجاباته هو فقط
  ]);
  if (e1 || e2) return fail(e1 || e2, "تعذّر تحميل الأسئلة.");

  const byQ = Object.fromEntries((ans || []).map((a) => [a.question_id, a]));
  const closed = !activity.is_open;

  let html = "";
  if (activity.description) html += `<div class="card"><p style="margin:0;white-space:pre-wrap">${esc(activity.description)}</p></div>`;
  if (closed) html += `<div class="notice">النشاط مغلق الآن، لا يمكن إرسال إجابات أو تعديلها.</div>`;
  if (!qs.length) html += `<p class="empty">لا توجد أسئلة بعد. ستظهر هنا عندما ترسلها المعلمة.</p>`;

  qs.forEach((q, i) => {
    const a = byQ[q.id];
    html += `
      <article class="card q" data-q="${q.id}">
        <div class="q__num">${i + 1}</div>
        <div class="q__text">${esc(q.body)}</div>
        <div class="q__body">
          <textarea ${closed ? "disabled" : ""} placeholder="اكتب إجابتك هنا">${esc(a?.body ?? "")}</textarea>
          <div class="q__foot">
            <button class="btn btn--primary" type="button" disabled>${a ? "حفظ التعديل" : "إرسال الإجابة"}</button>
            <span class="q__status ${a ? "saved" : ""}">${a ? "تم الحفظ " + fmtTime(a.updated_at) : "لم تُرسل بعد"}</span>
            <span class="q__count"></span>
          </div>
        </div>
      </article>`;
  });
  view.innerHTML = html;

  view.querySelectorAll("article.q").forEach((card) => {
    const qid = Number(card.dataset.q);
    const ta = card.querySelector("textarea");
    const btn = card.querySelector("button");
    const status = card.querySelector(".q__status");
    const count = card.querySelector(".q__count");
    let saved = byQ[qid]?.body ?? "";

    const refresh = () => {
      const v = ta.value.trim();
      count.textContent = v ? `${v.split(/\s+/).length} كلمة` : "";
      btn.disabled = closed || !v || v === saved; // لا حفظ إلا عند وجود تغيير فعلي
    };
    ta.addEventListener("input", refresh);
    refresh();

    btn.addEventListener("click", async () => {
      const body = ta.value.trim();
      btn.disabled = true;
      status.className = "q__status";
      status.textContent = "جارٍ الحفظ…";

      // upsert: إدراج أول مرة، وتعديل نفس الصف لاحقاً (القيد unique(question_id, student_id))
      const { data, error } = await db
        .from("answers")
        .upsert({ question_id: qid, student_id: me.id, body }, { onConflict: "question_id,student_id" })
        .select("id, updated_at")
        .single();

      if (error) {
        status.textContent = "تعذّر الحفظ، حاول مرة أخرى.";
        btn.disabled = false;
        return fail(error, "تعذّر حفظ الإجابة.");
      }
      saved = body;
      btn.textContent = "حفظ التعديل";
      status.className = "q__status saved";
      status.textContent = "تم الحفظ " + fmtTime(data.updated_at);
      refresh();

      // فحص الـ AI يتم بصمت في الخلفية؛ لا نعرض أي شيء عنه للطالب ولا ننتظر نتيجته
      db.functions.invoke("check-answer", { body: { answer_id: data.id } }).catch(() => {});
    });
  });
}

/* =====================================================================
   لوحة الأدمن / السوبر أدمن
   ===================================================================== */
function setupAdminTabs() {
  const tabs = [
    { id: "answers", label: "الإجابات", render: renderAnswers },
    { id: "questions", label: "الأسئلة والنشاط", render: renderManage },
  ];
  if (me.role === "super_admin") tabs.push({ id: "users", label: "المستخدمون", render: renderUsers });

  const nav = $("#tabs");
  nav.hidden = false;
  nav.setAttribute("role", "tablist");
  nav.innerHTML = tabs.map((t) => `<button role="tab" data-id="${t.id}">${t.label}</button>`).join("");

  const open = (id) => {
    nav.querySelectorAll("button").forEach((b) => b.setAttribute("aria-selected", b.dataset.id === id));
    tabs.find((t) => t.id === id).render();
  };
  nav.onclick = (e) => e.target.dataset.id && open(e.target.dataset.id);
  open("answers");
}

/* ---------- تبويب الإجابات: مجمّعة لكل سؤال مع نسبة الـ AI ---------- */
let sortMode = "ai"; // ai = الأعلى نسبة أولاً | name = أبجدياً

function level(pct) {
  if (pct >= 70) return { cls: "lv-high", text: "مرجّح أنها مولّدة" };
  if (pct >= 30) return { cls: "lv-mid", text: "مختلطة" };
  return { cls: "lv-ok", text: "غالباً بشرية" };
}

function meterHTML(score) {
  if (!score) return `<div class="meter meter--none">لم تُفحص بعد <button class="btn btn--soft btn--sm" data-scan>فحص</button></div>`;
  if (score.status === "failed")
    return `<div class="meter meter--none">تعذّر الفحص <button class="btn btn--soft btn--sm" data-scan>إعادة الفحص</button></div>`;

  const pct = Number(score.ai_percent) || 0;
  const assisted = Number(score.assisted_percent) || 0;
  const lv = level(pct + assisted); // المعدّل بالـ AI يُحسب أيضاً ضمن الاشتباه
  return `
    <div class="meter ${lv.cls}">
      <div class="meter__top"><span class="meter__pct">${Math.round(pct + assisted)}%</span><span class="meter__label">${lv.text}</span></div>
      <div class="meter__bar"><div class="meter__fill" style="width:${Math.min(100, pct + assisted)}%"></div></div>
      <div class="meter__sub">مولّد ${Math.round(pct)}% · معدّل بالـ AI ${Math.round(assisted)}%</div>
    </div>`;
}

async function renderAnswers() {
  const view = $("#view");
  view.innerHTML = `<p class="empty">جارٍ التحميل…</p>`;

  const [qs, ans, scores, profiles] = await Promise.all([
    db.from("questions").select("*").order("position").order("id"),
    db.from("answers").select("*"),
    db.from("ai_scores").select("*"),
    db.from("profiles").select("id, full_name, role"),
  ]);
  if (qs.error || ans.error || scores.error || profiles.error)
    return fail(qs.error || ans.error || scores.error || profiles.error, "تعذّر تحميل الإجابات.");

  const scoreOf = Object.fromEntries(scores.data.map((s) => [s.answer_id, s]));
  const nameOf = Object.fromEntries(profiles.data.map((p) => [p.id, p.full_name || "بدون اسم"]));
  const studentsCount = profiles.data.filter((p) => p.role === "student").length;

  const totalScore = (a) => {
    const s = scoreOf[a.id];
    return s && s.status === "done" ? Number(s.ai_percent) + Number(s.assisted_percent) : -1;
  };

  let html = `
    <div class="stats">
      <span class="pill">عدد الطلاب: ${studentsCount}</span>
      <span class="pill">عدد الإجابات: ${ans.data.length}</span>
      <select id="sort" aria-label="الترتيب">
        <option value="ai" ${sortMode === "ai" ? "selected" : ""}>الأعلى احتمالاً للـ AI أولاً</option>
        <option value="name" ${sortMode === "name" ? "selected" : ""}>حسب اسم الطالب</option>
      </select>
    </div>`;

  if (!qs.data.length) html += `<p class="empty">لم تُضف أسئلة بعد. أضفها من تبويب «الأسئلة والنشاط».</p>`;

  qs.data.forEach((q, i) => {
    const rows = ans.data.filter((a) => a.question_id === q.id);
    rows.sort(sortMode === "ai"
      ? (a, b) => totalScore(b) - totalScore(a)
      : (a, b) => nameOf[a.student_id].localeCompare(nameOf[b.student_id], "ar"));

    html += `
      <details class="qblock" ${i === 0 ? "open" : ""}>
        <summary>
          <span class="qblock__title">${i + 1}. ${esc(q.body)}</span>
          <span class="qblock__count">${rows.length} من ${studentsCount} أجابوا</span>
        </summary>
        ${rows.length ? rows.map((a) => `
          <div class="arow" data-answer="${a.id}">
            <div>
              <div class="arow__who">${esc(nameOf[a.student_id])}<span class="arow__time">${fmtTime(a.updated_at)}</span></div>
              <p class="arow__text" title="اضغط للتوسيع">${esc(a.body)}</p>
            </div>
            ${meterHTML(scoreOf[a.id])}
          </div>`).join("") : `<p class="empty">لا توجد إجابات لهذا السؤال بعد.</p>`}
      </details>`;
  });
  view.innerHTML = html;

  $("#sort")?.addEventListener("change", (e) => { sortMode = e.target.value; renderAnswers(); });

  view.querySelectorAll(".arow__text").forEach((p) => p.addEventListener("click", () => p.classList.toggle("open")));

  // زر الفحص / إعادة الفحص
  view.querySelectorAll("[data-scan]").forEach((b) =>
    b.addEventListener("click", async () => {
      b.disabled = true;
      b.textContent = "جارٍ الفحص…";
      const id = Number(b.closest(".arow").dataset.answer);
      const { error } = await db.functions.invoke("check-answer", { body: { answer_id: id } });
      if (error) fail(error, "تعذّر الفحص.");
      renderAnswers();
    }));
}

/* ---------- تبويب إدارة الأسئلة وإعدادات النشاط ---------- */
async function renderManage() {
  const view = $("#view");
  const { data: qs, error } = await db.from("questions").select("*").order("position").order("id");
  if (error) return fail(error, "تعذّر تحميل الأسئلة.");

  view.innerHTML = `
    <div class="card">
      <h2>إعدادات النشاط</h2>
      <label for="act-title">عنوان النشاط</label>
      <input id="act-title" type="text" value="${esc(activity.title)}">
      <label for="act-desc">تعليمات للطلاب (اختياري)</label>
      <textarea id="act-desc" style="min-height:80px">${esc(activity.description)}</textarea>
      <div class="row" style="margin-top:14px;justify-content:space-between">
        <label class="switch"><input id="act-open" type="checkbox" ${activity.is_open ? "checked" : ""}> السماح للطلاب بالإرسال والتعديل</label>
        <button id="act-save" class="btn btn--primary" type="button">حفظ الإعدادات</button>
      </div>
    </div>

    <div class="card">
      <h2>الأسئلة</h2>
      <div id="qlist">
        ${qs.length ? qs.map((q) => `
          <div class="list-item" data-id="${q.id}">
            <textarea style="min-height:70px">${esc(q.body)}</textarea>
            <div class="row row--end" style="margin-top:8px">
              <button class="btn btn--soft btn--sm" data-act="save">حفظ</button>
              <button class="btn btn--danger btn--sm" data-act="del">حذف</button>
            </div>
          </div>`).join("") : `<p class="empty">لا توجد أسئلة.</p>`}
      </div>
      <label for="new-q">سؤال جديد</label>
      <textarea id="new-q" style="min-height:70px" placeholder="اكتب نص السؤال"></textarea>
      <div class="row row--end" style="margin-top:10px"><button id="add-q" class="btn btn--primary" type="button">إضافة السؤال</button></div>
    </div>`;

  $("#act-save").onclick = async () => {
    const patch = {
      title: $("#act-title").value.trim() || "النشاط",
      description: $("#act-desc").value.trim(),
      is_open: $("#act-open").checked,
    };
    const { error } = await db.from("activity").update(patch).eq("id", 1);
    if (error) return fail(error, "تعذّر حفظ الإعدادات.");
    Object.assign(activity, patch);
    $("#activity-title").textContent = activity.title;
    toast("تم حفظ الإعدادات");
  };

  $("#add-q").onclick = async () => {
    const body = $("#new-q").value.trim();
    if (!body) return toast("اكتب نص السؤال أولاً");
    const position = (qs.at(-1)?.position ?? 0) + 1;
    const { error } = await db.from("questions").insert({ body, position });
    if (error) return fail(error, "تعذّرت إضافة السؤال.");
    toast("تمت إضافة السؤال");
    renderManage();
  };

  $("#qlist").onclick = async (e) => {
    const act = e.target.dataset.act;
    if (!act) return;
    const item = e.target.closest(".list-item");
    const id = Number(item.dataset.id);

    if (act === "save") {
      const body = item.querySelector("textarea").value.trim();
      if (!body) return toast("نص السؤال فارغ");
      const { error } = await db.from("questions").update({ body }).eq("id", id);
      return error ? fail(error, "تعذّر حفظ السؤال.") : toast("تم حفظ السؤال");
    }
    if (act === "del") {
      // حذف السؤال يحذف معه إجابات الطلاب عليه (on delete cascade)، لذا نؤكد أولاً
      if (!confirm("سيُحذف السؤال وكل الإجابات المرتبطة به. متابعة؟")) return;
      const { error } = await db.from("questions").delete().eq("id", id);
      if (error) return fail(error, "تعذّر حذف السؤال.");
      renderManage();
    }
  };
}

/* ---------- تبويب المستخدمين (سوبر أدمن فقط): تعيين الأدمن ---------- */
async function renderUsers() {
  const view = $("#view");
  const { data, error } = await db.from("profiles").select("*").order("full_name");
  if (error) return fail(error, "تعذّر تحميل المستخدمين.");

  view.innerHTML = `
    <div class="card">
      <h2>المستخدمون والصلاحيات</h2>
      <p class="muted">أنشئ الحسابات الجديدة من لوحة Supabase، ثم عيّن هنا من يكون أدمن.</p>
      ${data.map((p) => `
        <div class="user-row" data-id="${p.id}">
          <span>${esc(p.full_name || "بدون اسم")}</span>
          ${p.role === "super_admin"
            ? `<span class="chip">سوبر أدمن</span>`
            : `<select aria-label="دور ${esc(p.full_name)}">
                 <option value="student" ${p.role === "student" ? "selected" : ""}>طالب</option>
                 <option value="admin" ${p.role === "admin" ? "selected" : ""}>أدمن</option>
               </select>`}
        </div>`).join("")}
    </div>`;

  view.querySelectorAll(".user-row select").forEach((sel) =>
    sel.addEventListener("change", async () => {
      const id = sel.closest(".user-row").dataset.id;
      const { error } = await db.from("profiles").update({ role: sel.value }).eq("id", id);
      if (error) { fail(error, "تعذّر تغيير الدور."); return renderUsers(); }
      toast("تم تحديث الدور");
    }));
}

boot();
