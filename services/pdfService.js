const fs = require('fs');
const { BrowserWindow, dialog, shell } = require('electron');

const GOAL_EN = {
  muscle_gain:     'Muscle Gain',
  weight_loss:     'Weight Loss',
  endurance:       'Endurance',
  general_fitness: 'General Fitness',
};

const GOAL_AR = {
  muscle_gain:     'بناء العضلات',
  weight_loss:     'خسارة الوزن',
  endurance:       'تحمّل ولياقة',
  general_fitness: 'لياقة عامة',
};

function esc(v) {
  return String(v ?? '').replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c]));
}

/**
 * Builds a clean, printable A4 light-mode Arabic RTL HTML document for the AI plan.
 */
function buildPlanHtml({ member, plan, summary, lang = 'ar', gymBrand = {} }) {
  const isEn = lang === 'en';
  const gymName = gymBrand?.gym_name || 'Smart Gym';
  const gymLogo = gymBrand?.gym_logo || '';
  const gymMeta = [gymBrand?.gym_phone, gymBrand?.gym_address].filter(Boolean).join(' • ');
  const macros = plan.macros || { protein_g: 0, carbs_g: 0, fats_g: 0 };
  const workoutDays = Array.isArray(plan.workout_plan) ? plan.workout_plan : [];
  const dietMeals   = Array.isArray(plan.diet_plan) ? plan.diet_plan : [];
  const notes       = Array.isArray(plan.coach_notes) ? plan.coach_notes : [];
  const dateStr     = new Date().toLocaleDateString(isEn ? 'en-US' : 'ar-DZ-u-nu-latn', {
    year: 'numeric', month: 'long', day: 'numeric',
  });

  const goalLabel = isEn
    ? (GOAL_EN[member?.goal] || member?.goal || 'General Fitness')
    : (GOAL_AR[member?.goal] || member?.goal || 'لياقة عامة');

  return `<!DOCTYPE html>
<html lang="${isEn ? 'en' : 'ar'}" dir="${isEn ? 'ltr' : 'rtl'}">
<head>
  <meta charset="UTF-8" />
  <style>
    @page {
      size: A4;
      margin: 14mm 12mm;
    }
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body {
      font-family: 'Segoe UI', Tahoma, Arial, sans-serif;
      color: #0f172a;
      background: #ffffff;
      line-height: 1.55;
      font-size: 12px;
    }

    /* Header */
    .header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      border-bottom: 2px solid #0284c7;
      padding-bottom: 12px;
      margin-bottom: 16px;
    }
    .brand {
      display: flex;
      align-items: center;
      gap: 12px;
    }
    .logo-box {
      width: 44px;
      height: 44px;
      border-radius: 10px;
      background: linear-gradient(135deg, #0284c7, #2563eb);
      color: #ffffff;
      font-weight: 800;
      font-size: 16px;
      display: flex;
      align-items: center;
      justify-content: center;
    }
    .brand h1 { font-size: 18px; color: #0f172a; }
    .brand p  { font-size: 11px; color: #475569; }
    .meta-date { text-align: ${isEn ? 'right' : 'left'}; font-size: 11px; color: #475569; }

    /* Trainee & Macros Card */
    .info-grid {
      display: grid;
      grid-template-columns: 1fr 1fr;
      gap: 12px;
      margin-bottom: 16px;
      break-inside: avoid;
      page-break-inside: avoid;
    }
    .box {
      border: 1px solid #cbd5e1;
      border-radius: 10px;
      padding: 10px 14px;
      background: #f8fafc;
    }
    .box-title {
      font-size: 12px;
      font-weight: 700;
      color: #0369a1;
      margin-bottom: 6px;
      border-bottom: 1px solid #e2e8f0;
      padding-bottom: 4px;
    }
    .kv-list {
      display: grid;
      grid-template-columns: 1fr 1fr;
      gap: 4px 10px;
      font-size: 11.5px;
    }
    .kv-list span { color: #64748b; }
    .kv-list strong { color: #0f172a; }

    .macros-row {
      display: grid;
      grid-template-columns: repeat(4, 1fr);
      gap: 6px;
      margin-top: 4px;
    }
    .macro-item {
      background: #ffffff;
      border: 1px solid #e2e8f0;
      border-radius: 8px;
      padding: 6px;
      text-align: center;
    }
    .macro-item span { display: block; font-size: 10px; color: #64748b; }
    .macro-item strong { font-size: 13px; color: #0284c7; }

    /* Section Headings */
    .section-title {
      font-size: 14px;
      font-weight: 700;
      color: #0f172a;
      margin: 14px 0 8px;
      padding-${isEn ? 'left' : 'right'}: 8px;
      border-${isEn ? 'left' : 'right'}: 4px solid #0284c7;
      break-after: avoid;
      page-break-after: avoid;
    }

    /* Day / Table Cards */
    .day-card {
      border: 1px solid #cbd5e1;
      border-radius: 10px;
      margin-bottom: 10px;
      overflow: hidden;
      break-inside: avoid;
      page-break-inside: avoid;
    }
    .day-head {
      background: #f1f5f9;
      padding: 7px 12px;
      display: flex;
      justify-content: space-between;
      align-items: center;
      font-weight: 700;
      font-size: 12px;
      border-bottom: 1px solid #cbd5e1;
    }
    .day-focus {
      font-size: 11px;
      color: #0369a1;
      background: #e0f2fe;
      padding: 2px 8px;
      border-radius: 999px;
    }

    table {
      width: 100%;
      border-collapse: collapse;
      font-size: 11px;
    }
    thead { display: table-header-group; }
    tr {
      break-inside: avoid;
      page-break-inside: avoid;
    }
    th, td {
      padding: 6px 10px;
      text-align: ${isEn ? 'left' : 'right'};
      border-bottom: 1px solid #e2e8f0;
    }
    th {
      background: #f8fafc;
      color: #475569;
      font-weight: 700;
    }
    tbody tr:last-child td { border-bottom: none; }

    /* Diet Table */
    .diet-card {
      border: 1px solid #cbd5e1;
      border-radius: 10px;
      overflow: hidden;
      margin-bottom: 12px;
      break-inside: avoid;
      page-break-inside: avoid;
    }

    /* Notes */
    .notes-box {
      border: 1px solid #cbd5e1;
      border-radius: 10px;
      padding: 10px 14px;
      background: #f8fafc;
      break-inside: avoid;
      page-break-inside: avoid;
    }
    .notes-box ul {
      padding-${isEn ? 'left' : 'right'}: 18px;
      font-size: 11.5px;
      color: #334155;
    }
    .notes-box li { margin-bottom: 4px; }

    .footer {
      margin-top: 16px;
      padding-top: 8px;
      border-top: 1px solid #e2e8f0;
      text-align: center;
      font-size: 10px;
      color: #64748b;
    }
  </style>
</head>
<body>
  <header class="header">
    <div class="brand">
      ${gymLogo ? `<img src="${esc(gymLogo)}" alt="${esc(gymName)}" style="width:44px;height:44px;border-radius:10px;object-fit:cover;" />` : `<div class="logo-box">SG</div>`}
      <div>
        <h1>${esc(gymName)} — ${isEn ? 'Training & Nutrition Plan' : 'برنامج التدريب والتغذية'}</h1>
        <p>${esc(summary || (isEn ? 'AI Personalized Plan' : 'خطة مخصصة بالذكاء الاصطناعي'))}${gymMeta ? ` • ${esc(gymMeta)}` : ''}</p>
      </div>
    </div>
    <div class="meta-date">
      <div>${isEn ? 'Issue Date' : 'تاريخ الإصدار'}</div>
      <strong>${esc(dateStr)}</strong>
    </div>
  </header>

  <section class="info-grid">
    <div class="box">
      <div class="box-title">${isEn ? 'Member Profile' : 'بيانات المتدرب'}</div>
      <div class="kv-list">
        <div><span>${isEn ? 'Name:' : 'الاسم:'}</span> <strong>${esc(member?.full_name || (isEn ? 'Member' : 'متدرب'))}</strong></div>
        <div><span>${isEn ? 'Goal:' : 'الهدف:'}</span> <strong>${esc(goalLabel)}</strong></div>
        <div><span>${isEn ? 'Weight:' : 'الوزن:'}</span> <strong>${member?.weight_kg ? `${esc(member.weight_kg)} ${isEn ? 'kg' : 'كغ'}` : '—'}</strong></div>
        <div><span>${isEn ? 'Height:' : 'الطول:'}</span> <strong>${member?.height_cm ? `${esc(member.height_cm)} ${isEn ? 'cm' : 'سم'}` : '—'}</strong></div>
      </div>
    </div>
    <div class="box">
      <div class="box-title">${isEn ? 'Daily Nutrition Targets' : 'الأهداف الغذائية اليومية'}</div>
      <div class="macros-row">
        <div class="macro-item"><span>${isEn ? 'Calories' : 'السعرات'}</span><strong>${Number(plan.calories_target || 0).toLocaleString('en-US')}</strong></div>
        <div class="macro-item"><span>${isEn ? 'Protein' : 'بروتين'}</span><strong>${esc(macros.protein_g)}g</strong></div>
        <div class="macro-item"><span>${isEn ? 'Carbs' : 'كارب'}</span><strong>${esc(macros.carbs_g)}g</strong></div>
        <div class="macro-item"><span>${isEn ? 'Fats' : 'دهون'}</span><strong>${esc(macros.fats_g)}g</strong></div>
      </div>
    </div>
  </section>

  <h2 class="section-title">${isEn ? 'Weekly Workout Program' : 'برنامج التمرين الأسبوعي'}</h2>
  ${workoutDays.map((day) => `
    <div class="day-card">
      <div class="day-head">
        <span>${esc(day.day_name)}</span>
        <span class="day-focus">${esc(day.focus)}</span>
      </div>
      <table>
        <thead>
          <tr>
            <th>${isEn ? 'Exercise' : 'التمرين'}</th>
            <th style="width:80px">${isEn ? 'Sets' : 'المجموعات'}</th>
            <th style="width:90px">${isEn ? 'Reps' : 'التكرارات'}</th>
            <th style="width:80px">${isEn ? 'Rest' : 'الراحة'}</th>
          </tr>
        </thead>
        <tbody>
          ${(day.exercises || []).map((ex) => `
            <tr>
              <td><strong>${esc(ex.name)}</strong></td>
              <td>${esc(ex.sets)}</td>
              <td>${esc(ex.reps)}</td>
              <td>${esc(ex.rest_seconds)} ${isEn ? 'sec' : 'ثانية'}</td>
            </tr>
          `).join('')}
        </tbody>
      </table>
    </div>
  `).join('')}

  <h2 class="section-title">${isEn ? 'Daily Meal Plan' : 'النظام الغذائي اليومي'}</h2>
  <div class="diet-card">
    <table>
      <thead>
        <tr>
          <th style="width:130px">${isEn ? 'Meal' : 'الوجبة'}</th>
          <th>${isEn ? 'Suggested Foods' : 'الأطعمة المقترحة'}</th>
          <th style="width:95px">${isEn ? 'Calories' : 'السعرات'}</th>
        </tr>
      </thead>
      <tbody>
        ${dietMeals.map((meal) => `
          <tr>
            <td><strong>${esc(meal.meal_name)}</strong></td>
            <td>${(meal.foods || []).map((f) => esc(f)).join(' • ')}</td>
            <td><strong>${esc(meal.calories)} kcal</strong></td>
          </tr>
        `).join('')}
      </tbody>
    </table>
  </div>

  ${notes.length ? `
    <h2 class="section-title">${isEn ? 'Coach Notes & Guidelines' : 'نصائح وإرشادات المدرب'}</h2>
    <div class="notes-box">
      <ul>
        ${notes.map((n) => `<li>${esc(n)}</li>`).join('')}
      </ul>
    </div>
  ` : ''}

  <footer class="footer">
    ${isEn ? 'Smart Gym Management System • Generated by Smart AI Coach' : 'Smart Gym Management System • تم التوليد بواسطة نظام الإدارة الذكي'}
  </footer>
</body>
</html>`;
}

