const fs = require('fs');
const path = require('path');
const { GoogleGenAI, Type } = require('@google/genai');

let settingsPath = path.join(__dirname, '..', 'settings.json');
const MODEL_NAME = 'gemini-2.5-flash';

function setSettingsDir(dirPath) {
  if (dirPath) {
    settingsPath = path.join(dirPath, 'settings.json');
  }
}

const GOAL_EN = {
  muscle_gain: 'Muscle Gain & Hypertrophy',
  weight_loss: 'Fat Loss & Weight Reduction',
  endurance: 'Endurance & Cardiovascular Fitness',
  general_fitness: 'General Fitness & Health',
};

const DIET_EN = {
  budget: 'Budget-friendly (accessible staples: eggs, oats, lentils, rice, chicken breast, tuna)',
  standard: 'Balanced & complete',
  high_protein: 'High-protein for muscle recovery & growth',
};

const GENDER_EN = {
  male: 'Male',
  female: 'Female',
};

const GOAL_AR = {
  muscle_gain: 'بناء العضلات وزيادة الكتلة العضلية',
  weight_loss: 'حرق الدهون وخسارة الوزن',
  endurance: 'تحسين التحمل واللياقة القلبية',
  general_fitness: 'اللياقة البدنية العامة والصحة',
};

const DIET_AR = {
  budget: 'اقتصادي (أطعمة متوفرة وغير مكلفة مثل البيض، الشوفان، العدس، الأرز، صدور الدجاج، التونة)',
  standard: 'متوازن وشامل',
  high_protein: 'عالي البروتين لدعم الاستشفاء وبناء العضلات',
};

const GENDER_AR = {
  male: 'ذكر',
  female: 'أنثى',
};

function readSettingsFile() {
  try {
    if (!fs.existsSync(settingsPath)) return {};
    return JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
  } catch {
    return {};
  }
}

/**
 * Returns the active Gemini API key from local settings or environment.
 * @returns {string}
 */
function getApiKey() {
  const settings = readSettingsFile();
  return (settings.GEMINI_API_KEY || process.env.GEMINI_API_KEY || '').trim();
}

/**
 * Saves the Gemini API key locally and updates process.env for immediate use.
 * @param {string} apiKey
 */
function setApiKey(apiKey) {
  const cleaned = String(apiKey || '').trim();
  const settings = readSettingsFile();
  settings.GEMINI_API_KEY = cleaned;
  fs.mkdirSync(path.dirname(settingsPath), { recursive: true });
  fs.writeFileSync(settingsPath, JSON.stringify(settings, null, 2), 'utf8');
  process.env.GEMINI_API_KEY = cleaned;
  return { configured: Boolean(cleaned), masked: maskKey(cleaned) };
}

function maskKey(key) {
  if (!key) return '';
  if (key.length <= 8) return '••••••••';
  return `${key.slice(0, 4)}••••••••${key.slice(-4)}`;
}

function getApiKeyStatus() {
  const key = getApiKey();
  return {
    configured: Boolean(key),
    masked: maskKey(key),
  };
}

const PLAN_RESPONSE_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    calories_target: { type: Type.INTEGER },
    macros: {
      type: Type.OBJECT,
      properties: {
        protein_g: { type: Type.INTEGER },
        carbs_g: { type: Type.INTEGER },
        fats_g: { type: Type.INTEGER },
      },
      required: ['protein_g', 'carbs_g', 'fats_g'],
    },
    workout_plan: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          day_name: { type: Type.STRING },
          focus: { type: Type.STRING },
          exercises: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                name: { type: Type.STRING },
                sets: { type: Type.INTEGER },
                reps: { type: Type.STRING },
                rest_seconds: { type: Type.INTEGER },
              },
              required: ['name', 'sets', 'reps', 'rest_seconds'],
            },
          },
        },
        required: ['day_name', 'focus', 'exercises'],
      },
    },
    diet_plan: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          meal_name: { type: Type.STRING },
          foods: {
            type: Type.ARRAY,
            items: { type: Type.STRING },
          },
          calories: { type: Type.INTEGER },
        },
        required: ['meal_name', 'foods', 'calories'],
      },
    },
    coach_notes: {
      type: Type.ARRAY,
      items: { type: Type.STRING },
    },
  },
  required: ['calories_target', 'macros', 'workout_plan', 'diet_plan', 'coach_notes'],
};

