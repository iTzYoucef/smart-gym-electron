'use strict';

const path = require('path');
const { initDatabase, closeDatabase } = require('../database/db');

const MALE_FIRST_NAMES = [
  'أحمد', 'محمد', 'ياسين', 'أمين', 'سفيان', 'رياض', 'نذير', 'بلال', 'أيوب', 'كريم',
  'وليد', 'مروان', 'فريد', 'حمزة', 'عادل', 'هشام', 'طارق', 'سمير', 'نبيل', 'إلياس',
  'زكريا', 'مصطفى', 'عبد الله', 'عبد الرحمن', 'إسماعيل', 'يوسف', 'حسام', 'أنس', 'معاذ', 'رامي',
];

const FEMALE_FIRST_NAMES = [
  'إيناس', 'سارة', 'مريم', 'نسرين', 'أمل', 'ياسمين', 'لينا', 'رانيا', 'خديجة', 'فاطمة',
  'نور', 'ملاك', 'سلمى', 'هدى', 'آية', 'كنزة', 'دعاء', 'صفاء', 'إيمان', 'شيماء',
];

const LAST_NAMES = [
  'بن علي', 'بوعلام', 'قاسمي', 'منصوري', 'بن عمر', 'حداد', 'زروقي', 'بلقاسم', 'مزياني', 'شريف',
  'رحماني', 'بن سعيد', 'حمداني', 'عيساوي', 'جيلالي', 'بن يوسف', 'لعربي', 'مقراني', 'سليماني', 'بن داود',
  'خالدي', 'تواتي', 'بركات', 'بوزيد', 'بن طالب', 'صادقي', 'مختاري', 'عباسي', 'بن يحيى', 'غزالي',
];

const GOALS = ['general_fitness', 'muscle_gain', 'weight_loss', 'endurance'];
const PLANS = [
  { name: '1month', days: 30, price: 2500 },
  { name: '3months', days: 90, price: 6500 },
  { name: '6months', days: 180, price: 11500 },
  { name: '1year', days: 365, price: 20000 },
  { name: 'VIP', days: 365, price: 32000 },
];

const DEFAULT_PRODUCTS = [
  { name: 'ماء معدني 1.5L', price: 60, stock_qty: 500, category: 'drinks' },
  { name: 'مشروب طاقة', price: 250, stock_qty: 300, category: 'drinks' },
  { name: 'بروتين شيك (حصة)', price: 350, stock_qty: 400, category: 'supplements' },
  { name: 'كرياتين مونوهيدرات 300g', price: 4200, stock_qty: 80, category: 'supplements' },
  { name: 'واي بروتين 2kg', price: 14500, stock_qty: 45, category: 'supplements' },
  { name: 'قفازات تمرين', price: 1800, stock_qty: 120, category: 'gear' },
];

function randInt(min, max) {
  return Math.floor(Math.random() * (max - min + 1)) + min;
}

function pick(arr) {
  return arr[Math.floor(Math.random() * arr.length)];
}