/**
 * Prompts the user for a destination path, renders the HTML in a hidden BrowserWindow,
 * exports an A4 PDF via printToPDF(), saves it, and opens it automatically.
 */
async function exportPlanToPdf(parentWindow, payload) {
  const safeName = String(payload?.member?.full_name || 'plan')
    .replace(/[\\/:*?"<>|]/g, '_')
    .trim();

  const saveRes = await dialog.showSaveDialog(parentWindow, {
    title: 'تصدير خطة التدريب والتغذية (PDF)',
    defaultPath: `SmartGym-${safeName}-${new Date().toLocaleDateString('en-CA')}.pdf`,
    filters: [{ name: 'PDF Document', extensions: ['pdf'] }],
  });

  if (saveRes.canceled || !saveRes.filePath) {
    return { canceled: true };
  }

  let pdfWin = null;
  try {
    pdfWin = new BrowserWindow({
      show: false,
      width: 900,
      height: 1200,
      webPreferences: {
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
      },
    });

    const html = buildPlanHtml(payload);
    await pdfWin.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);

    const pdfBuffer = await pdfWin.webContents.printToPDF({
      printBackground: true,
      pageSize: 'A4',
      margins: { top: 0.4, bottom: 0.4, left: 0.4, right: 0.4 },
    });

    fs.writeFileSync(saveRes.filePath, pdfBuffer);
    await shell.openPath(saveRes.filePath);

    return { success: true, filePath: saveRes.filePath };
  } finally {
    if (pdfWin && !pdfWin.isDestroyed()) {
      pdfWin.close();
    }
  }
}

module.exports = { exportPlanToPdf };