function parseAiJson(text) {
  const cleaned = String(text || '')
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
  try {
    return JSON.parse(cleaned);
  } catch {
    const err = new Error('INVALID_AI_JSON_RESPONSE');
    err.code = 'INVALID_AI_JSON_RESPONSE';
    throw err;
  }
}

/**
 * Generates a structured workout and nutrition plan using Gemini 2.5 Flash.
 * @param {object} input
 */
async function generateFitnessPlan(input) {
  const apiKey = getApiKey();
  if (!apiKey) {
    const err = new Error('GEMINI_API_KEY_MISSING');
    err.code = 'GEMINI_API_KEY_MISSING';
    throw err;
  }

  const ai = new GoogleGenAI({ apiKey });
  const isEn = input.lang === 'en';

  const genderLabel = isEn
    ? (GENDER_EN[input.gender] || 'Unspecified')
    : (GENDER_AR[input.gender] || 'غير محدد');
  const goalLabel = isEn
    ? (GOAL_EN[input.goal] || input.goal || 'General Fitness')
    : (GOAL_AR[input.goal] || input.goal || 'اللياقة العامة');
  const dietLabel = isEn
    ? (DIET_EN[input.diet_preference] || DIET_EN.standard)
    : (DIET_AR[input.diet_preference] || DIET_AR.standard);
  const days = Math.min(6, Math.max(3, Number(input.workout_days) || 4));
  const weight = input.weight_kg ? `${input.weight_kg} ${isEn ? 'kg' : 'كغ'}` : (isEn ? 'Unspecified' : 'غير محدد');
  const height = input.height_cm ? `${input.height_cm} ${isEn ? 'cm' : 'سم'}` : (isEn ? 'Unspecified' : 'غير محدد');
  const injuries = (input.injuries || '').trim() || (isEn ? 'No injuries or special notes' : 'لا توجد إصابات أو ملاحظات خاصة');

  const prompt = isEn ? `
You are a certified personal trainer and sports nutritionist. Design a complete, personalized workout and nutrition plan entirely in English for the following member:
- Name: ${input.member_name || 'Member'}
- Gender: ${genderLabel}
- Weight: ${weight}
- Height: ${height}
- Primary Goal: ${goalLabel}
- Weekly Workout Days: ${days} days exactly
- Diet Preference: ${dietLabel}
- Injuries & Health Notes: ${injuries}

Strict requirements:
1. workout_plan MUST contain exactly ${days} training days with safe exercises respecting any injuries.
2. diet_plan MUST contain 4 clear meals (Breakfast, Lunch, Dinner, Snack) totaling close to calories_target.
3. Write all day names, exercise names, meals, and coach_notes in clear, practical English.
4. Provide motivational and practical safety tips in coach_notes in English.
  `.trim() : `
أنت مدرب شخصي معتمد وخبير تغذية رياضية. قم بتصميم خطة تدريب وتغذية متكاملة ومخصصة باللغة العربية بالكامل للعضو التالي:
- الاسم: ${input.member_name || 'العضو'}
- الجنس: ${genderLabel}
- الوزن: ${weight}
- الطول: ${height}
- الهدف الرئيسي: ${goalLabel}
- عدد أيام التمرين الأسبوعية: ${days} أيام بالضبط
- نظام التغذية المفضل: ${dietLabel}
- الإصابات والملاحظات الصحية: ${injuries}

المتطلبات الصارمة:
1. يجب أن يحتوي workout_plan على ${days} أيام تدريبية بالضبط، مع تمارين آمنة ومناسبة للإصابات المذكورة (تجنب أي تمرين يضغط على موضع الإصابة).
2. يجب أن يحتوي diet_plan على 4 وجبات واضحة: الفطور، الغداء، العشاء، وجبة خفيفة (سناك)، بمجموع سعرات قريب من calories_target.
3. اكتب جميع أسماء الأيام والتمارين والوجبات والملاحظات باللغة العربية الواضحة والعملية.
4. قدم في coach_notes نصائح تحفيزية وإرشادات سلامة عملية بالعربية.
  `.trim();

  const response = await ai.models.generateContent({
    model: MODEL_NAME,
    contents: prompt,
    config: {
      responseMimeType: 'application/json',
      responseSchema: PLAN_RESPONSE_SCHEMA,
      temperature: 0.4,
    },
  });

  const text = response.text;
  if (!text) {
    throw new Error('EMPTY_AI_RESPONSE');
  }

  const parsed = parseAiJson(text);
  const summary = isEn
    ? `${goalLabel} · ${days} days · ${DIET_EN[input.diet_preference] ? input.diet_preference : 'standard'}`
    : `${goalLabel} · ${days} أيام · ${DIET_AR[input.diet_preference] ? input.diet_preference : 'standard'}`;

  return {
    plan: parsed,
    prompt_summary: summary,
  };
}

