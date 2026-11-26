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

  const genderLabel = GENDER_AR[input.gender] || 'غير محدد';
  const goalLabel = GOAL_AR[input.goal] || input.goal || 'اللياقة العامة';
  const dietLabel = DIET_AR[input.diet_preference] || DIET_AR.standard;
  const days = Math.min(6, Math.max(3, Number(input.workout_days) || 4));
  const weight = input.weight_kg ? `${input.weight_kg} كغ` : 'غير محدد';
  const height = input.height_cm ? `${input.height_cm} سم` : 'غير محدد';
  const injuries = (input.injuries || '').trim() || 'لا توجد إصابات أو ملاحظات خاصة';

  const prompt = `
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
  const summary = `${goalLabel} · ${days} أيام · ${DIET_AR[input.diet_preference] ? input.diet_preference : 'standard'}`;

  return {
    plan: parsed,
    prompt_summary: summary,
  };
}

/**
 * Adjusts an existing workout & nutrition plan based on body progress logs.
 * @param {object} input
 */
async function adjustFitnessPlan({ member, progressLogs, previousPlan }) {
  const apiKey = getApiKey();
  if (!apiKey) {
    const err = new Error('GEMINI_API_KEY_MISSING');
    err.code = 'GEMINI_API_KEY_MISSING';
    throw err;
  }

  const ai = new GoogleGenAI({ apiKey });

  const goalLabel = GOAL_AR[member?.goal] || member?.goal || 'اللياقة العامة';
  const logsText = (progressLogs || [])
    .slice(0, 10)
    .map((l) => `- ${l.log_date}: الوزن ${l.weight_kg} كغ${l.body_fat_pct ? `، نسبة الدهون ${l.body_fat_pct}%` : ''}${l.notes ? ` (${l.notes})` : ''}`)
    .join('\n') || 'لا توجد قياسات سابقة';

  const prevCalories = previousPlan?.calories_target ? `${previousPlan.calories_target} سعرة` : 'غير متوفرة';

  const prompt = `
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
    prompt_summary: `تعديل ذكي للخطة · ${goalLabel}`,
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
async function generateBusinessInsights(stats) {
  const apiKey = getApiKey();
  if (!apiKey) {
    const err = new Error('GEMINI_API_KEY_MISSING');
    err.code = 'GEMINI_API_KEY_MISSING';
    throw err;
  }

  const ai = new GoogleGenAI({ apiKey });
  const topGoalLabel = GOAL_AR[stats.topGoal] || stats.topGoal || 'اللياقة العامة';
  const peakHoursText = (stats.busiestHours || []).length
    ? stats.busiestHours.map((h) => `${String(h.hour).padStart(2, '0')}:00 (${h.count} زيارة)`).join('، ')
    : 'لا توجد بيانات حضور كافية بعد';

  const prompt = `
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
