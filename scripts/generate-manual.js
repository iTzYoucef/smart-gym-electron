'use strict';

const fs = require('fs');
const path = require('path');
const { app, BrowserWindow } = require('electron');

function buildManualHtml(cfg) {
  const {
    dir = 'rtl',
    lang = 'ar',
    fontFamily = "'Cairo', 'Segoe UI', 'Tahoma', sans-serif",
    docTitle,
    docSubtitle,
    versionBadge,
    metaItems,
    tocTitle,
    tocItems,
    chaptersHtml,
  } = cfg;

  return `<!DOCTYPE html>
<html lang="${lang}" dir="${dir}">
<head>
<meta charset="UTF-8" />
<title>${docTitle}</title>
<style>
  :root {
    --dir: ${dir};
    --font-main: ${fontFamily};
    --font-mono: 'Consolas', 'Courier New', monospace;
    --accent: #10B981;
    --accent-dark: #047857;
    --accent-soft: #ECFDF5;
    --ink: #0F172A;
    --ink-2: #334155;
    --muted: #64748B;
    --border: #E2E8F0;
    --surface: #F8FAFC;
    --carbon: #0B0D10;
    --graphite: #15181E;
    --warn-bg: #FFFBEB;
    --warn-border: #F59E0B;
    --info-bg: #F0FDF4;
    --info-border: #10B981;
  }

  @page {
    size: A4;
    margin: 20mm 16mm 20mm 16mm;
  }
  @page :first {
    margin: 0;
  }

  * { box-sizing: border-box; margin: 0; padding: 0; }
  html, body {
    font-family: var(--font-main);
    color: var(--ink);
    background: #FFFFFF;
    font-size: 10.5pt;
    line-height: 1.72;
    direction: ${dir};
    -webkit-print-color-adjust: exact;
    print-color-adjust: exact;
  }

  .cover-page {
    height: 297mm;
    width: 210mm;
    background: var(--carbon);
    color: #F4F4F5;
    padding: 28mm 22mm 24mm;
    display: flex;
    flex-direction: column;
    justify-content: space-between;
    page-break-after: always;
    position: relative;
  }
  .cover-top {
    display: flex;
    align-items: center;
    justify-content: space-between;
    border-bottom: 1px solid rgba(255,255,255,0.12);
    padding-bottom: 14px;
  }
  .cover-brand {
    display: flex;
    align-items: center;
    gap: 12px;
  }
  .cover-logo-box {
    width: 44px;
    height: 44px;
    border-radius: 10px;
    background: rgba(16,185,129,0.15);
    border: 1px solid rgba(16,185,129,0.45);
    color: #10B981;
    display: grid;
    place-items: center;
    font-weight: 800;
    font-size: 14pt;
  }
  .cover-brand-name { font-size: 13pt; font-weight: 700; color: #FFFFFF; }
  .cover-version {
    padding: 4px 12px;
    border-radius: 6px;
    background: rgba(16,185,129,0.15);
    border: 1px solid rgba(16,185,129,0.4);
    color: #34D399;
    font-size: 9.5pt;
    font-weight: 700;
  }

  .cover-hero { margin: auto 0; }
  .cover-tag {
    display: inline-block;
    color: #10B981;
    font-size: 10pt;
    font-weight: 700;
    letter-spacing: 0.04em;
    margin-bottom: 12px;
  }
  .cover-title {
    font-size: 30pt;
    font-weight: 800;
    line-height: 1.25;
    color: #FFFFFF;
    margin-bottom: 14px;
  }
  .cover-subtitle {
    font-size: 12.5pt;
    color: #A1A1AA;
    max-width: 155mm;
    line-height: 1.75;
    margin-bottom: 28px;
  }
  .cover-highlights {
    display: grid;
    grid-template-columns: repeat(2, 1fr);
    gap: 12px;
  }
  .cover-hl-card {
    background: var(--graphite);
    border: 1px solid rgba(255,255,255,0.09);
    border-radius: 10px;
    padding: 14px 16px;
  }
  .cover-hl-card strong {
    display: block;
    color: #FFFFFF;
    font-size: 10.5pt;
    margin-bottom: 4px;
  }
  .cover-hl-card span {
    color: #A1A1AA;
    font-size: 9.2pt;
  }

  .cover-footer {
    border-top: 1px solid rgba(255,255,255,0.12);
    padding-top: 14px;
    display: grid;
    grid-template-columns: repeat(3, 1fr);
    gap: 12px;
    font-size: 9pt;
    color: #A1A1AA;
  }
  .cover-footer strong { color: #F4F4F5; display: block; margin-bottom: 2px; }

  .toc-page { page-break-after: always; }
  .section-kicker {
    font-size: 8.5pt;
    font-weight: 700;
    color: var(--accent-dark);
    text-transform: uppercase;
    margin-bottom: 4px;
  }
  h1.page-title {
    font-size: 20pt;
    font-weight: 800;
    color: var(--ink);
    border-bottom: 2px solid var(--accent);
    padding-bottom: 8px;
    margin-bottom: 18px;
  }
  .toc-list { display: flex; flex-direction: column; gap: 8px; }
  .toc-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 10px 14px;
    background: var(--surface);
    border: 1px solid var(--border);
    border-radius: 8px;
  }
  .toc-row-left { display: flex; align-items: center; gap: 12px; }
  .toc-num {
    width: 26px;
    height: 26px;
    border-radius: 6px;
    background: var(--accent-soft);
    color: var(--accent-dark);
    border: 1px solid #A7F3D0;
    display: grid;
    place-items: center;
    font-weight: 800;
    font-size: 9.5pt;
    font-variant-numeric: tabular-nums;
  }
  .toc-title { font-weight: 700; font-size: 10.5pt; color: var(--ink); }
  .toc-desc  { font-size: 9pt; color: var(--muted); }

  .chapter { margin-bottom: 22px; }
  .chapter-break { page-break-before: always; }
  .chapter-header {
    display: flex;
    align-items: center;
    gap: 10px;
    border-bottom: 1.5px solid var(--border);
    padding-bottom: 8px;
    margin-bottom: 12px;
    margin-top: 8px;
    break-after: avoid;
  }
  .chapter-badge {
    padding: 3px 10px;
    border-radius: 6px;
    background: var(--ink);
    color: #FFFFFF;
    font-size: 9pt;
    font-weight: 700;
  }
  .chapter-header h2 { font-size: 15pt; font-weight: 800; color: var(--ink); }
  h3 {
    font-size: 11.5pt;
    font-weight: 700;
    color: var(--ink);
    margin: 14px 0 6px;
    break-after: avoid;
  }
  p { color: var(--ink-2); margin-bottom: 8px; }
  ul, ol { margin: 6px 0 12px; padding-inline-start: 20px; color: var(--ink-2); }
  li { margin-bottom: 4px; }
  li strong { color: var(--ink); }

  table {
    width: 100%;
    border-collapse: collapse;
    margin: 10px 0 14px;
    font-size: 9.4pt;
    break-inside: avoid;
  }
  th, td {
    border: 1px solid var(--border);
    padding: 7px 10px;
    text-align: start;
    vertical-align: top;
  }
  th { background: var(--surface); color: var(--ink); font-weight: 700; }
  tr:nth-child(even) td { background: #FCFDFF; }
  code, kbd {
    font-family: var(--font-mono);
    font-size: 8.8pt;
    padding: 1px 6px;
    border-radius: 4px;
    background: #F1F5F9;
    border: 1px solid #CBD5E1;
    color: #0F172A;
    direction: ltr;
    unicode-bidi: embed;
    display: inline-block;
  }

  .callout {
    border-radius: 8px;
    padding: 10px 14px;
    margin: 10px 0 14px;
    border: 1px solid #A7F3D0;
    background: var(--info-bg);
    break-inside: avoid;
  }
  .callout.warn {
    border-color: #FCD34D;
    background: var(--warn-bg);
  }
  .callout-title { font-weight: 800; font-size: 9.8pt; color: var(--ink); margin-bottom: 3px; }
  .callout p { margin: 0; font-size: 9.4pt; }

  .grid-2 {
    display: grid;
    grid-template-columns: repeat(2, 1fr);
    gap: 10px;
    margin: 8px 0 12px;
    break-inside: avoid;
  }
  .mini-box {
    border: 1px solid var(--border);
    background: var(--surface);
    border-radius: 8px;
    padding: 10px 12px;
  }
  .mini-box strong { display: block; font-size: 9.8pt; margin-bottom: 3px; color: var(--ink); }
  .mini-box p { margin: 0; font-size: 9pt; }
</style>
</head>
<body>

  <section class="cover-page">
    <div class="cover-top">
      <div class="cover-brand">
        <div class="cover-logo-box">SG</div>
        <div>
          <div class="cover-brand-name">Smart Gym</div>
          <div style="font-size:9pt;color:#A1A1AA;">نظام الإدارة الذكي للصالات الرياضية</div>
        </div>
      </div>
      <span class="cover-version">${versionBadge}</span>
    </div>

    <div class="cover-hero">
      <div class="cover-tag">الدليل التشغيلي الرسمي للعميل والإدارة</div>
      <h1 class="cover-title">${docTitle}</h1>
      <p class="cover-subtitle">${docSubtitle}</p>

      <div class="cover-highlights">
        <div class="cover-hl-card">
          <strong>العمل دون إنترنت 100%</strong>
          <span>قاعدة بيانات SQLite محلية فائقة السرعة مع وضع WAL وأرشفة تلقائية.</span>
        </div>
        <div class="cover-hl-card">
          <strong>إدارة الأعضاء والاشتراكات</strong>
          <span>ترقيم صفحات سريع، بحث فوري، تجميد، ديون، وتتبع الحصص.</span>
        </div>
        <div class="cover-hl-card">
          <strong>الأجهزة الذكية و NFC</strong>
          <span>دعم قارئات PC/SC وبطاقات NFC وبوابات Arduino / ESP32 وشاشة المتدرب.</span>
        </div>
        <div class="cover-hl-card">
          <strong>المدرب الذكي الهجين</strong>
          <span>محرك محلي مدمج (Mifflin-St Jeor) مع خيار الربط السحابي (API) وتنبيهات الانقطاع.</span>
        </div>
      </div>
    </div>

    <div class="cover-footer">
      ${metaItems.map((m) => `<div><strong>${m.label}</strong><span>${m.value}</span></div>`).join('')}
    </div>
  </section>

  <section class="toc-page">
    <div class="section-kicker">الفهرس العام</div>
    <h1 class="page-title">${tocTitle}</h1>
    <div class="toc-list">
      ${tocItems.map((item, idx) => `
        <div class="toc-row">
          <div class="toc-row-left">
            <span class="toc-num">${idx + 1}</span>
            <div>
              <div class="toc-title">${item.title}</div>
              <div class="toc-desc">${item.desc}</div>
            </div>
          </div>
        </div>
      `).join('')}
    </div>

    <div class="callout" style="margin-top:18px;">
      <div class="callout-title">ملاحظة حول اللغات والمظهر</div>
      <p>يدعم النظام التبديل الفوري بين <strong>العربية (RTL)</strong> و<strong>الإنجليزية (LTR)</strong>، وبين <strong>المظهر الداكن (Carbon Dark)</strong> و<strong>المظهر الفاتح (Light Mode)</strong> من الشريط العلوي في أي وقت دون فقدان البيانات.</p>
    </div>
  </section>

  ${chaptersHtml}

</body>
</html>`;
}