/**
 * Adjusts an existing workout & nutrition plan based on body progress logs.
 * @param {object} input
 */
async function adjustFitnessPlan({ member, progressLogs, previousPlan, lang = 'ar' }) {
  const apiKey = getApiKey();
  if (!apiKey) {
    const err = new Error('GEMINI_API_KEY_MISSING');
    err.code = 'GEMINI_API_KEY_MISSING';
    throw err;
  }

  const ai = new GoogleGenAI({ apiKey });
  const isEn = lang === 'en';

  const goalLabel = isEn
    ? (GOAL_EN[member?.goal] || member?.goal || 'General Fitness')
    : (GOAL_AR[member?.goal] || member?.goal || 'اللياقة العامة');
  const logsText = (progressLogs || [])
    .slice(0, 10)
    .map((l) => isEn
      ? `- ${l.log_date}: Weight ${l.weight_kg} kg${l.body_fat_pct ? `, Body Fat ${l.body_fat_pct}%` : ''}${l.notes ? ` (${l.notes})` : ''}`
      : `- ${l.log_date}: الوزن ${l.weight_kg} كغ${l.body_fat_pct ? `، نسبة الدهون ${l.body_fat_pct}%` : ''}${l.notes ? ` (${l.notes})` : ''}`)
    .join('\n') || (isEn ? 'No previous logs' : 'لا توجد قياسات سابقة');

  const prevCalories = previousPlan?.calories_target
    ? `${previousPlan.calories_target} ${isEn ? 'kcal' : 'سعرة'}`
    : (isEn ? 'N/A' : 'غير متوفرة');

  const prompt = isEn ? `
You are a certified personal trainer and sports nutritionist. Adjust and update the member's workout and diet plan based on their weight & body progress logs:
- Name: ${member?.full_name || 'Member'}
- Gender: ${GENDER_EN[member?.gender] || 'Unspecified'}
- Height: ${member?.height_cm ? `${member.height_cm} cm` : 'Unspecified'}
- Goal: ${goalLabel}
- Previous Plan Calories: ${prevCalories}

Progress logs (newest first):
${logsText}

Requirements:
1. Analyze weight and body fat changes vs. goal, and smartly adjust calories_target and macros.
2. Adjust workout intensity, sets, and reps in workout_plan (4 balanced training days) to break plateaus or support progress.
3. Provide 4 clear meals in diet_plan, and specific coach_notes explaining the adjustment in English.
  `.trim() : `
أنت مدرب شخصي معتمد وخبير تغذية رياضية. قم بتعديل وتحديث خطة التدريب والتغذية للعضو بناءً على تطور وزنه وقياسات جسمه:
- الاسم: ${member?.full_name || 'العضو'}
- الجنس: ${GENDER_AR[member?.gender] || 'غير محدد'}
- الطول: ${member?.height_cm ? `${member.height_cm} سم` : 'غير محدد'}
- الهدف: ${goalLabel}
- السعرات في الخطة السابقة: ${prevCalories}

سجل القياسات وتطور الوزن (من الأحدث للأقدم):
${logsText}

المطلوب:
1. حلّل تغير الوزن ونسبة الدهون مقارنة بالهدف، وعدّل السعرات الحرارية والماكروز (بروتين، كارب، دهون) بذكاء.
2. عدّل شدة التمارين أو عدد المجموعات/التكرارات في workout_plan (4 أيام تدريبية متوازنة) لتجاوز ثبات الوزن أو دعم التطور.
3. قدّم 4 وجبات واضحة في diet_plan، ونصائح محددة في coach_notes تشرح سبب التعديل باللغة العربية.
  `.trim();

  const response = await ai.models.generateContent({
    model: MODEL_NAME,
    contents: prompt,
    config: {
      responseMimeType: 'application/json',
      responseSchema: PLAN_RESPONSE_SCHEMA,
      temperature: 0.4,
    },
  });

  const text = response.text;
  if (!text) {
    throw new Error('EMPTY_AI_RESPONSE');
  }

  return {
    plan: parseAiJson(text),
    prompt_summary: isEn ? `AI Adjusted Plan · ${goalLabel}` : `تعديل ذكي للخطة · ${goalLabel}`,
  };
}

