const mongoose = require('mongoose');
const readBySettingKey = require('@/middlewares/settings/readBySettingKey');
const {
  supplierQuoteLastNumberSettingKey,
  normalizeSupplierQuotePrefix,
} = require('@/middlewares/settings/supplierQuoteLastNumberSettingKey');

const LAST_NUMBER_CATEGORY = 'last_number_settings';

const SUPPLIER_LAST_NUMBER_KEYS = [
  'last_supplier_quote_number_no',
  'last_supplier_quote_number_po',
  'last_supplier_quote_number_s',
  'last_supplier_quote_number_swp',
  'last_supplier_quote_number_e',
  'last_supplier_quote_number_y',
  'last_supplier_quote_number_ip',
  'last_supplier_quote_number_ih',
];

const QUOTE_LAST_NUMBER_KEYS = ['last_sml_number', 'last_qu_number', 'last_quote_number'];

const INVOICE_LAST_NUMBER_KEYS = ['last_smi_number', 'last_wse_number', 'last_sp_number'];

const LAST_NUMBER_STRING_KEYS = ['default_quote_supplier_id'];

function parseDocNumber(value) {
  const digits = String(value ?? '').replace(/\D/g, '');
  if (!digits) return NaN;
  const n = Number(digits);
  return Number.isFinite(n) ? n : NaN;
}

function quoteLastNumberSettingKey(prefix) {
  const p = String(prefix || 'QU').trim().toUpperCase();
  if (p === 'SML') return 'last_sml_number';
  if (p === 'QU') return 'last_qu_number';
  return 'last_quote_number';
}

async function readSettingNumber(settingKey, fallback = 0) {
  const row = await readBySettingKey({ settingKey });
  if (row?.settingValue == null || row.settingValue === '') return fallback;
  const n = Number(row.settingValue);
  return Number.isFinite(n) ? n : fallback;
}

async function readQuoteLastNumber(prefix) {
  const key = quoteLastNumberSettingKey(prefix);
  const primary = await readSettingNumber(key, NaN);
  if (Number.isFinite(primary)) return primary;
  return readSettingNumber('last_quote_number', 0);
}

async function readSupplierQuoteLastNumber(prefix) {
  const key = supplierQuoteLastNumberSettingKey(prefix);
  let last = await readSettingNumber(key, NaN);
  if (Number.isFinite(last)) return last;
  if (normalizeSupplierQuotePrefix(prefix) === 's') {
    last = await readSettingNumber('last_supplier_quote_number', NaN);
    if (Number.isFinite(last)) return last;
  }
  return 0;
}

async function upsertSettingNumber(settingKey, value) {
  const Model = mongoose.model('Setting');
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0) return null;
  return Model.findOneAndUpdate(
    { settingKey },
    {
      $set: { settingValue: n, valueType: 'number' },
      $setOnInsert: { settingCategory: LAST_NUMBER_CATEGORY },
    },
    { new: true, upsert: true, runValidators: true }
  ).exec();
}

async function syncLastNumberAfterUse(settingKey, usedNumber) {
  const used = parseDocNumber(usedNumber);
  if (!Number.isFinite(used)) return null;
  const current = await readSettingNumber(settingKey, 0);
  if (used <= current) return null;
  return upsertSettingNumber(settingKey, used);
}

async function syncQuoteLastNumberAfterUse(prefix, usedNumber) {
  return syncLastNumberAfterUse(quoteLastNumberSettingKey(prefix), usedNumber);
}

/**
 * 報價單：僅當所用編號 = 最後號碼 + 1（即使用系統建議下一號）時才更新最後號碼。
 */
async function syncQuoteLastNumberIfSequentialNext(prefix, usedNumber) {
  const used = parseDocNumber(usedNumber);
  if (!Number.isFinite(used) || used <= 0) return null;
  const last = await readQuoteLastNumber(prefix);
  if (used !== last + 1) return null;
  return upsertSettingNumber(quoteLastNumberSettingKey(prefix), used);
}

async function syncSupplierQuoteLastNumberAfterUse(prefix, usedNumber) {
  return syncLastNumberAfterUse(supplierQuoteLastNumberSettingKey(prefix), usedNumber);
}

/**
 * 僅當所用編號 = 最後號碼 + 1（即使用系統建議下一號）時才更新最後號碼。
 * 手動填更大／更細嘅個別號碼唔會改最後號碼。
 */
