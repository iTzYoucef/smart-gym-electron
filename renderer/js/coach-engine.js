// renderer/js/coach-engine.js
// 100% Offline Scientific Metabolism, Injury-Aware Workout & Algerian Meal Plan Engine

const ACTIVITY_MULTIPLIERS = {
  sedentary: 1.2,
  light:     1.375,
  moderate:  1.55,
  active:    1.725,
  athlete:   1.9,
};

const EXERCISE_DB = {
  chest: [
    { ar: 'ضغط صدر بالبار (مستوي)', en: 'Barbell Bench Press', sets: 4, reps: '8-10', rest: 90, tags: ['shoulder_stress'] },
    { ar: 'ضغط صدر بالدمبل (مائل)', en: 'Incline Dumbbell Press', sets: 3, reps: '10-12', rest: 75, tags: [] },
    { ar: 'تفتيح بالكابل للصدر', en: 'Cable Chest Fly', sets: 3, reps: '12-15', rest: 60, tags: [] },
    { ar: 'ضغط صدر جهاز (مقبض محايد)', en: 'Machine Chest Press (Neutral Grip)', sets: 4, reps: '10-12', rest: 75, tags: ['shoulder_safe'] },
  ],
  back: [
    { ar: 'سحب أرضي بالبار (Deadlift)', en: 'Barbell Deadlift', sets: 3, reps: '6-8', rest: 120, tags: ['back_stress', 'knee_stress'] },
    { ar: 'سحب أمامي واسع (Lat Pulldown)', en: 'Lat Pulldown', sets: 4, reps: '10-12', rest: 75, tags: ['back_safe'] },
    { ar: 'تجديف مدعوم للصدر (جهاز)', en: 'Chest-Supported Machine Row', sets: 4, reps: '10-12', rest: 75, tags: ['back_safe'] },
    { ar: 'تجديف بالبار منحني', en: 'Bent-Over Barbell Row', sets: 4, reps: '8-10', rest: 90, tags: ['back_stress'] },
    { ar: 'سحب كابل جالس', en: 'Seated Cable Row', sets: 3, reps: '12', rest: 60, tags: [] },
  ],
  shoulders: [
    { ar: 'ضغط أكتاف بالبار واقف', en: 'Barbell Overhead Press', sets: 4, reps: '8-10', rest: 90, tags: ['shoulder_stress', 'back_stress'] },
    { ar: 'ضغط لاندماين مائل (آمن للكتف)', en: 'Landmine Shoulder Press', sets: 3, reps: '10-12', rest: 75, tags: ['shoulder_safe'] },
    { ar: 'رفرفة جانبية بالكابل', en: 'Cable Lateral Raise', sets: 4, reps: '12-15', rest: 60, tags: ['shoulder_safe'] },
    { ar: 'سحب للوجه بالحبل (Face Pull)', en: 'Rope Face Pull', sets: 3, reps: '15', rest: 60, tags: ['shoulder_safe'] },
  ],
  legs: [
    { ar: 'سكوات خلفي بالبار', en: 'Barbell Back Squat', sets: 4, reps: '8-10', rest: 120, tags: ['knee_stress', 'back_stress'] },
    { ar: 'دفع أرجل بالجهاز (Leg Press)', en: 'Leg Press (Controlled ROM)', sets: 4, reps: '10-12', rest: 90, tags: ['knee_safe', 'back_safe'] },
    { ar: 'طعن أمامي بالدمبل (Lunges)', en: 'Dumbbell Walking Lunges', sets: 3, reps: '12', rest: 75, tags: ['knee_stress'] },
    { ar: 'جسر الحوض بالبار (Glute Bridge)', en: 'Barbell Glute Bridge', sets: 3, reps: '12', rest: 75, tags: ['knee_safe'] },
    { ar: 'ثني أرجل خلفي جالس (Leg Curl)', en: 'Seated Leg Curl', sets: 3, reps: '12-15', rest: 60, tags: ['knee_safe', 'back_safe'] },
    { ar: 'رفع سمانة واقف', en: 'Standing Calf Raise', sets: 4, reps: '15-20', rest: 45, tags: [] },
  ],
  arms: [
    { ar: 'تبادل بايسبس بالدمبل', en: 'Dumbbell Bicep Curl', sets: 3, reps: '10-12', rest: 60, tags: [] },
    { ar: 'بايسبس بالكابل (حبل/مسطرة)', en: 'Cable Bicep Curl', sets: 3, reps: '12', rest: 60, tags: [] },
    { ar: 'تمديد ترايسبس بالحبل', en: 'Rope Tricep Pushdown', sets: 3, reps: '12-15', rest: 60, tags: [] },
    { ar: 'غطس متوازي (Dips)', en: 'Parallel Bar Dips', sets: 3, reps: '8-12', rest: 75, tags: ['shoulder_stress'] },
    { ar: 'تمديد ترايسبس فوق الرأس بالكابل', en: 'Overhead Cable Tricep Extension', sets: 3, reps: '12', rest: 60, tags: ['shoulder_safe'] },
  ],
  core: [
    { ar: 'بلانك أمامي ثابت', en: 'Forearm Plank', sets: 3, reps: '45s', rest: 45, tags: ['back_safe'] },
    { ar: 'طحن بطن بالكابل (Cable Crunch)', en: 'Cable Crunch', sets: 3, reps: '15', rest: 45, tags: [] },
    { ar: 'رفع أرجل معلّق / مستلقٍ', en: 'Supine Leg Raise', sets: 3, reps: '12-15', rest: 45, tags: [] },
  ],
  cardio: [
    { ar: 'مشي سريع مائل على السير', en: 'Incline Treadmill Walk', sets: 1, reps: '20 min', rest: 0, tags: ['knee_safe'] },
    { ar: 'دراجة ثابتة (مقاومة متوسطة)', en: 'Stationary Bike (Moderate)', sets: 1, reps: '20 min', rest: 0, tags: ['knee_safe', 'back_safe'] },
  ],
};