const AR_CONFIG = {
  dir: 'rtl',
  lang: 'ar',
  docTitle: 'دليل المستخدم الشامل — Smart Gym',
  docSubtitle: 'مرجع عملي متكامل لإدارة الصالة الرياضية، تسجيل الحضور والباركود وNFC، الاشتراكات والديون، نقطة البيع (POS)، المدرب الذكي، النسخ الاحتياطي التلقائي، وصلاحيات الفريق.',
  versionBadge: 'الإصدار 1.0.0 · سطح المكتب',
  metaItems: [
    { label: 'بيئة التشغيل', value: 'Windows Desktop (Electron + SQLite)' },
    { label: 'اللغات المدعومة', value: 'العربية (RTL) / الإنجليزية (LTR)' },
    { label: 'نموذج الأمان', value: 'صلاحيات المدير والكوتش (RBAC) + قفل الاستقبال' },
  ],
  tocTitle: 'محتويات الدليل',
  tocItems: [
    { title: '1. البدء السريع وتسجيل الدخول', desc: 'بيانات الدخول الافتراضية، الصلاحيات (RBAC)، وقفل الاستقبال السريع Ctrl+L' },
    { title: '2. لوحة التحكم والإحصائيات والتصدير', desc: 'المؤشرات الحيوية، زر إخفاء المداخيل، تنبيهات الانتهاء، والتصدير المحاسبي CSV' },
    { title: '3. إدارة الأعضاء والبطاقة الرقمية', desc: 'إضافة وتعديل الأعضاء، الكاميرا، البحث والترتيب، وسجل التطور والباركود QR' },
    { title: '4. الاشتراكات والديون ونظام الحصص', desc: 'الباقات، الدفع الجزئي وتسوية الديون، التجميد، وتتبع الحصص' },
    { title: '5. الحضور، حصة الزائر، NFC، وبوابة الدخول', desc: 'المسح السريع F2، مبرمج بطاقات NFC، قفل Arduino/ESP32، وشاشة المتدرب' },
    { title: '6. نقطة البيع المصغرة (Mini POS)', desc: 'إدارة المخزون والتصنيفات، السلة، إتمام البيع، ومبيعات اليوم' },
    { title: '7. المدرب الذكي الهجين ورادار الانقطاع', desc: 'المحرك المحلي (Mifflin-St Jeor)، ربط API الخارجي، PDF، واتساب، ورادار +10 أيام' },
    { title: '8. الإعدادات، سجل النشاطات، والنسخ الاحتياطي التلقائي', desc: 'إعدادات الجلسة، المظهر، النسخ التلقائي المجدول، والاستعادة الآمنة' },
    { title: '9. اختصارات لوحة المفاتيح واستكشاف الأخطاء', desc: 'مرجع الاختصارات السريعة وأهم التنبيهات والحلول العملية' },
  ],
  chaptersHtml: `
    <section class="chapter">
      <div class="chapter-header">
        <span class="chapter-badge">الفصل 01</span>
        <h2>البدء السريع، الصلاحيات (RBAC)، وقفل الاستقبال</h2>
      </div>

      <h3>1.1 تسجيل الدخول الأولي</h3>
      <p>عند تشغيل التطبيق لأول مرة، ينشئ النظام قاعدة بيانات محلية <code>gym.db</code> مع حساب مدير عام افتراضي للبدء الفوري:</p>
      <ul>
        <li><strong>اسم المستخدم الافتراضي:</strong> <code>admin</code></li>
        <li><strong>كلمة المرور الافتراضية:</strong> <code>admin123</code></li>
      </ul>
      <div class="callout warn">
        <div class="callout-title">توصية أمنية مهمة</div>
        <p>بعد تسجيل الدخول الأول، انتقل إلى قسم <strong>إدارة المدربين</strong> واضغط على <strong>تغيير كلمة مرور المدير</strong> لاستبدال كلمة المرور الافتراضية فوراً.</p>
      </div>

      <h3>1.2 نظام الصلاحيات (Admin vs Coach)</h3>
      <p>يعتمد النظام على دورين محددين لضمان حماية البيانات المالية والإعدادات الحساسة:</p>
      <table>
        <thead>
          <tr><th>القسم / الصلاحية</th><th>المدير العام (Admin)</th><th>المدرب / الاستقبال (Coach)</th></tr>
        </thead>
        <tbody>
          <tr><td>تسجيل الحضور، الأعضاء، الاشتراكات، وحصة الزائر</td><td>كامل الصلاحية</td><td>إضافة وتعديل وتجديد وتسوية</td></tr>
          <tr><td>حذف عضو، حذف اشتراك، أو حذف خطة مدرب ذكي</td><td>مسموح</td><td>غير مسموح (مقيد للمدير)</td></tr>
          <tr><td>مؤشر الإيرادات الشهرية، التحليلات المالية، والتصدير المحاسبي</td><td>مسموح</td><td>مخفي لحماية الخصوصية المالية</td></tr>
          <tr><td>إتمام المبيعات في نقطة البيع (POS)</td><td>مسموح</td><td>مسموح</td></tr>
          <tr><td>إضافة/تعديل/حذف منتجات نقطة البيع</td><td>مسموح</td><td>عرض وبيع فقط</td></tr>
          <tr><td>إدارة حسابات المدربين وسجل النشاطات (Audit Logs)</td><td>مسموح</td><td>مخفي</td></tr>
          <tr><td>إعدادات الهوية، الجلسات، API، الأجهزة، والنسخ الاحتياطي</td><td>مسموح</td><td>إعدادات المظهر الشخصي فقط</td></tr>
        </tbody>
      </table>

      <h3>1.3 قفل الاستقبال السريع (Quick Reception Lock)</h3>
      <p>لحماية الخصوصية عند مغادرة مكتب الاستقبال مؤقتاً، اضغط <code>Ctrl+L</code> (أو أيقونة الدرع في الشريط العلوي). تظهر شاشة قفل تعرض شعار الصالة والساعة الحية وحقل فك القفل بكلمة مرور الموظف الحالي، مع بقاء <strong>ماسح الباركود/NFC نشطاً في الخلفية</strong> لتسجيل دخول الأعضاء دون كشف أي أرقام مالية.</p>
    </section>

    <section class="chapter chapter-break">
      <div class="chapter-header">
        <span class="chapter-badge">الفصل 02</span>
        <h2>لوحة التحكم، الإحصائيات، والتصدير المحاسبي</h2>
      </div>

      <h3>2.1 مؤشرات الأداء الرئيسية (KPIs)</h3>
      <p>تعرض لوحة التحكم أربع بطاقات تفاعلية قابلة للنقر للانتقال المباشر:</p>
      <ul>
        <li><strong>الأعضاء النشطون:</strong> إجمالي الأعضاء أصحاب الاشتراكات السارية حالياً مع منحنى أسبوعي.</li>
        <li><strong>إيرادات الشهر (للمدير فقط):</strong> الإجمالي الشهري مقسّماً بين الاشتراكات ومبيعات POS، مع <strong>زر العين</strong> لإخفاء المبلغ فوراً أثناء وجود أشخاص أمام الشاشة.</li>
        <li><strong>حضور اليوم:</strong> عدد الزيارات المسجلة اليوم مع تتبع النشاط اليومي.</li>
        <li><strong>تنتهي خلال 3 أيام:</strong> تنبيه فوري للاشتراكات القريبة من الانتهاء.</li>
      </ul>

      <h3>2.2 الإجراءات السريعة، سجل الدخول، وتنبيهات الانتهاء</h3>
      <ul>
        <li><strong>شريط الإجراءات السريعة:</strong> أربع بطاقات كبيرة للوصول السريع إلى: <strong>تسجيل حضور</strong> (<code>F2</code>)، <strong>اشتراك جديد</strong> (<code>Alt+2</code>)، <strong>عضو جديد</strong> (<code>Alt+1</code>)، و<strong>المدرب الذكي</strong> (<code>Alt+4</code>).</li>
        <li><strong>تنبيهات انتهاء الاشتراك:</strong> تعرض الأعضاء المنتهية اشتراكاتهم أو القريبة من الانتهاء مع زر <strong>واتساب</strong> (لنسخ رسالة التذكير الجاهزة) وزر <strong>تجديد</strong> الفوري.</li>
      </ul>

      <h3>2.3 الإحصائيات والتصدير المحاسبي (Admin)</h3>
      <p>يوفّر قسم <strong>الإحصائيات</strong> رسوماً بيانية تفاعلية للإيرادات وساعات الذروة وتوزيع الأهداف ولوحة شرف الأكثر حضوراً، بالإضافة إلى شريط <strong>التصدير المحاسبي (CSV / Excel)</strong> لتصدير ملخص شهري أو نطاق تاريخ مخصص.</p>
    </section>

    <section class="chapter chapter-break">
      <div class="chapter-header">
        <span class="chapter-badge">الفصل 03</span>
        <h2>إدارة الأعضاء والبطاقة الرقمية</h2>
      </div>

      <h3>3.1 إضافة وتعديل عضو</h3>
      <p>من زر <strong>إضافة عضو جديد</strong> (أو <code>Alt+1</code>) يمكنك تسجيل بيانات العضو كاملة: الاسم الكامل (إلزامي)، الهاتف، الباركود أو NFC UID (يتم توليده تلقائياً إذا تُرك فارغاً)، الجنس، <strong>العمر</strong>، الوزن (كغ)، الطول (سم)، والهدف التدريبي، مع إمكانية <strong>التقاط صورة بالكاميرا (Webcam)</strong> أو رفع صورة من الجهاز.</p>

      <h3>3.2 البحث السريع، الترتيب، وترقيم الصفحات</h3>
      <ul>
        <li><strong>بحث شامل في SQLite:</strong> ابحث بالاسم أو الهاتف أو الباركود أو NFC UID أو رقم العضو (ID) عبر كامل قاعدة البيانات.</li>
        <li><strong>الترتيب المتقدم:</strong> رتّب القائمة حسب <strong>تاريخ التسجيل</strong>، أو <strong>حسب الحرف (الاسم)</strong>، أو <strong>حسب الاشتراك</strong> مع زر عكس الاتجاه (<code>من الأعلى للأسفل</code> / <code>من الأسفل للأعلى</code>).</li>
        <li><strong>ترقيم الصفحات:</strong> اختر عرض <code>10</code> أو <code>25</code> أو <code>50</code> أو <code>100</code> سجل في الصفحة للحفاظ على سرعة الأداء مع آلاف الأعضاء.</li>
      </ul>

      <h3>3.3 ملف العضو التفصيلي والبطاقة الرقمية (QR)</h3>
      <p>بالضغط على زر <strong>التفاصيل</strong> بجانب أي عضو، يمكنك استعراض بطاقته الرقمية المزودة برمز <strong>QR</strong>، وتسجيل قياسات التطور (الوزن ونسبة الدهون والملاحظات)، واستعراض سجل اشتراكاته، أو فتح <strong>مبرمج بطاقات NFC</strong> لربط بطاقته.</p>
    </section>

    <section class="chapter chapter-break">
      <div class="chapter-header">
        <span class="chapter-badge">الفصل 04</span>
        <h2>الاشتراكات، الديون، التجميد، ونظام الحصص</h2>
      </div>

      <h3>4.1 إنشاء وتجديد الاشتراك</h3>
      <p>يدعم النظام الباقات الجاهزة (<code>شهر 30 يوم</code>، <code>3 أشهر 90 يوم</code>، <code>6 أشهر 180 يوم</code>، <code>سنة 365 يوم</code>، <code>VIP</code>) بالإضافة إلى <strong>مدة مخصصة</strong> بعدد أيام محدد. عند تفعيل <strong>نظام الحصص المحددة</strong> من الإعدادات، يمكن ربط الاشتراك بعدد حصص (مثل 12، 16، 30 حصة أو غير محدود) يُخصم منها تلقائياً عند كل حضور.</p>

      <h3>4.2 الدفع الجزئي وتسوية الديون</h3>
      <p>عند إضافة اشتراك، يمكنك إدخال <strong>المبلغ المدفوع</strong>؛ وإذا كان أقل من سعر الباقة يحسب النظام <strong>المتبقي (الدين)</strong> تلقائياً ويعرض شارة الدين بجانب الاشتراك مع زر <strong>تسوية الدين</strong> لتحصيل الباقي لاحقاً.</p>

      <h3>4.3 تجميد وفك تجميد الاشتراك (Freeze / Unfreeze)</h3>
      <p>في حال سفر أو إصابة العضو، يمكنك تجميد اشتراكه؛ وعند فك التجميد يقوم النظام تلقائياً بحساب أيام التجميد وإضافتها لتمديد تاريخ انتهاء الاشتراك مع الحفاظ على سجل التجميد.</p>
    </section>

    <section class="chapter chapter-break">
      <div class="chapter-header">
        <span class="chapter-badge">الفصل 05</span>
        <h2>الحضور، حصة الزائر، NFC، وبوابة الدخول</h2>
      </div>

      <h3>5.1 تسجيل الحضور السريع ومنع التكرار</h3>
      <ul>
        <li>اضغط <code>F2</code> (أو <code>/</code>) من أي شاشة للتركيز على ماسح الباركود في الشريط العلوي، أو استخدم شاشة <strong>الحضور والباركود</strong>.</li>
        <li>يتحقق النظام من صلاحية الاشتراك، التجميد، الرصيد المتبقي من الحصص، وساعات <strong>منع التكرار (Cooldown)</strong> (الافتراضي 24 ساعة، مع خيار التجاوز اليدوي عند الحاجة).</li>
        <li>عند النجاح، تظهر بطاقة الترحيب مع صورة العضو والأيام المتبقية ويُفعّل الترحيب الصوتي والأصوات الذكية.</li>
      </ul>

      <h3>5.2 حصة الزائر الواحد (Day Pass)</h3>
      <p>من زر <strong>دفع حصة واحدة وفتح البوابة</strong> في الشريط العلوي، يمكنك تسجيل دخول زائر غير مشترك بالسعر المحدد في الإعدادات (الافتراضي <code>200 DZD</code>) مع فتح البوابة تلقائياً واحتساب المبلغ في إيرادات اليوم.</p>

      <h3>5.3 مبرمج بطاقات NFC وبوابة Arduino / ESP32</h3>
      <div class="grid-2">
        <div class="mini-box">
          <strong>مبرمج بطاقات NFC (PC/SC)</strong>
          <p>يدعم قارئات USB مثل <code>ACR122U</code> لكتابة باركود العضو بصيغة <code>NDEF</code> أو ربط رقم البطاقة <code>UID</code> مباشرة مع خيار قفل البطاقة.</p>
        </div>
        <div class="mini-box">
          <strong>بوابة الدخول (USB Serial)</strong>
          <p>يتصل عبر منفذ COM بسرعة <code>9600 baud</code> ويرسل أمر الفتح للمدة المحددة بالثواني، ويعمل في <strong>وضع المحاكاة</strong> بأمان عند فصل الجهاز.</p>
        </div>
      </div>

      <h3>5.4 شاشة المتدرب (Second Screen / Kiosk)</h3>
      <p>بالضغط على أيقونة الشاشة في الشريط العلوي، تُفتح نافذة مستقلة مخصصة لشاشة العرض أمام الأعضاء تعرض الساعة الحية، شعار الصالة، قائمة الأكثر التزاماً، وبطاقة الترحيب الفورية عند مسح كل عضو لبطاقته.</p>
    </section>

    <section class="chapter chapter-break">
      <div class="chapter-header">
        <span class="chapter-badge">الفصل 06</span>
        <h2>نقطة البيع المصغرة (Mini POS)</h2>
      </div>
      <p>توفر نقطة البيع إدارة سريعة لبيع المنتجات داخل النادي عبر ثلاثة تصنيفات: <strong>المشروبات</strong>، <strong>المكملات الغذائية</strong>، و<strong>الإكسسوارات</strong>.</p>
      <ul>
        <li><strong>إدارة المنتجات (للمدير):</strong> إضافة منتجات جديدة وتحديد السعر والكمية المتوفرة في المخزون والتصنيف، أو تعديلها وحذفها.</li>
        <li><strong>إتمام البيع:</strong> أضف المنتجات إلى السلة واضبط الكميات ثم اضغط <strong>إتمام البيع</strong>؛ يخصم النظام الكمية من المخزون تلقائياً ويحدّث إجمالي مبيعات اليوم وسجل العمليات فوراً.</li>
      </ul>
    </section>

    <section class="chapter chapter-break">
      <div class="chapter-header">
        <span class="chapter-badge">الفصل 07</span>
        <h2>المدرب الذكي الهجين ورادار الانقطاع</h2>
      </div>

      <h3>7.1 البحث عن العضو وحساب الاحتياج</h3>
      <p>يحتوي قسم <strong>المدرب الذكي</strong> على مربع بحث فوري يبحث بالاسم أو الهاتف أو ID أو الباركود، ويملأ تلقائياً الوزن والطول والعمر والجنس والهدف التدريبي، مع إمكانية تحديد الإصابات (الركبة، أسفل الظهر، الكتف) ونوع التغذية (اقتصادي، متوازن، عالي البروتين).</p>

      <h3>7.2 وضعان للتشغيل: المحلي (Offline) ووضع API</h3>
      <ul>
        <li><strong>المحرك المحلي (100% Offline):</strong> يحسب السعرات باستخدام معادلة <code>Mifflin-St Jeor</code> والماكروز والماء، ويولّد برنامج تمارين متوافقاً مع الإصابات ووجبات محلية مناسبة فوراً دون إنترنت.</li>
        <li><strong>وضع API:</strong> عند إدخال مفتاح API في الإعدادات (Google Gemini أو OpenAI أو رابط مخصص متوافق مع OpenAI)، يتصل بالخادم مع مهلة 12 ثانية؛ وفي حال تعذر الاتصال يتحول تلقائياً للمحرك المحلي كبديل.</li>
      </ul>

      <h3>7.3 التصدير والواتساب ورادار الانقطاع</h3>
      <p>يمكن حفظ الخطة في سجل العضو، وتصديرها كملف <strong>PDF</strong> احترافي أو إرسالها عبر <strong>واتساب</strong>. كما يعرض <strong>رادار المتابعة والانقطاع</strong> الأعضاء الغائبين لأكثر من <strong>10 أيام</strong> لإرسال تذكير ودي بضغطة زر.</p>
    </section>

    <section class="chapter chapter-break">
      <div class="chapter-header">
        <span class="chapter-badge">الفصل 08</span>
        <h2>الإعدادات، سجل النشاطات، والنسخ الاحتياطي التلقائي</h2>
      </div>

      <h3>8.1 بطاقات الإعدادات</h3>
      <ul>
        <li><strong>المظهر واللغة:</strong> التبديل بين الداكن والفاتح، العربية والإنجليزية، واختيار <strong>اللون الرئيسي (Accent Color)</strong> المخصص.</li>
        <li><strong>هوية الصالة وقواعد الدخول:</strong> اسم الصالة، الهاتف، العنوان، الشعار، سعر حصة الزائر، ساعات منع التكرار، الترحيب الصوتي، الأصوات الذكية، ونظام الحصص.</li>
        <li><strong>الأمان وإدارة الجلسة:</strong> مدة الجلسة (بالدقائق)، القفل التلقائي عند الخمول، وسلوك إعادة الفتح.</li>
        <li><strong>المدرب الذكي (API) والربط التقني:</strong> ضبط المزود والمفتاح واختبار الاتصال، ومنفذ USB/COM ومدة فتح القفل.</li>
      </ul>

      <h3>8.2 النسخ الاحتياطي التلقائي المجدول والاستعادة</h3>
      <p>يضمن النظام أمان قاعدة البيانات عبر محرك <strong>Hot-Backup</strong> آمن (<code>db.backup()</code> / <code>wal_checkpoint</code>) يعمل في الخلفية دون إيقاف استقبال الأعضاء:</p>
      <ul>
        <li><strong>التكرار:</strong> كل 6 ساعات، كل 12 ساعة، يومياً (كل 24 ساعة)، أو أسبوعياً.</li>
        <li><strong>الاحتفاظ (Retention):</strong> الاحتفاظ بآخر <code>7</code> أو <code>15</code> أو <code>30</code> نسخة مع حذف الأقدم تلقائياً بصيغة <code>youcef-gym-backup-YYYY-MM-DD_HH-mm.sqlite</code>.</li>
        <li><strong>التحكم:</strong> اختيار مجلد حفظ مخصص (مثل قرص D أو USB)، فتح المجلد، أو أخذ نسخة فورية عبر <strong>نسخ احتياطي الآن</strong>، مع تسجيل العملية في <strong>سجل النشاطات (Audit Logs)</strong>.</li>
      </ul>
    </section>

    <section class="chapter chapter-break">
      <div class="chapter-header">
        <span class="chapter-badge">الفصل 09</span>
        <h2>اختصارات لوحة المفاتيح واستكشاف الأخطاء</h2>
      </div>

      <h3>9.1 مرجع الاختصارات السريعة</h3>
      <table>
        <thead>
          <tr><th>الاختصار</th><th>الوظيفة</th></tr>
        </thead>
        <tbody>
          <tr><td><code>F2</code> أو <code>/</code></td><td>التركيز الفوري على حقل مسح الباركود / NFC في الشريط العلوي</td></tr>
          <tr><td><code>Alt + 1</code></td><td>فتح نافذة إضافة عضو جديد</td></tr>
          <tr><td><code>Alt + 2</code></td><td>فتح نافذة إنشاء اشتراك جديد</td></tr>
          <tr><td><code>Alt + 3</code></td><td>الانتقال إلى شاشة الحضور والباركود</td></tr>
          <tr><td><code>Alt + 4</code></td><td>الانتقال إلى شاشة المدرب الذكي</td></tr>
          <tr><td><code>Ctrl + L</code></td><td>تفعيل قفل الاستقبال السريع (Privacy Lock)</td></tr>
          <tr><td><code>Escape</code></td><td>إغلاق النافذة المنبثقة المفتوحة</td></tr>
        </tbody>
      </table>

      <h3>9.2 حالات شائعة وحلولها</h3>
      <table>
        <thead>
          <tr><th>الحالة / الرسالة</th><th>السبب والحل العملي</th></tr>
        </thead>
        <tbody>
          <tr><td>تنبيه منع التكرار (Cooldown)</td><td>سجّل العضو دخولاً خلال المدة المحددة (24 ساعة افتراضياً). يمكن للموظف استخدام خيار التجاوز إذا لزم الأمر، أو تعديل المدة من الإعدادات.</td></tr>
          <tr><td>بوابة الدخول في وضع المحاكاة</td><td>لم يتم توصيل Arduino/ESP32 أو اختيار منفذ COM من الإعدادات. اختر المنفذ الصحيح واضغط <strong>اختبار فتح البوابة</strong>.</td></tr>
          <tr><td>تعذر الاتصال بالـ API في المدرب الذكي</td><td>تأكد من حفظ مفتاح API وصحة الاتصال بالإنترنت؛ سيتحول النظام تلقائياً للمحرك المحلي كبديل.</td></tr>
          <tr><td>بطاقة NFC لا تُقرأ عند البرمجة</td><td>تأكد من توصيل قارئ PC/SC (مثل ACR122U) وتثبيت تعريفه، أو استخدم الإدخال اليدوي للـ UID.</td></tr>
        </tbody>
      </table>
    </section>
  `,
};

