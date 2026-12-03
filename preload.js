const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('gymAPI', {
  // ── App & Settings ─────────────────────────────
  getAppInfo:       ()       => ipcRenderer.invoke('app:get-info'),
  getApiKeyStatus:  ()       => ipcRenderer.invoke('settings:get-api-key-status'),
  saveApiKey:       (apiKey) => ipcRenderer.invoke('settings:save-api-key', apiKey),
  getAllSettings:    ()       => ipcRenderer.invoke('settings:getAll'),
  getBranding:      ()       => ipcRenderer.invoke('settings:getBranding'),
  saveSettingsBatch:(patch)  => ipcRenderer.invoke('settings:saveBatch', patch),
  testAiConnection: (cfg)    => ipcRenderer.invoke('settings:testAiConnection', cfg),
  backupDb:         ()       => ipcRenderer.invoke('settings:backupDb'),
  restoreDb:        ()       => ipcRenderer.invoke('settings:restoreDb'),
  chooseBackupFolder: ()     => ipcRenderer.invoke('backup:chooseFolder'),
  openBackupFolder:   ()     => ipcRenderer.invoke('backup:openFolder'),
  runAutoBackupNow:   ()     => ipcRenderer.invoke('backup:runNow'),

  // ── Authentication & Team (RBAC) ───────────────
  login:               (creds) => ipcRenderer.invoke('auth:login', creds),
  logout:              ()      => ipcRenderer.invoke('auth:logout'),
  restoreSession:      ()      => ipcRenderer.invoke('auth:restoreSession'),
  expireSession:       ()      => ipcRenderer.invoke('auth:expireSession'),
  getCurrentUser:      ()      => ipcRenderer.invoke('auth:get-current-user'),
  getAllUsers:          ()      => ipcRenderer.invoke('users:get-all'),
  createCoach:         (data)  => ipcRenderer.invoke('users:create-coach', data),
  toggleCoachActive:   (id)    => ipcRenderer.invoke('users:toggle-active', id),
  resetCoachPassword:  (data)  => ipcRenderer.invoke('users:reset-password', data),
  deleteCoach:         (id)    => ipcRenderer.invoke('users:delete-coach', id),
  changeAdminPassword: (data)  => ipcRenderer.invoke('users:change-admin-password', data),
  verifyCurrentPassword: (pw)  => ipcRenderer.invoke('auth:verifyCurrentPassword', pw),

  // ── Dashboard ──────────────────────────────────
  getDashboardStats:   () => ipcRenderer.invoke('dashboard:get-stats'),
  getRevenueChart:     () => ipcRenderer.invoke('dashboard:get-revenue-chart'),
  getGoalDistribution: () => ipcRenderer.invoke('dashboard:get-goal-distribution'),
  getExpiringAlerts:   ()     => ipcRenderer.invoke('dashboard:get-expiring-alerts'),
  getPeakHours:        ()     => ipcRenderer.invoke('dashboard:get-peak-hours'),
  getAiInsights:       (lang) => ipcRenderer.invoke('dashboard:get-ai-insights', lang),
  getOverviewWidgets:  ()     => ipcRenderer.invoke('dashboard:get-overview-widgets'),
  getLeaderboard:      ()     => ipcRenderer.invoke('dashboard:getLeaderboard'),
  exportFinancialReport: (params) => ipcRenderer.invoke('analytics:exportFinancialReport', params),

  // ── Backup & Clipboard ─────────────────────────
  exportBackup:    ()     => ipcRenderer.invoke('backup:export'),
  copyToClipboard: (text) => ipcRenderer.invoke('clipboard:write', text),

  // ── Members & Media ────────────────────────────
  getMembers:       ()      => ipcRenderer.invoke('members:get-all'),
  searchMembers:    (query) => ipcRenderer.invoke('members:search', query),
  getMembersPaginated: (params) => ipcRenderer.invoke('members:getPaginated', params),
  addMember:        (data)  => ipcRenderer.invoke('members:add', data),
  updateMember:     (data)  => ipcRenderer.invoke('members:update', data),
  deleteMember:     (id)    => ipcRenderer.invoke('members:delete', id),
  getMembersSimple: ()      => ipcRenderer.invoke('members:get-all-simple'),
  saveMemberPhoto:  (data)  => ipcRenderer.invoke('media:save-member-photo', data),

  // ── Subscriptions ──────────────────────────────
  getAllSubscriptions:    (filter) => ipcRenderer.invoke('subs:get-all', filter),
  getSubscriptionsPaginated: (params) => ipcRenderer.invoke('subscriptions:getPaginated', params),
  getMemberSubscriptions: (id)     => ipcRenderer.invoke('subs:get-by-member', id),
  addSubscription:        (data)   => ipcRenderer.invoke('subs:add', data),
  deleteSubscription:     (id)     => ipcRenderer.invoke('subs:delete', id),
  freezeSubscription:     (id)     => ipcRenderer.invoke('subs:freeze', id),
  unfreezeSubscription:   (id)     => ipcRenderer.invoke('subs:unfreeze', id),
  settleSubscriptionDebt: (id)     => ipcRenderer.invoke('subs:settle-debt', id),
  rewardMember:           (id)     => ipcRenderer.invoke('subs:rewardMember', id),

  // ── Attendance ─────────────────────────────────
  checkIn:            (barcode, options) => ipcRenderer.invoke('attendance:check-in', barcode, options),
  getTodayAttendance: ()                 => ipcRenderer.invoke('attendance:get-today'),
  recordDayPass:      (data)             => ipcRenderer.invoke('attendance:day-pass', data),
  undoDayPass:        (id)               => ipcRenderer.invoke('attendance:undo-day-pass', id),

  // ── Body Progress & AI Adjust ──────────────────
  getMemberProgress:  (memberId) => ipcRenderer.invoke('progress:get-by-member', memberId),
  addMemberProgress:  (data)     => ipcRenderer.invoke('progress:add', data),
  deleteProgressLog:  (id)       => ipcRenderer.invoke('progress:delete', id),
  adjustAiPlan:       (memberId, lang) => ipcRenderer.invoke('ai:adjust-plan', memberId, lang),

  // ── AI Coach & PDF ─────────────────────────────
  generateAiPlan:    (payload)  => ipcRenderer.invoke('ai:generate-plan', payload),
  saveCoachPlan:     (payload)  => ipcRenderer.invoke('ai:savePlan', payload),
  getChurnRadar:     ()         => ipcRenderer.invoke('coach:getChurnRadar'),
  getMemberAiPlans:  (memberId) => ipcRenderer.invoke('ai:get-member-plans', memberId),
  deleteAiPlan:      (planId)   => ipcRenderer.invoke('ai:delete-plan', planId),
  exportPlanToPdf:   (payload)  => ipcRenderer.invoke('pdf:export-ai-plan', payload),

  // ── Mini POS ───────────────────────────────────
  getPosProducts:    ()         => ipcRenderer.invoke('pos:get-products'),
  addPosProduct:     (data)     => ipcRenderer.invoke('pos:add-product', data),
  updatePosProduct:  (data)     => ipcRenderer.invoke('pos:update-product', data),
  deletePosProduct:  (id)       => ipcRenderer.invoke('pos:delete-product', id),
  checkoutPosCart:   (items)    => ipcRenderer.invoke('pos:checkout', items),
  getTodayPosSales:  ()         => ipcRenderer.invoke('pos:get-today-sales'),

  // ── Hardware / Door Relay ──────────────────────
  listSerialPorts:   ()     => ipcRenderer.invoke('hardware:list-ports'),
  getHardwareStatus: ()     => ipcRenderer.invoke('hardware:get-status'),
  setHardwarePort:   (port) => ipcRenderer.invoke('hardware:set-port', port),
  testDoorUnlock:    ()     => ipcRenderer.invoke('hardware:test-unlock'),

  // ── Admin Audit Log ────────────────────────────
  getAuditLogs:      (filters) => ipcRenderer.invoke('audit:getAll', filters),
  exportAuditCsv:    (filters) => ipcRenderer.invoke('audit:exportCsv', filters),
  clearOldAuditLogs: ()        => ipcRenderer.invoke('audit:clearOld'),

  // ── Customer Kiosk Second Screen ───────────────
  openKiosk:          ()   => ipcRenderer.invoke('kiosk:open'),
  getKioskInitData:   ()   => ipcRenderer.invoke('kiosk:getInitData'),
  onKioskCheckin:     (cb) => {
    const h = (_, data) => cb(data);
    ipcRenderer.on('kiosk:showCheckin', h);
    return () => ipcRenderer.removeListener('kiosk:showCheckin', h);
  },
  onKioskLeaderboard: (cb) => {
    const h = (_, data) => cb(data);
    ipcRenderer.on('kiosk:leaderboardUpdated', h);
    return () => ipcRenderer.removeListener('kiosk:leaderboardUpdated', h);
  },

  // ── NFC Card Writer & UID Binder ───────────────
  getNfcReaderStatus:  ()       => ipcRenderer.invoke('nfc:getReaderStatus'),
  writeNfcMemberCard:  (params) => ipcRenderer.invoke('nfc:writeMemberCard', params),
  bindNfcUid:          (params) => ipcRenderer.invoke('nfc:bindUid', params),
  cancelNfcWrite:      ()       => ipcRenderer.invoke('nfc:cancelWrite'),
  onNfcCardDetected:   (cb)     => {
    const h = (_, data) => cb(data);
    ipcRenderer.on('nfc:card-detected', h);
    return () => ipcRenderer.removeListener('nfc:card-detected', h);
  },
});