function detectInjuries(injuriesText = '', flags = {}) {
  const txt = String(injuriesText || '').toLowerCase();
  return {
    knee: Boolean(flags.knee) || /ركبة|ركب|knee|meniscus|acl/.test(txt),
    back: Boolean(flags.back) || /ظهر|فقر|عمود|back|lumbar|spine|disc/.test(txt),
    shoulder: Boolean(flags.shoulder) || /كتف|أكتاف|shoulder|rotator/.test(txt),
  };
}

function pickExercise(group, preferIndex, injuries) {
  const list = EXERCISE_DB[group] || [];
  let ex = list[preferIndex % list.length];
  if (!ex) return null;

  const isUnsafe =
    (injuries.knee && ex.tags.includes('knee_stress')) ||
    (injuries.back && ex.tags.includes('back_stress')) ||
    (injuries.shoulder && ex.tags.includes('shoulder_stress'));

  if (isUnsafe) {
    const safeAlt = list.find((item) => {
      if (injuries.knee && item.tags.includes('knee_stress')) return false;
      if (injuries.back && item.tags.includes('back_stress')) return false;
      if (injuries.shoulder && item.tags.includes('shoulder_stress')) return false;
      return true;
    });
    if (safeAlt) return { ...safeAlt, substituted: true, original: ex };
  }
  return { ...ex, substituted: false };
}