function formatDateOffset(daysOffset) {
  const d = new Date(Date.now() + daysOffset * 86400000);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function formatDateTimeOffset(daysOffset) {
  const d = new Date(Date.now() + daysOffset * 86400000);
  d.setHours(randInt(6, 22), randInt(0, 59), randInt(0, 59), 0);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  const ss = String(d.getSeconds()).padStart(2, '0');
  return `${y}-${m}-${day} ${hh}:${mm}:${ss}`;
}

function main() {
  const dbPath = path.join(__dirname, '..', 'gym.db');
  const db = initDatabase(dbPath);
  console.log(`[Seed] Connected to SQLite: ${dbPath}`);

  // 1. Verify & create indexes
  const indexSql = [
    'CREATE INDEX IF NOT EXISTS idx_members_full_name ON members(full_name);',
    'CREATE INDEX IF NOT EXISTS idx_members_phone ON members(phone);',
    'CREATE INDEX IF NOT EXISTS idx_members_barcode ON members(barcode);',
    'CREATE INDEX IF NOT EXISTS idx_subscriptions_member_end ON subscriptions(member_id, end_date);',
    'CREATE INDEX IF NOT EXISTS idx_attendance_check_in_time ON attendance(check_in_time);',
  ];
  for (const sql of indexSql) db.exec(sql);

  const verifiedIndexes = {
    members: db.prepare('PRAGMA index_list(members)').all().map((i) => i.name),
    subscriptions: db.prepare('PRAGMA index_list(subscriptions)').all().map((i) => i.name),
    attendance: db.prepare('PRAGMA index_list(attendance)').all().map((i) => i.name),
  };
  console.log('[Indexes] Verified:', JSON.stringify(verifiedIndexes));

  // Ensure products exist for POS sales
  let products = db.prepare('SELECT id, price FROM products').all();
  if (products.length === 0) {
    const insertProd = db.prepare('INSERT INTO products (name, price, stock_qty, category) VALUES (?, ?, ?, ?)');
    for (const p of DEFAULT_PRODUCTS) {
      insertProd.run(p.name, p.price, p.stock_qty, p.category);
    }
    products = db.prepare('SELECT id, price FROM products').all();
  }

  // Track existing barcodes to guarantee uniqueness
  const existingBarcodes = new Set(
    db.prepare('SELECT barcode FROM members WHERE barcode IS NOT NULL').all().map((r) => r.barcode)
  );
  let barcodeSeq = 100001;
  function nextBarcode() {
    let code;
    do {
      code = `DZ-${String(barcodeSeq++).padStart(6, '0')}`;
    } while (existingBarcodes.has(code));
    existingBarcodes.add(code);
    return code;
  }

  const insertMember = db.prepare(`
    INSERT INTO members (full_name, phone, barcode, gender, birth_date, weight_kg, height_cm, goal, join_date)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const insertSub = db.prepare(`
    INSERT INTO subscriptions (member_id, plan_name, price, amount_paid, amount_due, start_date, end_date, status, is_frozen)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const insertAttendance = db.prepare(`
    INSERT INTO attendance (member_id, check_in_time, is_override, checked_in_by)
    VALUES (?, ?, ?, ?)
  `);

  const insertSale = db.prepare(`
    INSERT INTO sales (product_id, qty, total_price, sale_date)
    VALUES (?, ?, ?, ?)
  `);

  const TARGET_MEMBERS = 2000;
  const TARGET_SUBS = 3500;
  const TARGET_ATTENDANCE = 12000;
  const TARGET_SALES = 3000; // 12,000 + 3,000 = 15,000 activity/POS records

  const t0 = performance.now();

  const runSeedTx = db.transaction(() => {
    const memberIds = [];

    // 2,000 members
    for (let i = 0; i < TARGET_MEMBERS; i++) {
      const isFemale = Math.random() < 0.28;
      const first = isFemale ? pick(FEMALE_FIRST_NAMES) : pick(MALE_FIRST_NAMES);
      const last = pick(LAST_NAMES);
      const fullName = `${first} ${last}`;
      const prefix = pick(['05', '06', '07']);
      const phone = `${prefix}${String(randInt(40000000, 99999999))}`;
      const barcode = nextBarcode();
      const gender = isFemale ? 'female' : 'male';
      const age = randInt(18, 55);
      const birthDate = `${new Date().getFullYear() - age}-${String(randInt(1, 12)).padStart(2, '0')}-${String(randInt(1, 28)).padStart(2, '0')}`;
      const weightKg = isFemale ? randInt(50, 82) : randInt(62, 112);
      const heightCm = isFemale ? randInt(155, 176) : randInt(165, 195);
      const goal = pick(GOALS);
      const joinDate = formatDateTimeOffset(-randInt(1, 365));

      const res = insertMember.run(fullName, phone, barcode, gender, birthDate, weightKg, heightCm, goal, joinDate);
      memberIds.push(Number(res.lastInsertRowid));
    }

    // 3,500 subscriptions
    for (let i = 0; i < TARGET_SUBS; i++) {
      const memberId = memberIds[i % memberIds.length];
      const plan = pick(PLANS);
      const roll = Math.random();

      let startOffset;
      let endOffset;
      let status = 'active';
      let isFrozen = 0;

      if (roll < 0.45) {
        // Active (10 to 250 days remaining)
        endOffset = randInt(10, Math.min(plan.days, 250));
        startOffset = endOffset - plan.days;
      } else if (roll < 0.60) {
        // Expiring within 3 days
        endOffset = randInt(0, 3);
        startOffset = endOffset - plan.days;
      } else if (roll < 0.92) {
        // Expired
        endOffset = -randInt(1, 180);
        startOffset = endOffset - plan.days;
        status = 'expired';
      } else {
        // Frozen active
        endOffset = randInt(15, 90);
        startOffset = endOffset - plan.days;
        isFrozen = 1;
      }

      const hasDebt = Math.random() < 0.16;
      const amountDue = hasDebt ? randInt(3, 12) * 200 : 0;
      const amountPaid = Math.max(0, plan.price - amountDue);

      insertSub.run(
        memberId,
        plan.name,
        plan.price,
        amountPaid,
        amountDue,
        formatDateOffset(startOffset),
        formatDateOffset(endOffset),
        status,
        isFrozen
      );
    }

    // 12,000 attendance check-ins across past 90 days
    for (let i = 0; i < TARGET_ATTENDANCE; i++) {
      const memberId = memberIds[randInt(0, memberIds.length - 1)];
      const daysAgo = -randInt(0, 89);
      const checkInTime = formatDateTimeOffset(daysAgo);
      const isOverride = Math.random() < 0.03 ? 1 : 0;
      insertAttendance.run(memberId, checkInTime, isOverride, 'stress-seed');
    }

    // 3,000 POS sales across past 90 days
    for (let i = 0; i < TARGET_SALES; i++) {
      const prod = pick(products);
      const qty = randInt(1, 3);
      const totalPrice = prod.price * qty;
      const saleDate = formatDateTimeOffset(-randInt(0, 89));
      insertSale.run(prod.id, qty, totalPrice, saleDate);
    }
  });

  runSeedTx();
  const insertMs = (performance.now() - t0).toFixed(2);
  console.log(
    `[Seed] Inserted ${TARGET_MEMBERS} members, ${TARGET_SUBS} subscriptions, ${TARGET_ATTENDANCE} attendance check-ins, and ${TARGET_SALES} POS sales (${TARGET_ATTENDANCE + TARGET_SALES} activity/POS rows) in ${insertMs} ms.`
  );

  // Benchmark query speeds
  const bench = (label, fn) => {
    const s = performance.now();
    const out = fn();
    const ms = (performance.now() - s).toFixed(3);
    console.log(`[Benchmark] ${label}: ${ms} ms (result: ${typeof out === 'object' ? JSON.stringify(out) : out})`);
  };

  bench('Search members by name/phone/barcode (LIMIT 25)', () => {
    const rows = db.prepare(`
      SELECT id, full_name, phone, barcode
      FROM members
      WHERE full_name LIKE ? OR phone LIKE ? OR barcode LIKE ?
      ORDER BY id DESC
      LIMIT 25
    `).all('%أحمد%', '%05%', '%DZ-100%');
    return rows.length;
  });

  bench('Paginated members list with latest subscription (LIMIT 25 OFFSET 500)', () => {
    const rows = db.prepare(`
      SELECT m.id, m.full_name, m.phone, m.barcode,
             s.plan_name, s.end_date, s.status, s.amount_due
      FROM members m
      LEFT JOIN subscriptions s ON s.id = (
        SELECT id FROM subscriptions WHERE member_id = m.id ORDER BY end_date DESC LIMIT 1
      )
      ORDER BY m.id DESC
      LIMIT 25 OFFSET 500
    `).all();
    return rows.length;
  });

  bench('Paginated subscriptions list (LIMIT 25 OFFSET 500)', () => {
    const rows = db.prepare(`
      SELECT s.id, m.full_name, s.plan_name, s.end_date, s.status, s.amount_due
      FROM subscriptions s
      JOIN members m ON m.id = s.member_id
      ORDER BY s.end_date DESC
      LIMIT 25 OFFSET 500
    `).all();
    return rows.length;
  });

  bench('Dashboard KPIs (totals, expiring <=3d, today check-ins, 90d POS revenue)', () => {
    const totalMembers = db.prepare('SELECT COUNT(*) AS c FROM members').get().c;
    const activeSubs = db.prepare(`
      SELECT COUNT(*) AS c FROM subscriptions
      WHERE status = 'active' AND date(end_date) >= date('now', 'localtime')
    `).get().c;
    const expiringSoon = db.prepare(`
      SELECT COUNT(*) AS c FROM subscriptions
      WHERE status = 'active' AND date(end_date) BETWEEN date('now', 'localtime') AND date('now', 'localtime', '+3 days')
    `).get().c;
    const todayCheckins = db.prepare(`
      SELECT COUNT(*) AS c FROM attendance
      WHERE date(check_in_time) = date('now', 'localtime')
    `).get().c;
    const sales90d = db.prepare(`
      SELECT COALESCE(SUM(total_price), 0) AS total FROM sales
      WHERE date(sale_date) >= date('now', 'localtime', '-90 days')
    `).get().total;
    return { totalMembers, activeSubs, expiringSoon, todayCheckins, sales90d };
  });

  closeDatabase();
}

main();
