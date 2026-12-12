/* =====================================================================
   app.js — كل منطق الواجهة. لا يوجد backend خاص: المتصفح يكلّم Supabase مباشرة،
   وسياسات RLS في قاعدة البيانات هي التي تمنع الطالب من رؤية ما لا يخصه.
   ===================================================================== */
const { SUPABASE_URL, SUPABASE_ANON_KEY, USERNAME_DOMAIN } = window.APP_CONFIG;
const db = supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY);

const $ = (sel) => document.querySelector(sel);
const ROLE_LABEL = { student: "طالب", admin: "أدمن", super_admin: "سوبر أدمن" };

let me = null;              // صف profiles للمستخدم الحالي
let activities = [];        // جميع الأنشطة
let selectedActivityId = null;
let selectedQuestionId = null;
let selectedStudentQuestionId = null;
const studentDrafts = new Map();
let activity = null;

/* ---------- أدوات صغيرة ---------- */

// تهريب HTML: أي نص يكتبه الطالب يُعرض كنص عادي ولا يُنفَّذ كشيفرة (حماية من XSS)
const esc = (s) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

const fmtTime = (iso) =>
  new Date(iso).toLocaleString("ar", { dateStyle: "medium", timeStyle: "short" });

let toastTimer;
function toast(msg, kind = "") {
  const t = $("#toast");
  t.textContent = msg;
  t.classList.remove("toast--error", "toast--success");
  if (kind) t.classList.add(`toast--${kind}`);
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (t.hidden = true), 2600);
}

// أخطاء قاعدة البيانات تُعرض بجملة مفهومة بدل نص تقني
function fail(error, fallback = "حدث خطأ، حاول مرة أخرى.") {
  console.error(error);
  toast(fallback, "error");
}

function setButtonLoading(button, label) {
  const originalText = button.textContent;
  button.disabled = true;
  button.setAttribute("aria-busy", "true");
  button.textContent = label;
  return () => {
    button.disabled = false;
    button.removeAttribute("aria-busy");
    button.textContent = originalText;
  };
}

function showViewError(view, error, message, retry) {
  view.innerHTML = `
    <div class="error-state" role="alert">
      <span class="error-state__icon" aria-hidden="true">!</span>
      <h2>لم نتمكن من تحميل المحتوى</h2>
      <p>${message}</p>
      <button class="btn btn--soft" type="button">إعادة المحاولة</button>
    </div>`;
  observeReveals(view, "error");
  view.querySelector("button").addEventListener("click", retry);
  fail(error, message);
}

const revealedPanels = new Set();
let revealObserver = null;

function observeReveals(root, panel) {
  const elements = root.querySelectorAll(
    ".activity-card, .activity-picker, .activity-detail, .student-question, .manage-question, article.q, details.qblock, .arow, .card, .user-row, .manage-heading, .stats, .empty-state, .error-state",
  );
  const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  if (revealedPanels.has(panel) || reduceMotion || !("IntersectionObserver" in window)) {
    elements.forEach((element) => element.classList.add("is-visible"));
    revealedPanels.add(panel);
    return;
  }

  revealedPanels.add(panel);
  if (!revealObserver) {
    revealObserver = new IntersectionObserver((entries, observer) => {
      entries.forEach((entry) => {
        if (!entry.isIntersecting) return;
        entry.target.classList.add("is-visible");
        observer.unobserve(entry.target);
      });
    }, { threshold: 0.08, rootMargin: "0px 0px -24px 0px" });
  }

  elements.forEach((element, index) => {
    element.classList.add("reveal");
    element.style.setProperty("--reveal-delay", `${Math.min(index, 5) * 42}ms`);
    revealObserver.observe(element);
  });
}