function buildSplit(daysCount, goal, injuries, isEn) {
  const specs = {
    3: [
      { ar: 'اليوم 1', en: 'Day 1', focusAr: 'جسم كامل A', focusEn: 'Full Body A', picks: [['legs', 0], ['chest', 0], ['back', 1], ['shoulders', 2], ['core', 0]] },
      { ar: 'اليوم 2', en: 'Day 2', focusAr: 'جسم كامل B', focusEn: 'Full Body B', picks: [['legs', 4], ['chest', 1], ['back', 2], ['arms', 0], ['arms', 2]] },
      { ar: 'اليوم 3', en: 'Day 3', focusAr: 'جسم كامل C + كارديو', focusEn: 'Full Body C + Cardio', picks: [['legs', 2], ['shoulders', 0], ['back', 4], ['core', 1], ['cardio', 1]] },
    ],
    4: [
      { ar: 'اليوم 1', en: 'Day 1', focusAr: 'علوي (تركيز صدر/ظهر)', focusEn: 'Upper Body A', picks: [['chest', 0], ['back', 1], ['chest', 1], ['shoulders', 2], ['arms', 2]] },
      { ar: 'اليوم 2', en: 'Day 2', focusAr: 'سفلي + بطن', focusEn: 'Lower Body A + Core', picks: [['legs', 0], ['legs', 4], ['legs', 3], ['legs', 5], ['core', 0]] },
      { ar: 'اليوم 3', en: 'Day 3', focusAr: 'علوي (تركيز أكتاف/ذراع)', focusEn: 'Upper Body B', picks: [['shoulders', 0], ['back', 2], ['chest', 2], ['arms', 0], ['shoulders', 3]] },
      { ar: 'اليوم 4', en: 'Day 4', focusAr: 'سفلي + كارديو', focusEn: 'Lower Body B + Cardio', picks: [['legs', 1], ['legs', 2], ['legs', 4], ['core', 1], ['cardio', 1]] },
    ],
    5: [
      { ar: 'اليوم 1', en: 'Day 1', focusAr: 'دفع (صدر / أكتاف / تراي)', focusEn: 'Push', picks: [['chest', 0], ['chest', 1], ['shoulders', 0], ['shoulders', 2], ['arms', 2]] },
      { ar: 'اليوم 2', en: 'Day 2', focusAr: 'سحب (ظهر / باي / خلفية كتف)', focusEn: 'Pull', picks: [['back', 1], ['back', 2], ['back', 4], ['shoulders', 3], ['arms', 0]] },
      { ar: 'اليوم 3', en: 'Day 3', focusAr: 'أرجل + بطن', focusEn: 'Legs + Core', picks: [['legs', 0], ['legs', 1], ['legs', 4], ['legs', 5], ['core', 0]] },
      { ar: 'اليوم 4', en: 'Day 4', focusAr: 'علوي شامل', focusEn: 'Upper Body', picks: [['chest', 2], ['back', 3], ['shoulders', 1], ['arms', 1], ['arms', 4]] },
      { ar: 'اليوم 5', en: 'Day 5', focusAr: 'سفلي + كارديو', focusEn: 'Lower Body + Cardio', picks: [['legs', 2], ['legs', 3], ['legs', 4], ['core', 1], ['cardio', 0]] },
    ],
  };
  const chosen = daysCount <= 3 ? specs[3] : daysCount === 4 ? specs[4] : specs[5];
  const substitutions = [];

  const workout_plan = chosen.map((d) => {
    const exercises = d.picks.map(([grp, idx]) => {
      const ex = pickExercise(grp, idx, injuries);
      if (ex?.substituted && ex.original) {
        substitutions.push(isEn
          ? `Replaced "${ex.original.en}" with joint-safe "${ex.en}"`
          : `تم استبدال "${ex.original.ar}" بـ "${ex.ar}" لحماية المفاصل`
        );
      }
      return {
        name: isEn ? ex.en : ex.ar,
        sets: ex.sets,
        reps: goal === 'endurance' && ex.reps.includes('-') ? '12-15' : ex.reps,
        rest_seconds: ex.rest,
      };
    });
    return {
      day_name: isEn ? d.en : d.ar,
      focus: isEn ? d.focusEn : d.focusAr,
      exercises,
    };
  });

  return { workout_plan, substitutions: [...new Set(substitutions)] };
}

