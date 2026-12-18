
const { SUPABASE_URL, SUPABASE_ANON_KEY, USERNAME_DOMAIN } = window.APP_CONFIG;
const db = supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY);

const $ = (sel) => document.querySelector(sel);
const ROLE_LABEL = { student: "طالب", admin: "أدمن", super_admin: "سوبر أدمن" };

let me = null;              // صف profiles للمستخدم الحالي
let activities = [];        // جميع الأنشطة
let selectedActivityId = null;
let activity = null;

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

  const [{ data: profile }, { data: acts }] = await Promise.all([
    db.from("profiles").select("*").eq("id", session.user.id).single(),
    db.from("activity").select("*").order("created_at", { ascending: false }).order("id", { ascending: false }),
  ]);
  if (!profile) { await db.auth.signOut(); return boot(); }

  me = profile;
  activities = acts || [];
  selectedActivityId = selectedActivityId || activities[0]?.id || null;
  activity = activities.find((item) => item.id === selectedActivityId) || activities[0] || null;
  $("#login-screen").hidden = true;
  $("#app").hidden = false;
  $("#activity-title").textContent = me.role === "student" ? "أنشطتي" : "إدارة الأنشطة";
  $("#user-name").textContent = me.full_name || "";
  $("#role-chip").textContent = ROLE_LABEL[me.role];

  if (me.role === "student") {
    setupTabs([
      { id: "mine", label: "أنشطتي", render: renderStudent },
      { id: "peers", label: "إجابات الزملاء", render: renderPeers },
      { id: "absence", label: "غيابي", render: renderMyAbsences },
    ]);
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

  const [{ data: acts, error: ae }, { data: qs, error: e1 }, { data: ans, error: e2 }, { data: myAbs }] = await Promise.all([
    db.from("activity").select("*").order("created_at", { ascending: false }).order("id", { ascending: false }),
    db.from("questions").select("*").order("position").order("id"),
    db.from("answers").select("*").eq("student_id", me.id), // إجاباتي فقط (الزملاء في تبويب منفصل)
    db.from("absences").select("id"),                        // RLS تعيد غياباتي أنا فقط
  ]);
  if (ae || e1 || e2) return fail(ae || e1 || e2, "تعذّر تحميل الأنشطة.");

  activities = acts || [];
  if (!activities.length) {
    view.innerHTML = `<div class="empty-state"><div class="empty-state__icon">؟</div><h2>لا توجد أنشطة حالياً</h2><p>ستظهر الأنشطة والأسئلة هنا بعد أن تضيفها المعلمة.</p></div>`;
    return;
  }

  activity = activities.find((item) => item.id === selectedActivityId) || activities[0];
  selectedActivityId = activity.id;

  let html = absenceWarningHTML((myAbs || []).length) + `
    <div class="activity-heading">
      <div>
        <span class="eyebrow">الأنشطة المتاحة</span>
        <h1>اختر نشاطاً للبدء</h1>
      </div>
      <span class="pill-count">${activities.length} نشاط</span>
    </div>
    <div class="activity-grid" role="list">`;

  const [{ data: allQuestions }] = await Promise.all([
    db.from("questions").select("activity_id").in("activity_id", activities.map((item) => item.id)),
  ]);
  const questionCounts = {};
  (allQuestions || []).forEach((q) => { questionCounts[q.activity_id] = (questionCounts[q.activity_id] || 0) + 1; });

  activities.forEach((item) => {
    const count = questionCounts[item.id] || 0;
    html += `
      <button class="activity-card ${item.id === selectedActivityId ? "is-active" : ""}" type="button" data-activity="${item.id}" role="listitem">
        <span class="activity-card__status ${item.is_open ? "is-open" : ""}">${item.is_open ? "مفتوح" : "مغلق"}</span>
        <span class="activity-card__title">${esc(item.title)}</span>
        <span class="activity-card__meta">${count} ${count === 1 ? "سؤال" : "أسئلة"}</span>
      </button>`;
  });
  html += `</div>`;

  const activityQuestions = (qs || []).filter((q) => q.activity_id === selectedActivityId);
  const byQ = Object.fromEntries((ans || []).map((a) => [a.question_id, a]));
  const closed = !activity.is_open;

  html += `<section class="activity-detail">
    <div class="activity-detail__head">
      <div><span class="eyebrow">النشاط المحدد</span><h2>${esc(activity.title)}</h2></div>
      <span class="chip ${closed ? "chip--closed" : ""}">${closed ? "مغلق" : "مفتوح للإجابات"}</span>
    </div>`;
  if (activity.description) html += `<p class="activity-detail__desc">${esc(activity.description)}</p>`;
  if (closed) html += `<div class="notice">النشاط مغلق الآن، لا يمكن إرسال إجابات أو تعديلها.</div>`;
  if (!activityQuestions.length) html += `<div class="empty-state empty-state--small"><h3>لا توجد أسئلة في هذا النشاط بعد</h3><p>ستظهر الأسئلة عندما تضيفها المعلمة.</p></div>`;

  activityQuestions.forEach((q, i) => {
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
  html += `</section>`;
  view.innerHTML = html;

  view.querySelectorAll("[data-activity]").forEach((card) =>
    card.addEventListener("click", () => {
      selectedActivityId = Number(card.dataset.activity);
      renderStudent();
    }));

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

      // لا يوجد أي استدعاء للفحص هنا عمداً: الفحص يتم من لوحة الأدمن فقط
      // (يوفّر الحصة المجانية، ولا يكشف للطالب شيئاً)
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
  tabs.push({ id: "absences", label: "الغياب", render: renderAbsencesAdmin });
  if (me.role === "super_admin") tabs.push({ id: "users", label: "المستخدمون", render: renderUsers });
  setupTabs(tabs);
}

function setupTabs(tabs) {
  const nav = $("#tabs");
  nav.hidden = false;
  nav.setAttribute("role", "tablist");
  nav.innerHTML = tabs.map((t) => `<button role="tab" data-id="${t.id}">${t.label}</button>`).join("");

  const open = (id) => {
    nav.querySelectorAll("button").forEach((b) => b.setAttribute("aria-selected", b.dataset.id === id));
    tabs.find((t) => t.id === id).render();
  };
  nav.onclick = (e) => e.target.dataset.id && open(e.target.dataset.id);
  open(tabs[0].id);
}

/* ---------- تبويب الإجابات: مجمّعة لكل سؤال مع نسبة الـ AI ---------- */
let sortMode = "ai"; // ai = الأعلى نسبة أولاً | name = أبجدياً

function level(pct) {
  if (pct >= 70) return { cls: "lv-high", text: "مرجّح أنها مولّدة" };
  if (pct >= 30) return { cls: "lv-mid", text: "مختلطة" };
  return { cls: "lv-ok", text: "غالباً بشرية" };
}

// رسائل مفهومة لأخطاء الفحص (الرمز يأتي من الدالة في بداية حقل error)
const SCAN_ERRORS = {
  QUOTA_EXCEEDED: "تجاوزت الحصة اليومية، أعد المحاولة غداً",
  NO_CREDITS: "انتهى رصيد Sapling",
  BAD_KEY: "مفتاح Sapling غير صالح",
  NOT_CONFIGURED: "مفتاح Sapling غير مضبوط في Secrets",
  EMPTY_TEXT: "الإجابة فارغة",
};
const scanErrorText = (score) => SCAN_ERRORS[(score.error || "").split(":")[0]] || "تعذّر الفحص";

function meterHTML(score, answer) {
  const isSuper = me.role === "super_admin";
  const scanBtn = (label, attrs = "data-scan") => `<button class="btn btn--soft btn--sm" ${attrs}>${label}</button>`;
  // الإدخال اليدوي للسوبر أدمن فقط (والقاعدة نفسها ترفض غيره عبر RLS)
  const manualBtn = (label = "إدخال يدوي") =>
    isSuper ? `<button class="btn btn--ghost btn--sm" data-manual>${label}</button>` : "";

  if (!score)
    return `<div class="meter meter--none">لم تُفحص بعد <div class="meter__actions">${scanBtn("فحص")} ${manualBtn()}</div></div>`;
  if (score.status === "failed")
    return `<div class="meter meter--none">${esc(scanErrorText(score))} <div class="meter__actions">${scanBtn("إعادة الفحص")} ${manualBtn()}</div></div>`;

  const pct = Number(score.ai_percent) || 0;
  const lv = level(pct);
  const manual = score.source === "manual";
  const low = !manual && Boolean(score.low_confidence);
  // الطالب عدّل إجابته بعد آخر فحص آلي: النتيجة تخص النسخة القديمة
  const stale = !manual && answer && new Date(answer.updated_at) > new Date(score.checked_at);

  let note = low ? "ثقة منخفضة: النص قصير، لا تعتمد على هذه النسبة" : "احتمال أن يكون النص مولّداً";
  if (manual) note = "نسبة أُدخلت يدوياً من السوبر أدمن";

  return `
    <div class="meter ${lv.cls} ${low ? "meter--low" : ""}">
      <div class="meter__top"><span class="meter__pct">${Math.round(pct)}%</span><span class="meter__label">${lv.text}</span></div>
      <div class="meter__bar"><div class="meter__fill" style="width:${Math.min(100, pct)}%"></div></div>
      <div class="meter__sub">${note}</div>
      ${stale ? `<div class="meter__sub meter__warn">عُدّلت الإجابة بعد الفحص ${scanBtn("أعد الفحص")}</div>` : ""}
      ${manual && isSuper ? `<div class="meter__actions">${manualBtn("تعديل")} ${scanBtn("فحص بالـ API", "data-scan data-force")}</div>` : ""}
      ${!manual && isSuper ? `<div class="meter__actions">${manualBtn("تعديل يدوي")}</div>` : ""}
    </div>`;
}

async function renderAnswers() {
  const view = $("#view");
  view.innerHTML = `<p class="empty">جارٍ التحميل…</p>`;

  const [acts, qs, ans, scores, profiles] = await Promise.all([
    db.from("activity").select("*").order("created_at", { ascending: false }).order("id", { ascending: false }),
    db.from("questions").select("*").order("position").order("id"),
    db.from("answers").select("*"),
    db.from("ai_scores").select("*"),
    db.from("profiles").select("id, full_name, role"),
  ]);
  if (acts.error || qs.error || ans.error || scores.error || profiles.error)
    return fail(acts.error || qs.error || ans.error || scores.error || profiles.error, "تعذّر تحميل الإجابات.");

  activities = acts.data || [];
  if (!activities.length) return view.innerHTML = `<div class="empty-state"><h2>لا توجد أنشطة بعد</h2><p>أنشئ نشاطاً من تبويب «الأسئلة والنشاط».</p></div>`;
  if (!activities.some((item) => item.id === selectedActivityId)) selectedActivityId = activities[0].id;
  activity = activities.find((item) => item.id === selectedActivityId);

  const scoreOf = Object.fromEntries(scores.data.map((s) => [s.answer_id, s]));
  const nameOf = Object.fromEntries(profiles.data.map((p) => [p.id, p.full_name || "بدون اسم"]));
  const studentsCount = profiles.data.filter((p) => p.role === "student").length;

  const totalScore = (a) => {
    const s = scoreOf[a.id];
    return s && s.status === "done" ? Number(s.ai_percent) + Number(s.assisted_percent) : -1;
  };

  const activityQuestions = qs.data.filter((q) => q.activity_id === selectedActivityId);
  const activityAnswers = ans.data.filter((a) => activityQuestions.some((q) => q.id === a.question_id));

  let html = `
    <div class="stats">
      <select id="activity-select" aria-label="اختر النشاط">
        ${activities.map((item) => `<option value="${item.id}" ${item.id === selectedActivityId ? "selected" : ""}>${esc(item.title)}</option>`).join("")}
      </select>
      <span class="pill">عدد الطلاب: ${studentsCount}</span>
      <span class="pill">عدد الإجابات: ${activityAnswers.length}</span>
      <button id="scan-all" class="btn btn--primary btn--sm" type="button">فحص الإجابات غير المفحوصة</button>
      <select id="sort" aria-label="الترتيب">
        <option value="ai" ${sortMode === "ai" ? "selected" : ""}>الأعلى احتمالاً للـ AI أولاً</option>
        <option value="name" ${sortMode === "name" ? "selected" : ""}>حسب اسم الطالب</option>
      </select>
    </div>`;

  if (!activityQuestions.length) html += `<p class="empty">لم تُضف أسئلة لهذا النشاط بعد. أضفها من تبويب «الأسئلة والنشاط».</p>`;

  activityQuestions.forEach((q, i) => {
    const rows = activityAnswers.filter((a) => a.question_id === q.id);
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
            ${meterHTML(scoreOf[a.id], a)}
          </div>`).join("") : `<p class="empty">لا توجد إجابات لهذا السؤال بعد.</p>`}
      </details>`;
  });
  view.innerHTML = html;

  $("#activity-select")?.addEventListener("change", (e) => {
    selectedActivityId = Number(e.target.value);
    renderAnswers();
  });
  $("#sort")?.addEventListener("change", (e) => { sortMode = e.target.value; renderAnswers(); });

  view.querySelectorAll(".arow__text").forEach((p) => p.addEventListener("click", () => p.classList.toggle("open")));

  // زر الفحص / إعادة الفحص لإجابة واحدة
  view.querySelectorAll("[data-scan]").forEach((b) =>
    b.addEventListener("click", async () => {
      // data-force: استبدال نسبة يدوية بنتيجة الفحص الآلي، فنطلب تأكيداً أولاً
      const force = b.hasAttribute("data-force");
      if (force && !confirm("ستُستبدل النسبة اليدوية بنتيجة الفحص الآلي. متابعة؟")) return;
      b.disabled = true;
      b.textContent = "جارٍ الفحص…";
      const id = Number(b.closest(".arow").dataset.answer);
      const { data, error } = await db.functions.invoke("check-answer", { body: { answer_id: id, force } });
      if (error) fail(error, "تعذّر الفحص.");
      else if (data?.status === "failed") toast(SCAN_ERRORS[data.code] || "تعذّر الفحص.");
      renderAnswers();
    }));

  // إدخال النسبة يدوياً (سوبر أدمن): احتياط عند تعطّل الـ API أو نفاد الحصة
  view.querySelectorAll("[data-manual]").forEach((b) =>
    b.addEventListener("click", async () => {
      const id = Number(b.closest(".arow").dataset.answer);
      const cur = scoreOf[id];
      const input = prompt("أدخل نسبة الـ AI لهذه الإجابة (رقم من 0 إلى 100):", cur?.status === "done" ? Math.round(cur.ai_percent) : "");
      if (input === null) return;
      // نقبل الأرقام العربية والفاصلة العشرية العربية
      const normalized = input.trim().replace(/[٠-٩]/g, (c) => c.charCodeAt(0) - 0x0660).replace("٫", ".");
      const pct = Number(normalized);
      if (!normalized || !Number.isFinite(pct) || pct < 0 || pct > 100) return toast("أدخل رقماً بين 0 و100");

      const { error } = await db.from("ai_scores").upsert({
        answer_id: id,
        status: "done",
        ai_percent: Math.round(pct * 100) / 100,
        assisted_percent: 0,
        label: pct >= 70 ? "ai" : pct >= 30 ? "mixed" : "human",
        low_confidence: false,
        source: "manual",
        entered_by: me.id,
        error: null,
        checked_at: new Date().toISOString(),
      }, { onConflict: "answer_id" });
      if (error) return fail(error, "تعذّر حفظ النسبة اليدوية.");
      toast("تم حفظ النسبة اليدوية");
      renderAnswers();
    }));

  // فحص كل ما يحتاج فحصاً في النشاط: غير مفحوص، فاشل، أو عُدّل بعد فحصه.
  // نتجاوز المفحوص الحديث كي لا نصرف الحصة المجانية مرتين على نفس النص.
  $("#scan-all")?.addEventListener("click", async (e) => {
    const btn = e.currentTarget;
    const todo = activityAnswers.filter((a) => {
      const sc = scoreOf[a.id];
      if (sc?.source === "manual") return false; // لا نمسّ النسب اليدوية في الفحص الجماعي
      return !sc || sc.status === "failed" || new Date(a.updated_at) > new Date(sc.checked_at);
    });
    if (!todo.length) return toast("كل الإجابات مفحوصة ومحدّثة");

    const chars = todo.reduce((n, a) => n + a.body.length, 0);
    if (!confirm(`سيتم فحص ${todo.length} إجابة (حوالي ${chars.toLocaleString("ar")} حرفاً) من حصتك. متابعة؟`)) return;

    btn.disabled = true;
    let done = 0, stopCode = null, stopped = false;
    const queue = [...todo];

    // 3 طلبات متوازية: أسرع، وبعيد عن حد المعدّل. نتوقف كلنا عند أول خطأ حصة/مفتاح
    const worker = async () => {
      while (queue.length && !stopped) {
        const a = queue.shift();
        const { data, error } = await db.functions.invoke("check-answer", { body: { answer_id: a.id } });
        if (error) { stopped = true; stopCode = "NETWORK"; return; }
        if (["QUOTA_EXCEEDED", "NO_CREDITS", "BAD_KEY", "NOT_CONFIGURED"].includes(data?.code)) {
          stopped = true; stopCode = data.code; return;
        }
        done++;
        btn.textContent = `جارٍ الفحص ${done}/${todo.length}`;
      }
    };
    await Promise.all([worker(), worker(), worker()]);

    toast(stopCode
      ? `توقف الفحص بعد ${done} إجابة: ${SCAN_ERRORS[stopCode] || "تعذّر الاتصال، أعد المحاولة"}`
      : `تم فحص ${done} إجابة`);
    renderAnswers();
  });
}

/* ---------- تبويب إدارة الأسئلة وإعدادات النشاط ---------- */
async function renderManage() {
  const view = $("#view");
  view.innerHTML = `<p class="empty">جارٍ التحميل…</p>`;
  const [{ data: acts, error: ae }, { data: qs, error: qe }] = await Promise.all([
    db.from("activity").select("*").order("created_at", { ascending: false }).order("id", { ascending: false }),
    db.from("questions").select("*").order("position").order("id"),
  ]);
  if (ae || qe) return fail(ae || qe, "تعذّر تحميل الأنشطة.");

  activities = acts || [];
  if (!activities.some((item) => item.id === selectedActivityId)) selectedActivityId = activities[0]?.id || null;
  activity = activities.find((item) => item.id === selectedActivityId) || null;
  const activityQuestions = (qs || []).filter((q) => q.activity_id === selectedActivityId);

  view.innerHTML = `
    <div class="manage-heading">
      <div><span class="eyebrow">مكتبة الأنشطة</span><h1>الأنشطة والأسئلة</h1></div>
      <button id="new-activity" class="btn btn--primary" type="button">+ نشاط جديد</button>
    </div>
    <div class="activity-grid activity-grid--manage" role="list">
      ${activities.map((item) => `
        <button class="activity-card ${item.id === selectedActivityId ? "is-active" : ""}" type="button" data-activity="${item.id}" role="listitem">
          <span class="activity-card__status ${item.is_open ? "is-open" : ""}">${item.is_open ? "مفتوح" : "مغلق"}</span>
          <span class="activity-card__title">${esc(item.title)}</span>
          <span class="activity-card__meta">${(qs || []).filter((q) => q.activity_id === item.id).length} ${((qs || []).filter((q) => q.activity_id === item.id).length === 1) ? "سؤال" : "أسئلة"}</span>
        </button>`).join("")}
    </div>
    ${activity ? `
      <div class="card">
        <div class="card-heading">
          <h2>إعدادات النشاط</h2>
          <button id="act-delete" class="btn btn--danger btn--sm" type="button">حذف النشاط</button>
        </div>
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
        <div class="card-heading"><h2>أسئلة النشاط</h2><span class="pill-count">${activityQuestions.length} سؤال</span></div>
        <div id="qlist">
          ${activityQuestions.length ? activityQuestions.map((q, i) => `
            <div class="list-item" data-id="${q.id}">
              <span class="eyebrow">السؤال ${i + 1}</span>
              <textarea style="min-height:70px">${esc(q.body)}</textarea>
              <div class="row row--end" style="margin-top:8px">
                <button class="btn btn--soft btn--sm" data-act="save">حفظ</button>
                <button class="btn btn--danger btn--sm" data-act="del">حذف</button>
              </div>
            </div>`).join("") : `<div class="empty-state empty-state--small"><h3>لا توجد أسئلة بعد</h3><p>أضف أول سؤال لهذا النشاط.</p></div>`}
        </div>
        <label for="new-q">سؤال جديد</label>
        <textarea id="new-q" style="min-height:70px" placeholder="اكتب نص السؤال"></textarea>
        <div class="row row--end" style="margin-top:10px"><button id="add-q" class="btn btn--primary" type="button">إضافة السؤال</button></div>
      </div>` : `<div class="empty-state"><h2>ابدأ نشاطاً جديداً</h2><p>أنشئ نشاطاً وأضف له الأسئلة.</p></div>`}`;

  view.querySelectorAll("[data-activity]").forEach((card) =>
    card.addEventListener("click", () => {
      selectedActivityId = Number(card.dataset.activity);
      renderManage();
    }));

  $("#new-activity")?.addEventListener("click", async () => {
    const title = prompt("عنوان النشاط الجديد:");
    if (!title?.trim()) return;
    const { data, error } = await db.from("activity").insert({ title: title.trim(), description: "", is_open: true }).select("*").single();
    if (error) return fail(error, "تعذّرت إضافة النشاط.");
    selectedActivityId = data.id;
    toast("تم إنشاء النشاط");
    renderManage();
  });

  $("#act-save")?.addEventListener("click", async () => {
    const patch = {
      title: $("#act-title").value.trim() || "النشاط",
      description: $("#act-desc").value.trim(),
      is_open: $("#act-open").checked,
    };
    const { error } = await db.from("activity").update(patch).eq("id", selectedActivityId);
    if (error) return fail(error, "تعذّر حفظ الإعدادات.");
    Object.assign(activity, patch);
    toast("تم حفظ الإعدادات");
    renderManage();
  });

  $("#act-delete")?.addEventListener("click", async () => {
    if (!confirm("سيحذف النشاط وكل أسئلته وإجابات الطلاب المرتبطة به. متابعة؟")) return;
    const { error } = await db.from("activity").delete().eq("id", selectedActivityId);
    if (error) return fail(error, "تعذّر حذف النشاط.");
    selectedActivityId = null;
    toast("تم حذف النشاط");
    renderManage();
  });

  $("#add-q")?.addEventListener("click", async () => {
    const body = $("#new-q").value.trim();
    if (!body) return toast("اكتب نص السؤال أولاً");
    const position = (activityQuestions.at(-1)?.position ?? 0) + 1;
    const { error } = await db.from("questions").insert({ activity_id: selectedActivityId, body, position });
    if (error) return fail(error, "تعذّرت إضافة السؤال.");
    toast("تمت إضافة السؤال");
    renderManage();
  });

  $("#qlist")?.addEventListener("click", async (e) => {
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
  });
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

/* =====================================================================
   الغياب: الحد المسموح 3، والتنبيه عند 4 فأكثر (أي أكثر من ثلاث)
   ===================================================================== */
const ABSENCE_LIMIT = 3;
const fmtDay = (d) => new Date(d + "T00:00:00").toLocaleDateString("ar", { weekday: "long", day: "numeric", month: "long" });
const today = () => new Date().toLocaleDateString("en-CA"); // YYYY-MM-DD بتوقيت الجهاز

function absenceWarningHTML(n) {
  if (n <= ABSENCE_LIMIT) return "";
  return `<div class="alert-absence" role="alert"><strong>تنبيه الغياب</strong> لديك ${n} غيابات، وهذا يتجاوز الحد المسموح (${ABSENCE_LIMIT}). تواصل مع المعلمة.</div>`;
}

/* ---------- الطالب: تبويب إجابات الزملاء (الأسماء ظاهرة، ولا شيء عن الـ AI) ---------- */
async function renderPeers() {
  const view = $("#view");
  view.innerHTML = `<p class="empty">جارٍ التحميل…</p>`;

  const [acts, qs] = await Promise.all([
    db.from("activity").select("*").order("created_at", { ascending: false }).order("id", { ascending: false }),
    db.from("questions").select("*").order("position").order("id"),
  ]);
  if (acts.error || qs.error) return fail(acts.error || qs.error, "تعذّر تحميل الأنشطة.");
  activities = acts.data || [];
  if (!activities.length) return view.innerHTML = `<div class="empty-state"><h2>لا توجد أنشطة بعد</h2></div>`;
  if (!activities.some((item) => item.id === selectedActivityId)) selectedActivityId = activities[0].id;

  // دالة قاعدة البيانات تعيد الاسم والنص فقط، بلا أي بيانات فحص
  const { data: peers, error } = await db.rpc("peer_answers", { p_activity_id: selectedActivityId });
  if (error) return fail(error, "تعذّر تحميل إجابات الزملاء.");

  const questions = qs.data.filter((q) => q.activity_id === selectedActivityId);
  let html = `
    <div class="stats">
      <select id="peer-activity" aria-label="اختر النشاط">
        ${activities.map((item) => `<option value="${item.id}" ${item.id === selectedActivityId ? "selected" : ""}>${esc(item.title)}</option>`).join("")}
      </select>
      <span class="pill">إجابات الزملاء: ${peers.length}</span>
    </div>`;
  if (!questions.length) html += `<p class="empty">لا توجد أسئلة في هذا النشاط بعد.</p>`;

  questions.forEach((q, i) => {
    const rows = peers.filter((r) => r.question_id === q.id);
    html += `
      <details class="qblock" ${i === 0 ? "open" : ""}>
        <summary>
          <span class="qblock__title">${i + 1}. ${esc(q.body)}</span>
          <span class="qblock__count">${rows.length} إجابة</span>
        </summary>
        ${rows.length ? rows.map((r) => `
          <div class="peer">
            <div class="arow__who">${esc(r.student_name)}<span class="arow__time">${fmtTime(r.updated_at)}</span></div>
            <p class="arow__text" title="اضغط للتوسيع">${esc(r.body)}</p>
          </div>`).join("") : `<p class="empty">لم يجب أحد من زملائك على هذا السؤال بعد.</p>`}
      </details>`;
  });
  view.innerHTML = html;

  $("#peer-activity").addEventListener("change", (e) => { selectedActivityId = Number(e.target.value); renderPeers(); });
  view.querySelectorAll(".arow__text").forEach((p) => p.addEventListener("click", () => p.classList.toggle("open")));
}

/* ---------- الطالب: غياباتي ---------- */
async function renderMyAbsences() {
  const view = $("#view");
  const { data, error } = await db.from("absences").select("*").order("absent_on", { ascending: false });
  if (error) return fail(error, "تعذّر تحميل الغياب.");
  const n = data.length;
  view.innerHTML = `
    ${absenceWarningHTML(n)}
    <div class="card">
      <h2>غيابي</h2>
      <div class="absence-count ${n > ABSENCE_LIMIT ? "is-over" : ""}"><span>${n}</span> ${n === 1 ? "غياب" : "غيابات"}</div>
      <p class="muted">الحد المسموح ${ABSENCE_LIMIT} غيابات. تُسجَّل الغيابات من قبل المعلمة.</p>
      ${n ? data.map((a) => `<div class="user-row"><span>${fmtDay(a.absent_on)}</span><span class="muted">${esc(a.note || "")}</span></div>`).join("")
          : `<p class="empty">لا توجد غيابات مسجّلة.</p>`}
    </div>`;
}

/* ---------- الأدمن: تسجيل الغياب لكل طالب ---------- */
async function renderAbsencesAdmin() {
  const view = $("#view");
  view.innerHTML = `<p class="empty">جارٍ التحميل…</p>`;
  const [pr, ab] = await Promise.all([
    db.from("profiles").select("id, full_name, role").eq("role", "student"),
    db.from("absences").select("*").order("absent_on", { ascending: false }),
  ]);
  if (pr.error || ab.error) return fail(pr.error || ab.error, "تعذّر تحميل الغياب.");

  const byStudent = {};
  ab.data.forEach((a) => (byStudent[a.student_id] ||= []).push(a));
  const students = pr.data
    .map((p) => ({ ...p, list: byStudent[p.id] || [] }))
    .sort((a, b) => b.list.length - a.list.length || (a.full_name || "").localeCompare(b.full_name || "", "ar"));
  const over = students.filter((s) => s.list.length > ABSENCE_LIMIT).length;

  view.innerHTML = `
    <div class="stats">
      <span class="pill">عدد الطلاب: ${students.length}</span>
      <span class="pill ${over ? "pill--warn" : ""}">تجاوزوا الحد (أكثر من ${ABSENCE_LIMIT}): ${over}</span>
    </div>
    ${students.map((s) => `
      <details class="qblock" data-student="${s.id}" ${openAbsence.has(s.id) ? "open" : ""}>
        <summary>
          <span class="qblock__title">${esc(s.full_name || "بدون اسم")}</span>
          <span class="qblock__count absence-badge ${s.list.length > ABSENCE_LIMIT ? "is-over" : ""}">
            ${s.list.length > ABSENCE_LIMIT ? "⚠ " : ""}${s.list.length} ${s.list.length === 1 ? "غياب" : "غيابات"}
          </span>
        </summary>
        ${s.list.map((a) => `
          <div class="user-row" data-absence="${a.id}">
            <span>${fmtDay(a.absent_on)} <span class="muted">${esc(a.note || "")}</span></span>
            <button class="btn btn--ghost btn--sm" data-del>حذف</button>
          </div>`).join("") || `<p class="empty">لا غيابات.</p>`}
        <form class="absence-add" data-add>
          <input type="date" value="${today()}" required aria-label="تاريخ الغياب">
          <input type="text" maxlength="200" placeholder="ملاحظة (اختياري)" aria-label="ملاحظة">
          <button class="btn btn--primary btn--sm" type="submit">تسجيل غياب</button>
        </form>
      </details>`).join("")}`;

  // نتذكّر الطلاب المفتوحة بطاقاتهم كي لا تُغلق بعد كل إضافة
  view.querySelectorAll("details[data-student]").forEach((d) =>
    d.addEventListener("toggle", () => (d.open ? openAbsence.add(d.dataset.student) : openAbsence.delete(d.dataset.student))));

  view.querySelectorAll("form[data-add]").forEach((f) =>
    f.addEventListener("submit", async (e) => {
      e.preventDefault();
      const [dateEl, noteEl] = f.querySelectorAll("input");
      const student_id = f.closest("[data-student]").dataset.student;
      const { error } = await db.from("absences").insert({ student_id, absent_on: dateEl.value, note: noteEl.value.trim() || null });
      if (error) return fail(error, error.code === "23505" ? "هذا الغياب مسجّل مسبقاً لنفس اليوم." : "تعذّر تسجيل الغياب.");
      toast("تم تسجيل الغياب");
      renderAbsencesAdmin();
    }));

  view.querySelectorAll("[data-del]").forEach((b) =>
    b.addEventListener("click", async () => {
      if (!confirm("حذف هذا الغياب؟")) return;
      const id = Number(b.closest("[data-absence]").dataset.absence);
      const { error } = await db.from("absences").delete().eq("id", id);
      if (error) return fail(error, "تعذّر الحذف.");
      renderAbsencesAdmin();
    }));
}
const openAbsence = new Set();

boot();