const BUSINESS_INSIGHTS_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    summary: { type: Type.STRING },
    recommendations: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          title:  { type: Type.STRING },
          action: { type: Type.STRING },
          impact: { type: Type.STRING },
        },
        required: ['title', 'action', 'impact'],
      },
    },
  },
  required: ['summary', 'recommendations'],
};

/**
 * Generates 3 actionable management & marketing recommendations from anonymized gym KPIs.
 * @param {object} stats
 */
async function generateBusinessInsights(stats, lang = 'ar') {
  const apiKey = getApiKey();
  if (!apiKey) {
    const err = new Error('GEMINI_API_KEY_MISSING');
    err.code = 'GEMINI_API_KEY_MISSING';
    throw err;
  }

  const ai = new GoogleGenAI({ apiKey });
  const isEn = lang === 'en';
  const topGoalLabel = isEn
    ? (GOAL_EN[stats.topGoal] || stats.topGoal || 'General Fitness')
    : (GOAL_AR[stats.topGoal] || stats.topGoal || 'اللياقة العامة');
  const peakHoursText = (stats.busiestHours || []).length
    ? stats.busiestHours.map((h) => `${String(h.hour).padStart(2, '0')}:00 (${h.count} ${isEn ? 'visits' : 'زيارة'})`).join(isEn ? ', ' : '، ')
    : (isEn ? 'Not enough attendance data yet' : 'لا توجد بيانات حضور كافية بعد');

  const prompt = isEn ? `
You are a professional gym business & operations consultant. Analyze these anonymized aggregated KPIs for a gym (currency: DZD):
- Currently Active Members: ${stats.activeMembers ?? 0}
- Members with Expired Subscriptions: ${stats.expiredMembers ?? 0}
- Subscription & Day-Pass Revenue This Month: ${stats.monthlySubRevenue ?? 0} DZD
- POS Sales Revenue This Month: ${stats.monthlyPosRevenue ?? 0} DZD
- Last Month Total Revenue: ${stats.lastMonthRevenue ?? 0} DZD
- Most Popular Member Goal: ${topGoalLabel}
- Busiest Peak Hours: ${peakHoursText}

Requirements:
1. Write a concise 1-sentence summary of the gym's current status in English.
2. Provide 3 specific, actionable management & marketing recommendations in English (operations, retention/marketing, revenue/off-peak optimization).
  `.trim() : `
أنت مستشار أعمال وإدارة أندية رياضية محترف. حلّل المؤشرات المجمّعة والمجهولة الهوية التالية لنادي رياضي في الجزائر (العملة DZD):
- الأعضاء النشطون حالياً: ${stats.activeMembers ?? 0}
- الأعضاء ذوو الاشتراكات المنتهية: ${stats.expiredMembers ?? 0}
- إيرادات الاشتراكات والحصص هذا الشهر: ${stats.monthlySubRevenue ?? 0} DZD
- إيرادات نقطة البيع (POS) هذا الشهر: ${stats.monthlyPosRevenue ?? 0} DZD
- إيرادات الشهر الماضي (إجمالي): ${stats.lastMonthRevenue ?? 0} DZD
- أكثر هدف تدريبي شائع: ${topGoalLabel}
- أكثر ساعات الذروة ازدحاماً: ${peakHoursText}

المطلوب:
1. اكتب summary قصيراً من جملة واحدة يلخص وضع النادي الحالي.
2. قدّم 3 توصيات عملية ومحددة باللغة العربية في recommendations (إدارة، تسويق، وزيادة الإيرادات أو استغلال أوقات الفراغ/الذروة).
  `.trim();

  const response = await ai.models.generateContent({
    model: MODEL_NAME,
    contents: prompt,
    config: {
      responseMimeType: 'application/json',
      responseSchema: BUSINESS_INSIGHTS_SCHEMA,
      temperature: 0.4,
    },
  });

  const text = response.text;
  if (!text) {
    throw new Error('EMPTY_AI_RESPONSE');
  }
  return parseAiJson(text);
}

module.exports = {
  setSettingsDir,
  getApiKeyStatus,
  setApiKey,
  generateFitnessPlan,
  adjustFitnessPlan,
  generateBusinessInsights,
};