function buildAlgerianMealPlan(calories, macros, dietPref, isEn) {
  // Calibrated 4-meal structure using local Algerian foods
  const scale = Math.max(0.65, Math.min(1.6, calories / 2200));
  const round5 = (n) => Math.max(5, Math.round(n / 5) * 5);

  const oatsG = round5(70 * scale);
  const eggsCount = dietPref === 'high_protein' ? 4 : 3;
  const chickenG = round5((dietPref === 'budget' ? 140 : 180) * scale);
  const riceG = round5(180 * scale);
  const potatoG = round5(220 * scale);
  const tunaG = round5(120 * scale);
  const fromageG = round5(150 * scale);
  const datesCount = calories >= 2300 ? 4 : 3;
  const oliveTsp = calories >= 2200 ? 2 : 1;

  const m1Cal = Math.round(calories * 0.25);
  const m2Cal = Math.round(calories * 0.35);
  const m3Cal = Math.round(calories * 0.18);
  const m4Cal = Math.max(250, calories - (m1Cal + m2Cal + m3Cal));

  return [
    {
      meal_name: isEn ? 'Breakfast' : 'وجبة الفطور',
      calories: m1Cal,
      foods: isEn
        ? [
            `${eggsCount} Whole Eggs + 2 Egg Whites`,
            `${oatsG}g Rolled Oats + 150g Fromage Blanc / Yogurt`,
            '1 Medium Banana',
          ]
        : [
            `${eggsCount} بيضات كاملة + بياض بيضتين`,
            `${oatsG}غ شوفان + ${fromageG}غ جبن أبيض / ياغورت طبيعي`,
            '1 حبة موز متوسطة',
          ],
    },
    {
      meal_name: isEn ? 'Lunch' : 'وجبة الغداء',
      calories: m2Cal,
      foods: isEn
        ? [
            dietPref === 'budget' ? `${chickenG}g Chicken Breast or 200g Cooked Lentils` : `${chickenG}g Grilled Chicken Breast`,
            `${riceG}g Cooked White / Basmati Rice`,
            `${oliveTsp} tbsp Extra Virgin Olive Oil + Green Salad`,
          ]
        : [
            dietPref === 'budget' ? `${chickenG}غ صدر دجاج مشوي أو 200غ عدس مطبوخ` : `${chickenG}غ صدر دجاج مشوي`,
            `${riceG}غ أرز مطبوخ + سلطة خضراء`,
            `${oliveTsp} ملعقة زيت زيتون`,
          ],
    },
    {
      meal_name: isEn ? 'Pre / Post-Workout Snack' : 'وجبة قبل / بعد التمرين',
      calories: m3Cal,
      foods: isEn
        ? [
            `${datesCount} Deglet Nour Dates + Black Coffee`,
            `${fromageG}g Natural Yogurt or ${tunaG}g Drained Tuna`,
          ]
        : [
            `${datesCount} حبات تمر دقلة نور + قهوة سوداء`,
            `${fromageG}غ ياغورت طبيعي أو ${tunaG}غ تونة مصفاة`,
          ],
    },
    {
      meal_name: isEn ? 'Dinner' : 'وجبة العشاء',
      calories: m4Cal,
      foods: isEn
        ? [
            `${tunaG}g Drained Tuna or ${chickenG}g Chicken Breast`,
            `${potatoG}g Boiled / Baked Potatoes`,
            '1 tbsp Olive Oil + Steamed Vegetables',
          ]
        : [
            `${tunaG}غ تونة مصفاة أو ${chickenG}غ صدر دجاج`,
            `${potatoG}غ بطاطا مسلوقة / مشوية`,
            '1 ملعقة زيت زيتون + خضار مطهوة',
          ],
    },
  ];
}