async function syncSupplierQuoteLastNumberIfSequentialNext(prefix, usedNumber) {
  const used = parseDocNumber(usedNumber);
  if (!Number.isFinite(used) || used <= 0) return null;
  const last = await readSupplierQuoteLastNumber(prefix);
  if (used !== last + 1) return null;
  return upsertSettingNumber(supplierQuoteLastNumberSettingKey(prefix), used);
}

/**
 * 發票：僅當所用編號 = 最後號碼 + 1 時才更新最後號碼。
 */
async function syncInvoiceLastNumberIfSequentialNext(prefix, usedNumber) {
  const key = invoiceLastNumberSettingKey(prefix);
  if (!key) return null;
  const used = parseDocNumber(usedNumber);
  if (!Number.isFinite(used) || used <= 0) return null;
  const last = await readInvoiceLastNumber(prefix);
  if (used !== last + 1) return null;
  return upsertSettingNumber(key, used);
}

function invoiceLastNumberSettingKey(prefix) {
  const p = String(prefix || 'SMI').trim().toUpperCase();
  if (p === 'SMI') return 'last_smi_number';
  if (p === 'WSE') return 'last_wse_number';
  if (p === 'SP') return 'last_sp_number';
  return null;
}

async function readInvoiceLastNumber(prefix) {
  const key = invoiceLastNumberSettingKey(prefix);
  if (!key) return 0;
  const primary = await readSettingNumber(key, NaN);
  if (Number.isFinite(primary)) return primary;
  if (String(prefix || 'SMI').trim().toUpperCase() === 'SMI') {
    return readSettingNumber('last_invoice_number', 0);
  }
  return 0;
}

async function increaseInvoiceLastNumberByPrefix(prefix) {
  const key = invoiceLastNumberSettingKey(prefix);
  if (!key) return null;
  const last = await readInvoiceLastNumber(prefix);
  const next = last + 1;
  await upsertSettingNumber(key, next);
  return { settingKey: key, settingValue: next };
}

async function syncInvoiceLastNumberAfterUse(prefix, usedNumber) {
  const key = invoiceLastNumberSettingKey(prefix);
  if (!key) return null;
  return syncLastNumberAfterUse(key, usedNumber);
}

async function readSmiLastNumber() {
  return readInvoiceLastNumber('SMI');
}

async function increaseSmiLastNumber() {
  return increaseInvoiceLastNumberByPrefix('SMI');
}

async function syncSmiLastNumberAfterUse(usedNumber) {
  return syncInvoiceLastNumberAfterUse('SMI', usedNumber);
}

async function readWseLastNumber() {
  return readInvoiceLastNumber('WSE');
}

async function increaseWseLastNumber() {
  return increaseInvoiceLastNumberByPrefix('WSE');
}

async function syncWseLastNumberAfterUse(usedNumber) {
  return syncInvoiceLastNumberAfterUse('WSE', usedNumber);
}

/**
 * 原子 +1 取得下一號（避免兩個請求讀到同一個 last）。
 * Setting.settingValue 可能係 number／string，統一用 $inc。
 */
async function increaseSupplierQuoteLastNumberByPrefix(prefix) {
  const settingKey = supplierQuoteLastNumberSettingKey(prefix);
  const Model = mongoose.model('Setting');
  const floor = await readSupplierQuoteLastNumber(prefix);

  try {
    await Model.updateOne(
      { settingKey },
      {
        $setOnInsert: {
          settingKey,
          settingCategory: LAST_NUMBER_CATEGORY,
          valueType: 'number',
          settingValue: floor,
        },
      },
      { upsert: true }
    );
  } catch (e) {
    if (e.code !== 11000) throw e;
  }

  // 若計數器落後實際值，先抬到至少 floor
  await Model.updateOne(
    { settingKey, settingValue: { $lt: floor } },
    { $set: { settingValue: floor, valueType: 'number' } }
  );

  const updated = await Model.findOneAndUpdate(
    { settingKey },
    { $inc: { settingValue: 1 }, $set: { valueType: 'number' } },
    { new: true }
  ).exec();

  const next = Number(updated?.settingValue);
  if (!Number.isFinite(next) || next < 1) {
    const fallback = floor + 1;
    await upsertSettingNumber(settingKey, fallback);
    return { settingKey, settingValue: fallback };
  }
  return { settingKey, settingValue: next };
}

/**
 * 上單／建立 S 單：可指定 numberPrefix + number，否則自動遞增。
 * 自動路徑會查重；若撞到已存在號會繼續 $inc 直至空號（最多 20 次）。
 * @param {{ numberPrefix?: string, number?: string }} input
 */
