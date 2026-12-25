const fs = require('fs');
const path = require('path');
const { dialog } = require('electron');
const { getDb } = require('../database/db');
const geminiService = require('../services/geminiService');
const ctx = require('./context');

function registerDashboardIpc() {
  const { safeHandle, requireAuth, requireAdmin, recordAudit, autoExpire, getMonthlyLeaderboard, notRenewedSql } = ctx;

  safeHandle('dashboard:get-stats', () => {
    const user = requireAuth();
    const db = getDb();
    autoExpire(db);
    const activeMembers = db.prepare(`SELECT COUNT(DISTINCT member_id) AS c FROM subscriptions WHERE status='active' AND start_date<=date('now','localtime')`).get().c;
    const todayCheckins = db.prepare(`SELECT COUNT(*) AS c FROM attendance WHERE date(check_in_time)=date('now','localtime')`).get().c;
    const yesterdayCheckins = db.prepare(`SELECT COUNT(*) AS c FROM attendance WHERE date(check_in_time)=date('now','localtime','-1 day')`).get().c;
    const expiringSoon = db.prepare(`SELECT COUNT(*) AS c FROM subscriptions s WHERE s.status='active' AND s.is_frozen=0 AND ${notRenewedSql('s')} AND julianday(s.end_date)-julianday(date('now','localtime')) BETWEEN 0 AND 3`).get().c;

    const build7DaySparklines = (includeRev) => {
      const days = [];
      for (let i = 6; i >= 0; i--) {
        days.push(db.prepare(`SELECT date('now','localtime','-${i} days') AS d`).get().d);
      }
      const checkins = days.map((d) =>
        db.prepare(`SELECT COUNT(*) AS c FROM attendance WHERE date(check_in_time)=?`).get(d).c
      );
      const members = days.map((d) =>
        db.prepare(`SELECT COUNT(DISTINCT member_id) AS c FROM subscriptions WHERE date(start_date)<=? AND date(end_date)>=?`).get(d, d).c
      );
      const expiring = days.map((d) =>
        db.prepare(`SELECT COUNT(*) AS c FROM subscriptions s WHERE s.status='active' AND s.is_frozen=0 AND ${notRenewedSql('s')} AND julianday(s.end_date)-julianday(?) BETWEEN 0 AND 3`).get(d).c
      );
      let revenue = null;
      if (includeRev) {
        revenue = days.map((d) => {
          const s = db.prepare(`SELECT COALESCE(SUM(amount_paid),0) AS r FROM subscriptions WHERE date(start_date)=?`).get(d).r;
          const dp = db.prepare(`SELECT COALESCE(SUM(price),0) AS r FROM day_passes WHERE voided_at IS NULL AND date(pass_date)=?`).get(d).r;
          const pos = db.prepare(`SELECT COALESCE(SUM(total_price),0) AS r FROM sales WHERE date(sale_date)=?`).get(d).r;
          return s + dp + pos;
        });
      }
      return { checkins, members, expiring, revenue };
    };

    if (user.role !== 'admin') {
      return {
        activeMembers,
        todayCheckins,
        yesterdayCheckins,
        expiringSoon,
        monthlySubRevenue: null,
        monthlyPosRevenue: null,
        monthlyDayPassRevenue: null,
        monthlyRevenue: null,
        todayPosRevenue: null,
        todayDayPassRevenue: null,
        sparklines: build7DaySparklines(false),
      };
    }

    const monthlySubRevenue = db.prepare(`SELECT COALESCE(SUM(amount_paid),0) AS r FROM subscriptions WHERE strftime('%Y-%m',start_date)=strftime('%Y-%m','now','localtime')`).get().r;
    const monthlyDayPassRevenue = db.prepare(`SELECT COALESCE(SUM(price),0) AS r FROM day_passes WHERE voided_at IS NULL AND strftime('%Y-%m',pass_date)=strftime('%Y-%m','now','localtime')`).get().r;
    const monthlyPosRevenue = db.prepare(`SELECT COALESCE(SUM(total_price),0) AS r FROM sales WHERE strftime('%Y-%m',sale_date)=strftime('%Y-%m','now','localtime')`).get().r;
    const todayPosRevenue = db.prepare(`SELECT COALESCE(SUM(total_price),0) AS r FROM sales WHERE date(sale_date)=date('now','localtime')`).get().r;
    const todayDayPassRevenue = db.prepare(`SELECT COALESCE(SUM(price),0) AS r FROM day_passes WHERE voided_at IS NULL AND date(pass_date)=date('now','localtime')`).get().r;
    return {
      activeMembers,
      monthlySubRevenue: monthlySubRevenue + monthlyDayPassRevenue,
      monthlyPosRevenue,
      monthlyDayPassRevenue,
      monthlyRevenue: monthlySubRevenue + monthlyDayPassRevenue + monthlyPosRevenue,
      todayCheckins,
      yesterdayCheckins,
      expiringSoon,
      todayPosRevenue: todayPosRevenue + todayDayPassRevenue,
      todayDayPassRevenue,
      sparklines: build7DaySparklines(true),
    };
  });

  safeHandle('dashboard:get-revenue-chart', () => {
    requireAdmin();
    const db = getDb();
    const subs = db.prepare(`
      SELECT strftime('%Y-%m', start_date) AS month, COALESCE(SUM(amount_paid), 0) AS revenue
      FROM   subscriptions
      WHERE  start_date >= date('now', 'localtime', 'start of month', '-5 months')
      GROUP  BY month
    `).all();

    const dayPasses = db.prepare(`
      SELECT strftime('%Y-%m', pass_date) AS month, COALESCE(SUM(price), 0) AS revenue
      FROM   day_passes
      WHERE  voided_at IS NULL AND pass_date >= date('now', 'localtime', 'start of month', '-5 months')
      GROUP  BY month
    `).all();

    const pos = db.prepare(`
      SELECT strftime('%Y-%m', sale_date) AS month, COALESCE(SUM(total_price), 0) AS revenue
      FROM   sales
      WHERE  sale_date >= date('now', 'localtime', 'start of month', '-5 months')
      GROUP  BY month
    `).all();

    const map = new Map();
    for (const r of subs) {
      map.set(r.month, { month: r.month, sub_revenue: Number(r.revenue || 0), pos_revenue: 0 });
    }
    for (const r of dayPasses) {
      const entry = map.get(r.month) || { month: r.month, sub_revenue: 0, pos_revenue: 0 };
      entry.sub_revenue += Number(r.revenue || 0);
      map.set(r.month, entry);
    }
    for (const r of pos) {
      const entry = map.get(r.month) || { month: r.month, sub_revenue: 0, pos_revenue: 0 };
      entry.pos_revenue = Number(r.revenue || 0);
      map.set(r.month, entry);
    }

    return Array.from(map.values()).sort((a, b) => a.month.localeCompare(b.month));
  }, []);

  safeHandle('dashboard:get-goal-distribution', () => {
    return getDb().prepare(`
      SELECT COALESCE(goal,'other') AS goal, COUNT(*) AS count
      FROM   members
      GROUP  BY goal ORDER BY count DESC
    `).all();
  }, []);

  safeHandle('dashboard:get-expiring-alerts', () => {
    const db = getDb();
    autoExpire(db);
    return db.prepare(`
      SELECT
        m.id, m.full_name, m.phone, m.barcode, m.photo_path,
        s.id AS sub_id, s.plan_name, s.end_date, s.status,
        CAST(julianday(s.end_date) - julianday(date('now', 'localtime')) AS INTEGER) AS days_remaining
      FROM subscriptions s
      JOIN members m ON s.member_id = m.id
      WHERE ((s.status = 'active' AND s.is_frozen = 0 AND julianday(s.end_date)-julianday(date('now','localtime')) <= 3)
         OR (s.status = 'expired' AND julianday(date('now','localtime'))-julianday(s.end_date) <= 7))
        AND ${notRenewedSql('s')}
      ORDER BY s.end_date ASC
    `).all();
  }, []);

  safeHandle('dashboard:get-peak-hours', () => {
    const db = getDb();
    const rows = db.prepare(`
      SELECT CAST(strftime('%H', check_in_time) AS INTEGER) AS hour, COUNT(*) AS count
      FROM attendance
      GROUP BY hour
      ORDER BY hour ASC
    `).all();
    const byHour = new Map(rows.map((r) => [Number(r.hour), Number(r.count)]));
    const result = [];
    for (let h = 6; h <= 23; h++) {
      result.push({ hour: h, count: byHour.get(h) || 0 });
    }
    return result;
  }, []);

  safeHandle('dashboard:get-overview-widgets', () => {
    const user = requireAuth();
    const db = getDb();

    // One row per day, including days without any visit.
    const weeklyAttendance = db.prepare(`
      WITH RECURSIVE days(day, n) AS (
        SELECT date('now', 'localtime', '-6 days'), 1
        UNION ALL SELECT date(day, '+1 day'), n + 1 FROM days WHERE n < 7
      )
      SELECT days.day AS day, COUNT(a.id) AS count
      FROM days LEFT JOIN attendance a ON date(a.check_in_time) = days.day
      GROUP BY days.day
      ORDER BY days.day ASC
    `).all();

    const recentlyExpired = db.prepare(`
      SELECT m.id, m.full_name, s.plan_name, s.end_date
      FROM subscriptions s
      JOIN members m ON s.member_id = m.id
      WHERE s.status = 'expired' AND ${notRenewedSql('s')}
      ORDER BY s.end_date DESC
      LIMIT 4
    `).all();

    const absentMembers = db.prepare(`
      SELECT m.id, m.full_name, MAX(a.check_in_time) AS last_visit
      FROM members m
      JOIN subscriptions s ON s.member_id = m.id AND s.status = 'active' AND s.is_frozen = 0
        AND s.start_date <= date('now', 'localtime', '-7 days')
      LEFT JOIN attendance a ON a.member_id = m.id
      GROUP BY m.id
      HAVING last_visit IS NULL OR date(last_visit) < date('now', 'localtime', '-7 days')
      ORDER BY last_visit ASC
      LIMIT 4
    `).all();

    let recentTransactions = [];
    if (user.role === 'admin') {
      recentTransactions = db.prepare(`
        SELECT 'POS' AS kind, p.name AS title, s.total_price AS amount, s.sale_date AS tx_date
        FROM sales s JOIN products p ON s.product_id = p.id
        UNION ALL
        SELECT 'Pass' AS kind, d.guest_name AS title, d.price AS amount, d.pass_date AS tx_date
        FROM day_passes d WHERE d.voided_at IS NULL
        ORDER BY tx_date DESC
        LIMIT 4
      `).all();
    }

    return { weeklyAttendance, recentlyExpired, absentMembers, recentTransactions };
  });

  safeHandle('dashboard:get-ai-insights', async (_, lang = 'ar') => {
    requireAdmin();
    const db = getDb();
    autoExpire(db);

    const activeMembers = db.prepare(`SELECT COUNT(DISTINCT member_id) AS c FROM subscriptions WHERE status='active' AND start_date<=date('now','localtime')`).get().c;
    const expiredMembers = db.prepare(`
      SELECT COUNT(*) AS c FROM members m
      WHERE NOT EXISTS (SELECT 1 FROM subscriptions s WHERE s.member_id = m.id AND s.status = 'active')
    `).get().c;

    const monthlySubRevenue = db.prepare(`SELECT COALESCE(SUM(amount_paid),0) AS r FROM subscriptions WHERE strftime('%Y-%m',start_date)=strftime('%Y-%m','now','localtime')`).get().r
      + db.prepare(`SELECT COALESCE(SUM(price),0) AS r FROM day_passes WHERE voided_at IS NULL AND strftime('%Y-%m',pass_date)=strftime('%Y-%m','now','localtime')`).get().r;
    const monthlyPosRevenue = db.prepare(`SELECT COALESCE(SUM(total_price),0) AS r FROM sales WHERE strftime('%Y-%m',sale_date)=strftime('%Y-%m','now','localtime')`).get().r;

    const lastMonthRevenue =
      db.prepare(`SELECT COALESCE(SUM(amount_paid),0) AS r FROM subscriptions WHERE strftime('%Y-%m',start_date)=strftime('%Y-%m','now','localtime','-1 month')`).get().r +
      db.prepare(`SELECT COALESCE(SUM(price),0) AS r FROM day_passes WHERE voided_at IS NULL AND strftime('%Y-%m',pass_date)=strftime('%Y-%m','now','localtime','-1 month')`).get().r +
      db.prepare(`SELECT COALESCE(SUM(total_price),0) AS r FROM sales WHERE strftime('%Y-%m',sale_date)=strftime('%Y-%m','now','localtime','-1 month')`).get().r;

    const busiestHours = db.prepare(`
      SELECT CAST(strftime('%H', check_in_time) AS INTEGER) AS hour, COUNT(*) AS count
      FROM attendance
      GROUP BY hour
      ORDER BY count DESC
      LIMIT 3
    `).all();

    const topGoalRow = db.prepare(`
      SELECT COALESCE(goal, 'general_fitness') AS goal, COUNT(*) AS c
      FROM members
      GROUP BY goal
      ORDER BY c DESC
      LIMIT 1
    `).get();

    return await geminiService.generateBusinessInsights({
      activeMembers,
      expiredMembers,
      monthlySubRevenue,
      monthlyPosRevenue,
      lastMonthRevenue,
      busiestHours,
      topGoal: topGoalRow?.goal || 'general_fitness',
    }, lang);
  });

  safeHandle('dashboard:getLeaderboard', () => getMonthlyLeaderboard(getDb()), []);

  safeHandle('analytics:exportFinancialReport', async (_, params = {}) => {
    requireAdmin();
    const mainWindow = ctx.getMainWindow();
    if (!mainWindow) return { success: false, data: null, error: 'no_window' };

    const db = getDb();
    const currentUser = ctx.getCurrentUser();
    const isEn = params?.lang === 'en';
    const periodType = ['month', 'all', 'custom'].includes(params?.periodType) ? params.periodType : 'month';

    const now = new Date();
    const pad2 = (n) => String(n).padStart(2, '0');
    const todayStr = `${now.getFullYear()}-${pad2(now.getMonth() + 1)}-${pad2(now.getDate())}`;
    const monthStart = `${now.getFullYear()}-${pad2(now.getMonth() + 1)}-01`;
    const monthEnd = `${now.getFullYear()}-${pad2(now.getMonth() + 1)}-${pad2(new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate())}`;

    let fromDate = monthStart;
    let toDate = monthEnd;
    let periodLabel = isEn ? `This Month (${monthStart} to ${monthEnd})` : `هذا الشهر (${monthStart} إلى ${monthEnd})`;
    let fileSuffix = `${now.getFullYear()}-${pad2(now.getMonth() + 1)}`;

    if (periodType === 'custom') {
      const s = String(params?.startDate || '').trim() || monthStart;
      const e = String(params?.endDate || '').trim() || todayStr;
      fromDate = s <= e ? s : e;
      toDate = s <= e ? e : s;
      periodLabel = `${fromDate} -> ${toDate}`;
      fileSuffix = `${fromDate}_to_${toDate}`;
    } else if (periodType === 'all') {
      fromDate = null;
      toDate = null;
      periodLabel = isEn ? 'All Time' : 'كل الفترات';
      fileSuffix = 'All_Time';
    }

    const tableExists = (name) => Boolean(
      db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name=?").get(name)
    );
    const dateFilter = (col) => (fromDate && toDate ? `WHERE date(${col}) BETWEEN ? AND ?` : '');
    const dateParams = fromDate && toDate ? [fromDate, toDate] : [];

    const subRows = db.prepare(`
      SELECT date(s.start_date) AS tx_date, m.full_name AS party, s.plan_name,
             COALESCE(s.amount_paid, 0) AS amount_paid, COALESCE(s.amount_due, 0) AS amount_due
      FROM subscriptions s
      JOIN members m ON s.member_id = m.id
      ${dateFilter('s.start_date')}
      ORDER BY s.start_date DESC, s.id DESC
    `).all(...dateParams);
    const subsTotal = subRows.reduce((sum, r) => sum + Number(r.amount_paid || 0), 0);
    const totalDebt = subRows.reduce((sum, r) => sum + Number(r.amount_due || 0), 0);

    const dayPassRows = db.prepare(`
      SELECT date(pass_date) AS tx_date, guest_name AS party,
             COALESCE(price, 0) AS amount_paid, COALESCE(created_by, '') AS recorded_by
      FROM day_passes
      WHERE voided_at IS NULL${dateFilter('pass_date') ? ` AND (${dateFilter('pass_date').replace(/^WHERE\s+/i, '')})` : ''}
      ORDER BY pass_date DESC, id DESC
    `).all(...dateParams);
    const dayPassTotal = dayPassRows.reduce((sum, r) => sum + Number(r.amount_paid || 0), 0);

    let posRows = [];
    if (tableExists('sales')) {
      posRows = db.prepare(`
        SELECT date(s.sale_date) AS tx_date,
               COALESCE(p.name, 'POS') || ' (x' || COALESCE(s.qty, 1) || ')' AS party,
               COALESCE(s.total_price, 0) AS amount_paid
        FROM sales s
        LEFT JOIN products p ON s.product_id = p.id
        ${dateFilter('s.sale_date')}
        ORDER BY s.sale_date DESC, s.id DESC
      `).all(...dateParams);
    }
    const posTotal = posRows.reduce((sum, r) => sum + Number(r.amount_paid || 0), 0);

    let expenseRows = [];
    if (tableExists('expenses')) {
      expenseRows = db.prepare(`
        SELECT date(expense_date) AS exp_date, title, category,
               COALESCE(amount, 0) AS amount, COALESCE(notes, '') AS notes,
               COALESCE(created_by, '') AS recorded_by
        FROM expenses
        ${dateFilter('expense_date')}
        ORDER BY expense_date DESC, id DESC
      `).all(...dateParams);
    }
    const totalExpenses = expenseRows.reduce((sum, r) => sum + Number(r.amount || 0), 0);
    const grossRevenue = subsTotal + dayPassTotal + posTotal;
    const netProfit = grossRevenue - totalExpenses;

    const gymName = db.prepare("SELECT value FROM settings WHERE key = 'gym_name'").get()?.value || 'Smart Gym';
    const exportedBy = currentUser?.full_name || currentUser?.username || 'Admin';
    const exportDate = `${todayStr} ${pad2(now.getHours())}:${pad2(now.getMinutes())}`;

    const saveRes = await dialog.showSaveDialog(mainWindow, {
      title: isEn ? 'Export Financial Accounting Report (CSV)' : 'تصدير الكشف المحاسبي (CSV)',
      defaultPath: `SmartGym_Financial_Report_${fileSuffix}.csv`,
      filters: [{ name: 'CSV', extensions: ['csv'] }],
    });
    if (saveRes.canceled || !saveRes.filePath) return { canceled: true };

    const csvCell = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const rowCsv = (cols) => cols.map(csvCell).join(',');

    const incomeRows = [
      ...subRows.map((r) => ({
        date: r.tx_date || '',
        type: isEn ? `Subscription (${r.plan_name})` : `اشتراك (${r.plan_name})`,
        party: r.party || '',
        paid: Number(r.amount_paid || 0),
        debt: Number(r.amount_due || 0),
        by: '',
      })),
      ...dayPassRows.map((r) => ({
        date: r.tx_date || '',
        type: isEn ? 'Day Pass' : 'حصة واحدة',
        party: r.party || '',
        paid: Number(r.amount_paid || 0),
        debt: 0,
        by: r.recorded_by || '',
      })),
      ...posRows.map((r) => ({
        date: r.tx_date || '',
        type: isEn ? 'POS Sale' : 'مبيعات POS',
        party: r.party || '',
        paid: Number(r.amount_paid || 0),
        debt: 0,
        by: '',
      })),
    ].sort((a, b) => String(b.date).localeCompare(String(a.date)));

    const lines = [
      rowCsv([isEn ? 'Section 1: Executive Financial Summary' : 'القسم 1: ملخص الأداء المالي']),
      rowCsv([isEn ? 'Gym Name' : 'اسم الصالة', gymName]),
      rowCsv([isEn ? 'Report Period' : 'فترة التقرير', periodLabel]),
      rowCsv([isEn ? 'Exported By' : 'تم التصدير بواسطة', exportedBy]),
      rowCsv([isEn ? 'Export Date' : 'تاريخ التصدير', exportDate]),
      rowCsv([isEn ? 'Subscriptions Revenue (DZD)' : 'مداخيل الاشتراكات (DZD)', subsTotal]),
      rowCsv([isEn ? 'Day-Passes Revenue (DZD)' : 'مداخيل الحصص الفردية (DZD)', dayPassTotal]),
      rowCsv([isEn ? 'POS / Store Sales (DZD)' : 'مبيعات المتجر POS (DZD)', posTotal]),
      rowCsv([isEn ? 'Gross Revenue (DZD)' : 'إجمالي المداخيل (DZD)', grossRevenue]),
      rowCsv([isEn ? 'Total Expenses (DZD)' : 'إجمالي المصاريف (DZD)', totalExpenses]),
      rowCsv([isEn ? 'Net Profit (DZD)' : 'صافي الربح (DZD)', netProfit]),
      rowCsv([isEn ? 'Total Unpaid Member Debts (DZD)' : 'إجمالي ديون الأعضاء المتبقية (DZD)', totalDebt]),
      '',
      rowCsv([isEn ? 'Section 2: Detailed Income Transactions' : 'القسم 2: تفاصيل المداخيل']),
      rowCsv(isEn
        ? ['Date', 'Type', 'Member / Guest', 'Amount Paid (DZD)', 'Remaining Debt (DZD)', 'Recorded By']
        : ['التاريخ', 'النوع', 'العضو / الزائر', 'المبلغ المدفوع (DZD)', 'الدين المتبقي (DZD)', 'سجل بواسطة']),
      ...incomeRows.map((r) => rowCsv([r.date, r.type, r.party, r.paid, r.debt, r.by])),
      '',
      rowCsv([isEn ? 'Section 3: Detailed Expenses Breakdown' : 'القسم 3: تفاصيل المصاريف']),
      rowCsv(isEn
        ? ['Date', 'Title', 'Category', 'Amount (DZD)', 'Notes', 'Recorded By']
        : ['التاريخ', 'العنوان', 'الفئة', 'المبلغ (DZD)', 'ملاحظات', 'سجل بواسطة']),
      ...expenseRows.map((e) => rowCsv([e.exp_date, e.title, e.category, e.amount, e.notes, e.recorded_by])),
    ];

    fs.writeFileSync(saveRes.filePath, '\uFEFF' + lines.join('\r\n'), 'utf8');
    recordAudit('EXPORT', `Exported financial report CSV (${periodLabel}) -> ${path.basename(saveRes.filePath)}`);
    return { exported: true, filePath: saveRes.filePath };
  });
}

module.exports = { registerDashboardIpc };