export function generateOfflinePlan(input = {}) {
  const isEn = input.lang === 'en';
  const weight = Math.max(35, Math.min(250, parseFloat(input.weight_kg) || 75));
  const height = Math.max(120, Math.min(230, parseFloat(input.height_cm) || 175));
  const age    = Math.max(14, Math.min(85, parseInt(input.age, 10) || 25));
  const gender = input.gender === 'female' ? 'female' : 'male';
  const goal   = input.goal || 'general_fitness';
  const days   = Math.max(3, Math.min(6, parseInt(input.workout_days, 10) || 4));
  const dietPref = input.diet_preference || 'standard';
  const actKey = ACTIVITY_MULTIPLIERS[input.activity_level] ? input.activity_level : 'moderate';

  // Mifflin-St Jeor BMR
  const bmr = Math.round(
    gender === 'female'
      ? (10 * weight + 6.25 * height - 5 * age - 161)
      : (10 * weight + 6.25 * height - 5 * age + 5)
  );
  const tdee = Math.round(bmr * ACTIVITY_MULTIPLIERS[actKey]);

  let calories_target = tdee;
  if (goal === 'weight_loss') calories_target = Math.max(1200, Math.round(tdee * 0.80));
  else if (goal === 'muscle_gain') calories_target = Math.round(tdee * 1.12);
  else if (goal === 'endurance') calories_target = Math.round(tdee * 1.05);

  const proFactor = (goal === 'muscle_gain' || dietPref === 'high_protein') ? 2.0 : goal === 'weight_loss' ? 1.9 : 1.6;
  const protein_g = Math.round(weight * proFactor);
  const fats_g    = Math.round((calories_target * 0.25) / 9);
  const carbs_g   = Math.max(50, Math.round((calories_target - (protein_g * 4 + fats_g * 9)) / 4));
  const water_liters = Number((weight * 0.035 + (days >= 4 ? 0.5 : 0.25)).toFixed(1));

  const macros = { protein_g, carbs_g, fats_g, water_liters, bmr, tdee };
  const injuries = detectInjuries(input.injuries, input.injuryFlags);
  const { workout_plan, substitutions } = buildSplit(days, goal, injuries, isEn);
  const diet_plan = buildAlgerianMealPlan(calories_target, macros, dietPref, isEn);

  const coach_notes = [
    isEn
      ? `BMR: ${bmr} kcal · TDEE: ${tdee} kcal · Water Target: ${water_liters}L / day`
      : `معدل الحرق الأساسي (BMR): ${bmr} سعرة · الاحتياج اليومي (TDEE): ${tdee} سعرة · الماء: ${water_liters} لتر يومياً`,
    ...substitutions,
  ];

  const prompt_summary = isEn
    ? `${days}d/wk · ${goal.replace('_', ' ')} · ${calories_target} kcal`
    : `${days} أيام/أسبوع · ${calories_target} سعرة`;

  return {
    plan: { calories_target, macros, workout_plan, diet_plan, coach_notes },
    prompt_summary,
  };
}

function normalizeCloudPlan(plan, offlineRef) {
  if (!plan || !Array.isArray(plan.workout_plan) || !Array.isArray(plan.diet_plan)) {
    throw new Error('INVALID_LLM_SCHEMA');
  }
  const base = offlineRef.plan;
  const macros = plan.macros && typeof plan.macros === 'object' ? plan.macros : {};
  const num = (v, fallback) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : fallback);
  return {
    calories_target: num(plan.calories_target, base.calories_target),
    macros: {
      protein_g: num(macros.protein_g, base.macros.protein_g),
      carbs_g: num(macros.carbs_g, base.macros.carbs_g),
      fats_g: num(macros.fats_g, base.macros.fats_g),
      water_liters: num(macros.water_liters, base.macros.water_liters),
    },
    workout_plan: plan.workout_plan,
    diet_plan: plan.diet_plan,
    coach_notes: Array.isArray(plan.coach_notes) ? plan.coach_notes : [],
  };
}

/**
 * Builds a plan, through the cloud provider when `cloud.generate` is given.
 * The request itself runs in the main process: the page's CSP blocks network calls and
 * the API key never has to reach the renderer.
 */
export async function generateHybridPlan(input = {}, { mode = 'offline', generate = null } = {}) {
  const offlineResult = generateOfflinePlan(input);
  if (mode !== 'cloud' || !generate) return { ...offlineResult, source: 'offline' };
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return { ...offlineResult, source: 'fallback', fallbackReason: 'OFFLINE' };
  }
  try {
    const res = await generate(input);
    if (!res?.success) throw new Error(res?.error || 'AI_ERROR');
    return {
      plan: normalizeCloudPlan(res.plan, offlineResult),
      prompt_summary: res.prompt_summary || offlineResult.prompt_summary,
      source: 'cloud',
    };
  } catch (err) {
    const reason = err?.message || 'NETWORK_ERROR';
    return {
      ...offlineResult,
      source: reason === 'GEMINI_API_KEY_MISSING' ? 'missing_key' : 'fallback',
      fallbackReason: reason,
    };
  }
}