async function generatePdf() {
  await app.whenReady();
  const outDir = path.join(__dirname, '..', 'docs');
  fs.mkdirSync(outDir, { recursive: true });
  const htmlPath = path.join(__dirname, '_tmp_manual.html');
  const pdfPath = path.join(outDir, 'User_Manual_AR.pdf');

  fs.writeFileSync(htmlPath, buildManualHtml(AR_CONFIG), 'utf8');

  const win = new BrowserWindow({
    show: false,
    width: 900,
    height: 1200,
    webPreferences: { offscreen: true },
  });

  await win.loadFile(htmlPath);
  const pdfBuf = await win.webContents.printToPDF({
    pageSize: 'A4',
    printBackground: true,
    preferCSSPageSize: true,
    displayHeaderFooter: true,
    headerTemplate: '<div style="font-size:8px;color:#94A3B8;width:100%;text-align:center;font-family:Segoe UI,Tahoma,sans-serif;">Smart Gym — دليل المستخدم الرسمي</div>',
    footerTemplate: '<div style="font-size:8px;color:#64748B;width:100%;padding:0 16mm;display:flex;justify-content:space-between;font-family:Segoe UI,Tahoma,sans-serif;"><span>Smart Gym Desktop</span><span>صفحة <span class="pageNumber"></span> من <span class="totalPages"></span></span></div>',
  });

  fs.writeFileSync(pdfPath, pdfBuf);
  try { fs.unlinkSync(htmlPath); } catch {}
  app.quit();
}

generatePdf().catch((err) => {
  console.error(err);
  process.exit(1);
});