async function resolveSupplierQuoteNumberForCreate(input = {}) {
  const assertSupplierQuoteNumber = require('@/helpers/assertSupplierQuoteNumber');
  const userPrefix = input.numberPrefix ? String(input.numberPrefix).trim().toUpperCase() : '';
  const userNumber = input.number != null ? String(input.number).trim() : '';

  if (userPrefix && userNumber) {
    await assertSupplierQuoteNumber({ numberPrefix: userPrefix, number: userNumber });
    await syncSupplierQuoteLastNumberIfSequentialNext(userPrefix, userNumber);
    return { numberPrefix: userPrefix, number: userNumber };
  }

  const prefix = userPrefix || 'S';
  const maxAttempts = 20;
  for (let i = 0; i < maxAttempts; i += 1) {
    const inc = await increaseSupplierQuoteLastNumberByPrefix(prefix);
    const candidate = String(inc.settingValue);
    try {
      await assertSupplierQuoteNumber({ numberPrefix: prefix, number: candidate });
      return { numberPrefix: prefix, number: candidate };
    } catch (err) {
      if (err.statusCode === 400 && /已存在/.test(String(err.message || ''))) {
        continue;
      }
      throw err;
    }
  }

  const err = new Error(`無法自動分配可用的 ${prefix} 單編號，請稍後再試或手動填寫`);
  err.statusCode = 409;
  throw err;
}

const VALID_INVOICE_PREFIXES = new Set(['SMI', 'WSE', 'SP']);

/**
 * 轉發票／建立發票：可指定 numberPrefix + number，否則自動遞增。
 * @param {{ numberPrefix?: string, number?: string }} input
 */
async function resolveInvoiceNumberForCreate(input = {}) {
  const assertInvoiceNumber = require('@/helpers/assertInvoiceNumber');
  const userPrefix = input.numberPrefix ? String(input.numberPrefix).trim().toUpperCase() : '';
  const userNumber = input.number != null ? String(input.number).trim() : '';

  if (userPrefix && userNumber) {
    await assertInvoiceNumber({ numberPrefix: userPrefix, number: userNumber });
    await syncInvoiceLastNumberIfSequentialNext(userPrefix, userNumber);
    return { numberPrefix: userPrefix, number: userNumber };
  }

  const prefix = userPrefix && VALID_INVOICE_PREFIXES.has(userPrefix) ? userPrefix : 'SMI';
  const inc = await increaseInvoiceLastNumberByPrefix(prefix);
  return { numberPrefix: prefix, number: String(inc.settingValue) };
}

function isLastNumberSettingKey(settingKey) {
  return (
    SUPPLIER_LAST_NUMBER_KEYS.includes(settingKey) ||
    QUOTE_LAST_NUMBER_KEYS.includes(settingKey) ||
    INVOICE_LAST_NUMBER_KEYS.includes(settingKey) ||
    settingKey === 'last_supplier_quote_number'
  );
}

function isLastNumberPageSettingKey(settingKey) {
  if (isLastNumberSettingKey(settingKey)) return 'number';
  if (LAST_NUMBER_STRING_KEYS.includes(settingKey)) return 'string';
  return null;
}

module.exports = {
  LAST_NUMBER_CATEGORY,
  SUPPLIER_LAST_NUMBER_KEYS,
  QUOTE_LAST_NUMBER_KEYS,
  parseDocNumber,
  quoteLastNumberSettingKey,
  readSettingNumber,
  INVOICE_LAST_NUMBER_KEYS,
  LAST_NUMBER_STRING_KEYS,
  invoiceLastNumberSettingKey,
  readInvoiceLastNumber,
  increaseInvoiceLastNumberByPrefix,
  syncInvoiceLastNumberAfterUse,
  readSmiLastNumber,
  increaseSmiLastNumber,
  syncSmiLastNumberAfterUse,
  readWseLastNumber,
  increaseWseLastNumber,
  syncWseLastNumberAfterUse,
  isLastNumberPageSettingKey,
  readQuoteLastNumber,
  readSupplierQuoteLastNumber,
  upsertSettingNumber,
  syncLastNumberAfterUse,
  syncQuoteLastNumberAfterUse,
  syncQuoteLastNumberIfSequentialNext,
  syncSupplierQuoteLastNumberAfterUse,
  syncSupplierQuoteLastNumberIfSequentialNext,
  syncInvoiceLastNumberIfSequentialNext,
  increaseSupplierQuoteLastNumberByPrefix,
  resolveSupplierQuoteNumberForCreate,
  resolveInvoiceNumberForCreate,
  isLastNumberSettingKey,
};