function loadingMarkup(label) {
  return `
    <div class="loading-state" role="status">
      <span class="loading-state__spinner" aria-hidden="true"></span>
      <span>${label}</span>
      <div class="loading-skeleton" aria-hidden="true">
        <span class="loading-skeleton__card"></span>
        <span class="loading-skeleton__card"></span>
        <span class="loading-skeleton__card"></span>
      </div>
    </div>`;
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

  const btn = e.submitter || e.currentTarget.querySelector('button[type="submit"]');
  const restoreButton = setButtonLoading(btn, "جارٍ تسجيل الدخول…");
  let error;
  try {
    ({ error } = await db.auth.signInWithPassword({ email: id, password: $("#password").value }));
  } catch (requestError) {
    console.error(requestError);
    err.textContent = "تعذّر الاتصال. تحقق من الإنترنت وحاول مجدداً.";
    err.hidden = false;
    restoreButton();
    return;
  }
  restoreButton();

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
  view.innerHTML = loadingMarkup("جارٍ تحميل الأنشطة والأسئلة…");

  const [{ data: acts, error: ae }, { data: qs, error: e1 }, { data: ans, error: e2 }] = await Promise.all([
    db.from("activity").select("*").order("created_at", { ascending: false }).order("id", { ascending: false }),
    db.from("questions").select("*").order("position").order("id"),
    db.from("answers").select("*"),
  ]);
  if (ae || e1 || e2) return showViewError(view, ae || e1 || e2, "تحقق من اتصال الإنترنت وحاول مجدداً.", renderStudent);

  activities = acts || [];
  if (!activities.length) {
    view.innerHTML = `<div class="empty-state"><div class="empty-state__icon">؟</div><h2>لا توجد أنشطة حالياً</h2><p>ستظهر الأنشطة والأسئلة هنا بعد أن تضيفها المعلمة.</p></div>`;
    observeReveals(view, "student");
    return;
  }

  activity = activities.find((item) => item.id === selectedActivityId) || activities[0];
  selectedActivityId = activity.id;

  let html = `
    <div class="activity-heading">
      <div>
        <span class="eyebrow">الأنشطة المتاحة</span>
        <h1>أنشطتي وأسئلتي</h1>
      </div>
      <span class="pill-count">${activities.length} نشاط</span>
    </div>
    <div class="activity-picker">
      <label for="student-activity-select">اختر النشاط</label>
      <select id="student-activity-select">
        ${activities.map((item) => {
          const count = (qs || []).filter((q) => q.activity_id === item.id).length;
          return `<option value="${item.id}" ${item.id === selectedActivityId ? "selected" : ""}>${esc(item.title)} — ${item.is_open ? "مفتوح" : "مغلق"} · ${count} ${count === 1 ? "سؤال" : "أسئلة"}</option>`;
        }).join("")}
      </select>
    </div>`;

  const activityQuestions = (qs || []).filter((q) => q.activity_id === selectedActivityId);
  const byQ = Object.fromEntries((ans || []).map((a) => [a.question_id, a]));
  const closed = !activity.is_open;
  if (!activityQuestions.some((q) => q.id === selectedStudentQuestionId)) {
    selectedStudentQuestionId = activityQuestions.at(-1)?.id ?? null;
  }
  const selectedQuestion = activityQuestions.find((q) => q.id === selectedStudentQuestionId);

  html += `<section class="activity-detail">
    <div class="activity-detail__head">
      <div><span class="eyebrow">النشاط المحدد</span><h2>${esc(activity.title)}</h2></div>
      <span class="chip ${closed ? "chip--closed" : ""}">${closed ? "مغلق" : "مفتوح للإجابات"}</span>
    </div>`;
  if (activity.description) html += `<p class="activity-detail__desc">${esc(activity.description)}</p>`;
  if (closed) html += `<div class="notice">النشاط مغلق الآن، لا يمكن إرسال إجابات أو تعديلها.</div>`;
  if (!activityQuestions.length) html += `<div class="empty-state empty-state--small"><h3>لا توجد أسئلة في هذا النشاط بعد</h3><p>ستظهر الأسئلة عندما تضيفها المعلمة.</p></div>`;
    if (selectedQuestion) {
      const questionNumber = activityQuestions.findIndex((q) => q.id === selectedQuestion.id) + 1;
      const a = byQ[selectedQuestion.id];
      const answerBody = studentDrafts.has(selectedQuestion.id)
        ? studentDrafts.get(selectedQuestion.id)
        : a?.body ?? "";
      html += `
        <div class="question-picker">
          <label for="student-question-select">اختر السؤال</label>
          <select id="student-question-select">
            ${activityQuestions.map((q, i) => `<option value="${q.id}" ${q.id === selectedQuestion.id ? "selected" : ""}>السؤال ${i + 1}</option>`).join("")}
          </select>
        </div>
        <article class="card student-question-card q" data-q="${selectedQuestion.id}">
          <div class="student-question-card__heading">السؤال ${questionNumber}</div>
          <p class="student-question-card__prompt">${esc(selectedQuestion.body)}</p>
          <div class="q__body">
            <textarea aria-label="إجابة السؤال ${questionNumber}" ${closed ? "disabled" : ""} placeholder="اكتب إجابتك هنا">${esc(answerBody)}</textarea>
            <div class="q__foot">
              <button class="btn btn--primary" type="button" disabled>${a ? "حفظ التعديل" : "إرسال الإجابة"}</button>
              <span class="q__status ${a ? "saved" : ""}" role="status" aria-live="polite">${a ? "تم الحفظ " + fmtTime(a.updated_at) : "لم تُرسل بعد"}</span>
              <span class="q__count"></span>
          </div>
          </div>
        </article>`;
    }
  html += `</section>`;
  view.innerHTML = html;
  observeReveals(view, "student");

  $("#student-activity-select").addEventListener("change", (e) => {
    selectedActivityId = Number(e.target.value);
    selectedStudentQuestionId = null;
    renderStudent();
  });
  $("#student-question-select")?.addEventListener("change", (e) => {
    selectedStudentQuestionId = Number(e.target.value);
    renderStudent();
  });

  view.querySelectorAll("article.q").forEach((card) => {
    const qid = Number(card.dataset.q);
    const ta = card.querySelector("textarea");
    const btn = card.querySelector("button");
    const status = card.querySelector(".q__status");
    const count = card.querySelector(".q__count");
    let saved = byQ[qid]?.body ?? "";

    const refresh = () => {
      const v = ta.value.trim();
      studentDrafts.set(qid, ta.value);
      count.textContent = v ? `${v.split(/\s+/).length} كلمة` : "";
      btn.disabled = closed || !v || v === saved; // لا حفظ إلا عند وجود تغيير فعلي
    };
    ta.addEventListener("input", refresh);
    refresh();

    btn.addEventListener("click", async () => {
      const body = ta.value.trim();
      status.className = "q__status";
      status.textContent = "جارٍ الحفظ…";
      const restoreButton = setButtonLoading(btn, "جارٍ الحفظ…");

      // upsert: إدراج أول مرة، وتعديل نفس الصف لاحقاً (القيد unique(question_id, student_id))
      let data, error;
      try {
        ({ data, error } = await db
          .from("answers")
          .upsert({ question_id: qid, student_id: me.id, body }, { onConflict: "question_id,student_id" })
          .select("id, updated_at")
          .single());
      } catch (requestError) {
        restoreButton();
        status.textContent = "تعذّر الاتصال. إجابتك ما زالت محفوظة هنا؛ حاول مجدداً.";
        return fail(requestError, "تعذّر الاتصال. لم تُفقد إجابتك.");
      }

      if (error) {
        restoreButton();
        status.textContent = "تعذّر الحفظ. إجابتك ما زالت محفوظة هنا؛ حاول مجدداً.";
        return fail(error, "تعذّر حفظ الإجابة.");
      }
      saved = body;
      studentDrafts.set(qid, body);
      restoreButton();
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
  if (me.role === "super_admin") tabs.push({ id: "users", label: "المستخدمون", render: renderUsers });

  const nav = $("#tabs");
  nav.hidden = false;
  nav.setAttribute("aria-label", "أقسام لوحة الإدارة");
  nav.setAttribute("role", "tablist");
  nav.innerHTML = tabs.map((t) => `<button type="button" role="tab" aria-selected="false" data-id="${t.id}">${t.label}</button>`).join("");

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
  view.innerHTML = loadingMarkup("جارٍ تحميل الإجابات…");

  const [acts, qs, ans, scores, profiles] = await Promise.all([
    db.from("activity").select("*").order("created_at", { ascending: false }).order("id", { ascending: false }),
    db.from("questions").select("*").order("position").order("id"),
    db.from("answers").select("*"),
    db.from("ai_scores").select("*"),
    db.from("profiles").select("id, full_name, role"),
  ]);
  if (acts.error || qs.error || ans.error || scores.error || profiles.error)
    return showViewError(view, acts.error || qs.error || ans.error || scores.error || profiles.error, "تحقق من اتصال الإنترنت وحاول مجدداً.", renderAnswers);

  activities = acts.data || [];
  if (!activities.length) {
    view.innerHTML = `<div class="empty-state"><h2>لا توجد أنشطة بعد</h2><p>أنشئ نشاطاً من تبويب «الأسئلة والنشاط».</p></div>`;
    observeReveals(view, "answers");
    return;
  }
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
  if (!activityQuestions.some((q) => q.id === selectedQuestionId)) {
    selectedQuestionId = activityQuestions.at(-1)?.id ?? null;
  }
  const selectedQuestion = activityQuestions.find((q) => q.id === selectedQuestionId);

  let html = `
    <div class="stats">
      <select id="activity-select" aria-label="اختر النشاط">
        ${activities.map((item) => `<option value="${item.id}" ${item.id === selectedActivityId ? "selected" : ""}>${esc(item.title)}</option>`).join("")}
      </select>
      ${activityQuestions.length ? `<select id="question-select" aria-label="اختر السؤال">
        ${activityQuestions.map((q, i) => `<option value="${q.id}" ${q.id === selectedQuestionId ? "selected" : ""}>السؤال ${i + 1}: ${esc(q.body)}</option>`).join("")}
      </select>` : ""}
      <span class="pill">عدد الطلاب: ${studentsCount}</span>
      <span class="pill">عدد الإجابات: ${activityAnswers.length}</span>
      <button id="scan-all" class="btn btn--primary btn--sm" type="button">فحص الإجابات غير المفحوصة</button>
      <select id="sort" aria-label="الترتيب">
        <option value="ai" ${sortMode === "ai" ? "selected" : ""}>الأعلى احتمالاً للـ AI أولاً</option>
        <option value="name" ${sortMode === "name" ? "selected" : ""}>حسب اسم الطالب</option>
      </select>
    </div>`;

  if (!activityQuestions.length) html += `<p class="empty">لم تُضف أسئلة لهذا النشاط بعد. أضفها من تبويب «الأسئلة والنشاط».</p>`;

  (selectedQuestion ? [selectedQuestion] : []).forEach((q, i) => {
    const rows = activityAnswers.filter((a) => a.question_id === q.id);
    rows.sort(sortMode === "ai"
      ? (a, b) => totalScore(b) - totalScore(a)
      : (a, b) => nameOf[a.student_id].localeCompare(nameOf[b.student_id], "ar"));

    html += `
      <details class="qblock" open>
        <summary>
          <span class="qblock__title">${activityQuestions.findIndex((item) => item.id === q.id) + 1}. ${esc(q.body)}</span>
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
  observeReveals(view, "answers");

  $("#activity-select")?.addEventListener("change", (e) => {
    selectedActivityId = Number(e.target.value);
    selectedQuestionId = null;
    renderAnswers();
  });
  $("#question-select")?.addEventListener("change", (e) => {
    selectedQuestionId = Number(e.target.value);
    renderAnswers();
  });
  $("#sort")?.addEventListener("change", (e) => { sortMode = e.target.value; renderAnswers(); });

  view.querySelectorAll(".arow__text").forEach((p) => {
    p.setAttribute("tabindex", "0");
    p.setAttribute("role", "button");
    p.setAttribute("aria-expanded", "false");
    const toggle = () => {
      p.classList.toggle("open");
      p.setAttribute("aria-expanded", String(p.classList.contains("open")));
    };
    p.addEventListener("click", toggle);
    p.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        toggle();
      }
    });
  });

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
  view.innerHTML = loadingMarkup("جارٍ تحميل الأنشطة…");
  const [{ data: acts, error: ae }, { data: qs, error: qe }] = await Promise.all([
    db.from("activity").select("*").order("created_at", { ascending: false }).order("id", { ascending: false }),
    db.from("questions").select("*").order("position").order("id"),
  ]);
  if (ae || qe) return showViewError(view, ae || qe, "تحقق من اتصال الإنترنت وحاول مجدداً.", renderManage);

  activities = acts || [];
  if (!activities.some((item) => item.id === selectedActivityId)) selectedActivityId = activities[0]?.id || null;
  activity = activities.find((item) => item.id === selectedActivityId) || null;
  const activityQuestions = (qs || []).filter((q) => q.activity_id === selectedActivityId);

  view.innerHTML = `
    <div class="manage-heading">
      <div><span class="eyebrow">مكتبة الأنشطة</span><h1>الأنشطة والأسئلة</h1></div>
      <button id="new-activity" class="btn btn--primary" type="button" aria-haspopup="dialog" aria-controls="new-activity-dialog">+ نشاط جديد</button>
    </div>
    <div class="activity-picker">
      <label for="manage-activity-select">اختر النشاط لإدارة أسئلته</label>
      <select id="manage-activity-select">
        ${activities.map((item) => {
          const count = (qs || []).filter((q) => q.activity_id === item.id).length;
          return `<option value="${item.id}" ${item.id === selectedActivityId ? "selected" : ""}>${esc(item.title)} — ${item.is_open ? "مفتوح" : "مغلق"} · ${count} ${count === 1 ? "سؤال" : "أسئلة"}</option>`;
        }).join("")}
      </select>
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
            <details class="manage-question" ${i === activityQuestions.length - 1 ? "open" : ""}>
              <summary>
                <span class="manage-question__number">السؤال ${i + 1}</span>
                <span class="manage-question__preview">${esc(q.body)}</span>
              </summary>
              <div class="list-item" data-id="${q.id}">
                <textarea aria-label="نص السؤال ${i + 1}" style="min-height:70px">${esc(q.body)}</textarea>
                <div class="row row--end" style="margin-top:8px">
                  <button class="btn btn--soft btn--sm" data-act="save">حفظ</button>
                  <button class="btn btn--danger btn--sm" data-act="del">حذف</button>
                </div>
              </div>
            </details>`).join("") : `<div class="empty-state empty-state--small"><h3>لا توجد أسئلة بعد</h3><p>أضف أول سؤال لهذا النشاط.</p></div>`}
        </div>
        <label for="new-q">سؤال جديد</label>
        <textarea id="new-q" aria-label="نص السؤال الجديد" style="min-height:70px" placeholder="اكتب نص السؤال"></textarea>
        <div class="row row--end" style="margin-top:10px"><button id="add-q" class="btn btn--primary" type="button">إضافة السؤال</button></div>
      </div>` : `<div class="empty-state"><h2>ابدأ نشاطاً جديداً</h2><p>أنشئ نشاطاً وأضف له الأسئلة.</p></div>`}
    <dialog id="new-activity-dialog" class="dialog" aria-labelledby="new-activity-title">
      <form id="new-activity-form" class="dialog__card">
        <div class="card-heading">
          <div><span class="eyebrow">نشاط جديد</span><h2 id="new-activity-title">إنشاء نشاط</h2></div>
          <button class="btn btn--ghost btn--sm" type="button" data-dialog-close aria-label="إغلاق النافذة">إغلاق</button>
        </div>
        <label for="new-activity-name">اسم النشاط</label>
        <input id="new-activity-name" name="title" type="text" required autocomplete="off" placeholder="مثال: مراجعة الوحدة الأولى">
        <p id="new-activity-error" class="error" role="alert" hidden></p>
        <div class="dialog__actions">
          <button class="btn btn--ghost" type="button" data-dialog-close>إلغاء</button>
          <button class="btn btn--primary" type="submit">إنشاء النشاط</button>
        </div>
      </form>
    </dialog>`;
  observeReveals(view, "manage");

  $("#manage-activity-select")?.addEventListener("change", (e) => {
      selectedActivityId = Number(e.target.value);
      selectedQuestionId = null;
      renderManage();
  });

  const activityDialog = $("#new-activity-dialog");
  $("#new-activity")?.addEventListener("click", () => activityDialog.showModal());
  $("#new-activity-name").addEventListener("input", (e) => e.currentTarget.setCustomValidity(""));
  activityDialog.querySelectorAll("[data-dialog-close]").forEach((button) =>
    button.addEventListener("click", () => activityDialog.close()));
  $("#new-activity-form")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const form = e.currentTarget;
    if (!form.reportValidity()) return;
    const titleInput = $("#new-activity-name");
    const title = titleInput.value.trim();
    if (!title) {
      titleInput.setCustomValidity("اكتب اسم النشاط.");
      titleInput.reportValidity();
      return;
    }
    titleInput.setCustomValidity("");
    const errorMessage = $("#new-activity-error");
    errorMessage.hidden = true;
    const btn = form.querySelector('button[type="submit"]');
    const restoreButton = setButtonLoading(btn, "جارٍ الإنشاء…");
    try {
      const { data, error } = await db.from("activity").insert({
        title,
        description: "",
        is_open: true,
      }).select("*").single();
      if (error) {
        errorMessage.textContent = "تعذّر إنشاء النشاط. تحقق من الاتصال وحاول مجدداً.";
        errorMessage.hidden = false;
        return fail(error, "تعذّر إنشاء النشاط.");
      }
      selectedActivityId = data.id;
      activityDialog.close();
      toast("تم إنشاء النشاط", "success");
      renderManage();
    } catch (requestError) {
      errorMessage.textContent = "تعذّر الاتصال. بقي اسم النشاط محفوظاً في الحقل.";
      errorMessage.hidden = false;
      fail(requestError, "تعذّر الاتصال. بقي اسم النشاط محفوظاً.");
    } finally {
      restoreButton();
    }
  });

  $("#act-save")?.addEventListener("click", async () => {
    const btn = $("#act-save");
    const patch = {
      title: $("#act-title").value.trim() || "النشاط",
      description: $("#act-desc").value.trim(),
      is_open: $("#act-open").checked,
    };
    const restoreButton = setButtonLoading(btn, "جارٍ الحفظ…");
    try {
      const { error } = await db.from("activity").update(patch).eq("id", selectedActivityId);
      if (error) return fail(error, "تعذّر حفظ الإعدادات.");
      Object.assign(activity, patch);
      toast("تم حفظ الإعدادات", "success");
      renderManage();
    } catch (requestError) {
      fail(requestError, "تعذّر الاتصال. بقيت التعديلات في الحقول.");
    } finally {
      restoreButton();
    }
  });

  $("#act-delete")?.addEventListener("click", async () => {
    if (!confirm("سيحذف النشاط وكل أسئلته وإجابات الطلاب المرتبطة به. متابعة؟")) return;
    const btn = $("#act-delete");
    const restoreButton = setButtonLoading(btn, "جارٍ الحذف…");
    try {
      const { error } = await db.from("activity").delete().eq("id", selectedActivityId);
      if (error) return fail(error, "تعذّر حذف النشاط.");
      selectedActivityId = null;
      toast("تم حذف النشاط", "success");
      renderManage();
    } catch (requestError) {
      fail(requestError, "تعذّر الاتصال. لم يتم حذف النشاط.");
    } finally {
      restoreButton();
    }
  });

  $("#add-q")?.addEventListener("click", async () => {
    const body = $("#new-q").value.trim();
    if (!body) return toast("اكتب نص السؤال أولاً");
    const position = (activityQuestions.at(-1)?.position ?? 0) + 1;
    const btn = $("#add-q");
    const restoreButton = setButtonLoading(btn, "جارٍ إضافة السؤال…");
    try {
      const { error } = await db.from("questions").insert({ activity_id: selectedActivityId, body, position });
      if (error) return fail(error, "تعذّرت إضافة السؤال.");
      toast("تمت إضافة السؤال", "success");
      renderManage();
    } catch (requestError) {
      fail(requestError, "تعذّر الاتصال. بقي نص السؤال في الحقل.");
    } finally {
      restoreButton();
    }
  });

  $("#qlist")?.addEventListener("click", async (e) => {
    const act = e.target.dataset.act;
    if (!act) return;
    const item = e.target.closest(".list-item");
    const id = Number(item.dataset.id);

    if (act === "save") {
      const body = item.querySelector("textarea").value.trim();
      if (!body) return toast("نص السؤال فارغ");
      const btn = e.target;
      const restoreButton = setButtonLoading(btn, "جارٍ الحفظ…");
      try {
        const { error } = await db.from("questions").update({ body }).eq("id", id);
        if (error) return fail(error, "تعذّر حفظ السؤال.");
        toast("تم حفظ السؤال", "success");
      } catch (requestError) {
        fail(requestError, "تعذّر الاتصال. بقي نص السؤال في الحقل.");
      } finally {
        restoreButton();
      }
    }
    if (act === "del") {
      // حذف السؤال يحذف معه إجابات الطلاب عليه (on delete cascade)، لذا نؤكد أولاً
      if (!confirm("سيُحذف السؤال وكل الإجابات المرتبطة به. متابعة؟")) return;
      const btn = e.target;
      const restoreButton = setButtonLoading(btn, "جارٍ الحذف…");
      try {
        const { error } = await db.from("questions").delete().eq("id", id);
        if (error) return fail(error, "تعذّر حذف السؤال.");
        renderManage();
      } catch (requestError) {
        fail(requestError, "تعذّر الاتصال. لم يتم حذف السؤال.");
      } finally {
        restoreButton();
      }
    }
  });
}

/* ---------- تبويب المستخدمين (سوبر أدمن فقط): تعيين الأدمن ---------- */
async function renderUsers() {
  const view = $("#view");
  view.innerHTML = loadingMarkup("جارٍ تحميل المستخدمين…");
  const { data, error } = await db.from("profiles").select("*").order("full_name");
  if (error) return showViewError(view, error, "تحقق من اتصال الإنترنت وحاول مجدداً.", renderUsers);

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
  observeReveals(view, "users");

  view.querySelectorAll(".user-row select").forEach((sel) =>
    sel.addEventListener("change", async () => {
      const id = sel.closest(".user-row").dataset.id;
      const { error } = await db.from("profiles").update({ role: sel.value }).eq("id", id);
      if (error) { fail(error, "تعذّر تغيير الدور."); return renderUsers(); }
      toast("تم تحديث الدور");
    }));
}

boot();
