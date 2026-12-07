export const PAGE_PERMISSION_DEFS = [
  { key: 'dashboard', zh: '儀表板', en: 'Dashboard' },
  { key: 'customer', zh: '客戶', en: 'Customers' },
  { key: 'supplier', zh: '供應商', en: 'Suppliers' },
  { key: 'invoice', zh: '發票', en: 'Invoices' },
  { key: 'quote', zh: '報價單', en: 'Quotes' },
  { key: 'supplierquote', zh: 'S 單（供應商報價）', en: 'Supplier Quotes (S)' },
  { key: 'shipquote', zh: '吊船報價', en: 'Ship Quotes' },
  { key: 'warehouse', zh: '倉存管理', en: 'Warehouse' },
  { key: 'project-list', zh: 'Project Management（列表）', en: 'Projects (List)' },
  { key: 'project-report', zh: 'Project Report', en: 'Project Report' },
  { key: 'project-contractor-report', zh: '承辦商報告', en: 'Contractor Report' },
  { key: 'project-contractor-employee-report', zh: '承辦商員工報告', en: 'Contractor Employee Report' },
  { key: 'quote-operational-report', zh: '報價／發票營運報告', en: 'Quote/Invoice Ops Report' },
  { key: 'my-follow-up-report', zh: '我的跟單月報', en: 'My Follow-up Monthly Report' },
  { key: 'xero-invoice', zh: 'Xero 發票滙出', en: 'Xero Invoice Export' },
  { key: 'xero-po', zh: 'Xero PO 單滙出', en: 'Xero PO Export' },
  { key: 'xero-eo', zh: 'Xero EO 單滙出', en: 'Xero EO Export' },
  { key: 'contractor-list', zh: '承辦商', en: 'Contractors' },
  { key: 'contractor-employee', zh: '承辦商員工', en: 'Contractor Employees' },
  { key: 'ship', zh: '船', en: 'Ship' },
  { key: 'winch', zh: '爬纜器', en: 'Winch' },
  { key: 'deleted-records', zh: '已刪除記錄', en: 'Deleted Records' },
  { key: 'settings', zh: '設定', en: 'Settings' },
];

export const PAGE_PERMISSION_KEYS = PAGE_PERMISSION_DEFS.map((d) => d.key);

/** 舊 key 對應（向後相容） */
const PERMISSION_ALIASES = {
  supplier_quote: 'supplierquote',
};

export const PAGE_PERMISSION_OPTIONS = PAGE_PERMISSION_DEFS.map((d) => ({
  value: d.key,
  label: `${d.zh} / ${d.en}`,
}));

export function permissionLabel(key) {
  const found = PAGE_PERMISSION_DEFS.find((d) => d.key === key);
  if (!found) return key;
  return `${found.zh} / ${found.en}`;
}

export function normalizePermissions(perms) {
  if (!Array.isArray(perms)) return null; // null = 未啟用控管（向後相容）
  const set = new Set(perms.map((p) => String(p || '').trim()).filter(Boolean));
  return Array.from(set);
}

export function hasPermission({ perms, key, role }) {
  // Owner/Admin 預設全開；management / user 必須睇 permissions 表
  if (role === 'owner' || role === 'admin') return true;
  const normalized = normalizePermissions(perms);
  if (normalized === null) return true;
  if (key === 'dashboard') return true;
  if (normalized.includes(key)) return true;
  const alias = PERMISSION_ALIASES[key];
  if (alias && normalized.includes(alias)) return true;
  const reverseAlias = Object.entries(PERMISSION_ALIASES).find(([, v]) => v === key)?.[0];
  if (reverseAlias && normalized.includes(reverseAlias)) return true;
  return false;
}

/** owner / admin / management 可刪除業務記錄（一般 user 隱藏 del 按鈕） */
export function canDeleteRecords(role) {
  return role === 'admin' || role === 'owner' || role === 'management';
}

/** owner / admin / management 可還原已刪除記錄（頁面仍需有 deleted-records 權限） */
export function canRestoreDeletedRecords(role) {
  return role === 'admin' || role === 'owner' || role === 'management';
}

