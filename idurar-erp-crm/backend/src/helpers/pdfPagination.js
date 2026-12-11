/**
 * 統一 PDF 項目分頁（Puppeteer + Pug）。
 * 只由 JS 決定換頁；模板僅用 page-break-before 分隔 chunk，唔用 min-height / absolute 貼底。
 */

const PUPPETEER_PRINT_SCALE = 1.3;

function stripLeadingItemIndex(text) {
  return String(text || '')
    .replace(/^\s*\d+[\.\)）、]?\s*/, '')
    .trim();
}

function buildItemContentText(item) {
  const name = stripLeadingItemIndex(item.itemName);
  const desc = item.description ? ' ' + item.description : '';
  return (name + desc).trim() || '-';
}

/** B 模式：PDF 單價欄顯示報價原單價（有百分比欄時） */
function resolvePdfDisplayUnitPrice(item, lineAmount, linePct) {
  if (item.originalUnitPrice != null && item.originalUnitPrice !== '') {
    const orig = Number(item.originalUnitPrice);
    if (Number.isFinite(orig)) return orig;
  }
  const qty = Number(item.quantity);
  const pct = Number(linePct);
  const amount = Number(lineAmount);
  if (!(pct > 0) || !Number.isFinite(amount)) {
    return item.price != null ? Number(item.price) : null;
  }
  const price = Number(item.price);
  const safeQty = qty > 0 ? qty : 1;
  // 若 price 仍是原單價（舊資料）：qty×price×pct/100 ≈ amount
  if (
    Number.isFinite(price) &&
    Math.abs(price * safeQty * (pct / 100) - amount) < 0.05
  ) {
    return price;
  }
  // price 已是轉出後單價：反推原單價
  return amount * 100 / (pct * safeQty);
}

function invoiceHasLineProjectPercentage(items) {
  return (items || []).some((item) => {
    const pct =
      item.lineProjectPercentage != null && item.lineProjectPercentage !== ''
        ? Number(item.lineProjectPercentage)
        : null;
    return pct != null && Number.isFinite(pct);
  });
}

function estimateTextLines(text, charsPerLine, safetyFactor = 1.08) {
  const raw = String(text || '').trim();
  if (!raw || raw === '-') return 1;
  let lines = 0;
  const parts = raw.split(/\r\n|\n|\r/);
  for (let i = 0; i < parts.length; i++) {
    const seg = parts[i];
    if (!seg.length) {
      lines += 1;
      continue;
    }
    lines += Math.max(1, Math.ceil(seg.length / charsPerLine));
  }
  return Math.max(1, Math.ceil(lines * safetyFactor));
}

function splitTextByLineBudget(text, maxLines, charsPerLine) {
  const raw = String(text || '').trim();
  if (!raw) return [''];
  const chunks = [];
  let current = [];
  let currentLines = 0;

  const flush = () => {
    if (current.length) {
      chunks.push(current.join('\n'));
      current = [];
      currentLines = 0;
    }
  };

  const parts = raw.split(/\r\n|\n|\r/);
  for (let pi = 0; pi < parts.length; pi++) {
    const seg = parts[pi];
    if (!seg.length) {
      if (currentLines + 1 > maxLines && current.length) flush();
      current.push('');
      currentLines += 1;
      continue;
    }
    let offset = 0;
    while (offset < seg.length) {
      const slice = seg.slice(offset, offset + charsPerLine);
      const sliceLines = Math.max(1, Math.ceil(slice.length / charsPerLine));
      if (currentLines + sliceLines > maxLines && current.length) flush();
      current.push(slice);
      currentLines += sliceLines;
      offset += charsPerLine;
    }
  }
  flush();
  return chunks.length ? chunks : [''];
}

function resolvePaginationOptions(options = {}) {
  const pageHeaderLines = options.pageHeaderLines ?? 9;
  const closingBlockLines =
    (options.closingBlockLines ?? 16) + (options.extraClosingLines ?? 0);

  // pageBodyLines / charsPerLine 已按 Puppeteer scale 1.3 實測 tune，唔再除 scale
  return {
    charsPerLine: options.charsPerLine ?? 32,
    pageHeaderLines,
    closingBlockLines,
    pageBodyLines: options.pageBodyLines ?? 38,
    rowSafetyFactor: options.rowSafetyFactor ?? 1.05,
  };
}

function sumRowLines(rows, charsPerLine, rowSafetyFactor) {
  return rows.reduce(
    (sum, row) => sum + estimateTextLines(row.contentText, charsPerLine, rowSafetyFactor),
    0
  );
}

function packRowsIntoPages(rows, midPageCap, lastPageBodyCap, charsPerLine, rowSafetyFactor) {
  if (!rows.length) return [[]];

  const lineOf = (row) => estimateTextLines(row.contentText, charsPerLine, rowSafetyFactor);
  const sumLines = (list) => sumRowLines(list, charsPerLine, rowSafetyFactor);

  const totalLines = sumLines(rows);
  // 單頁：必須連「末頁摘要／簽名」預留都裝得下（唔可以只用 midPageCap，否則簽名會頂爆）
  if (totalLines <= lastPageBodyCap) {
    return [rows];
  }

  // 由前向後填滿 mid 頁，直到剩餘 ≤ lastPageBodyCap 再做末頁。
  // 舊「最大 tail」會把短項目全塞去末頁 → 第一頁只剩長 item1（SML-52039／50883）。
  // 更舊「最小 tail」會令末頁只剩 1 項、中間半空。兩者都唔啱；應優先塞滿前面頁。
  const pages = [];
  let i = 0;

  while (sumLines(rows.slice(i)) > lastPageBodyCap) {
    const page = [];
    let pageLines = 0;
    while (i < rows.length) {
      const rowLines = lineOf(rows[i]);
      if (page.length > 0 && pageLines + rowLines > midPageCap) {
        break;
      }
      // 仍需要末頁預留時，唔好把最後一列也吞進 mid 頁（否則 totals／notes 無頁可放）
      if (page.length > 0 && i === rows.length - 1) {
        break;
      }
      page.push(rows[i]);
      pageLines += rowLines;
      i += 1;
    }
    if (!page.length && i < rows.length) {
      page.push(rows[i]);
      i += 1;
    }
    if (!page.length) {
      break;
    }
    pages.push(page);
  }

  if (i < rows.length) {
    pages.push(rows.slice(i));
  }

  return pages.length ? pages : [[]];
}

function expandItemsToDisplayRows(items, midPageCap, lastPageBodyCap, charsPerLine) {
  const displayRows = [];

  (items || []).forEach((item, itemIndex) => {
    const fullText = buildItemContentText(item);
    const totalLines = estimateTextLines(fullText, charsPerLine, 1.05);
    // 單一 item 唔超過一頁容量就整項保留，避免不必要拆段
    const splitCap = Math.max(midPageCap, lastPageBodyCap);
    let segments =
      totalLines <= splitCap ? [fullText] : splitTextByLineBudget(fullText, midPageCap, charsPerLine);

    const lastSeg = segments[segments.length - 1];
    // 僅在 item 已因超長而拆段時，才再按末頁容量細分最後一段（避免整項被誤拆成多列）
    if (segments.length > 1 && lastSeg && estimateTextLines(lastSeg, charsPerLine) > lastPageBodyCap) {
      segments = segments.slice(0, -1);
      segments.push(...splitTextByLineBudget(lastSeg, lastPageBodyCap, charsPerLine));
    }

    segments.forEach((contentText, segIdx) => {
      displayRows.push({
        item,
        contentText,
        showMeta: segIdx === 0,
        itemIndex,
      });
    });
  });

  return displayRows;
}

/**
 * @param {object[]} items
 * @param {object} [options]
 * @returns {{ item, contentText, showMeta, itemIndex }[][]}
 */
function buildItemDisplayPageChunks(items, options = {}) {
  const opts = resolvePaginationOptions(options);
  const midPageCap = Math.max(6, opts.pageBodyLines - opts.pageHeaderLines);
  const lastPageBodyCap = Math.max(
    3,
    opts.pageBodyLines - opts.pageHeaderLines - opts.closingBlockLines
  );

  const displayRows = expandItemsToDisplayRows(items, midPageCap, lastPageBodyCap, opts.charsPerLine);
  if (!displayRows.length) {
    return [[]];
  }

  return packRowsIntoPages(
    displayRows,
    midPageCap,
    lastPageBodyCap,
    opts.charsPerLine,
    opts.rowSafetyFactor
  );
}

/**
 * @param {string[]} lines
 * @param {object} [options]
 */
function buildTextLinePageChunks(lines, options = {}) {
  const opts = resolvePaginationOptions(options);
  const closingOnLast = options.reserveClosingOnLastPage ? opts.closingBlockLines : 0;
  const midPageCap = Math.max(6, opts.pageBodyLines - opts.pageHeaderLines);
  const lastPageBodyCap = Math.max(
    3,
    opts.pageBodyLines - opts.pageHeaderLines - closingOnLast
  );

  const rows = (lines || [])
    .filter((t) => t != null && String(t).trim())
    .map((text) => ({ contentText: String(text) }));

  if (!rows.length) {
    return [[]];
  }

  return packRowsIntoPages(
    rows,
    midPageCap,
    lastPageBodyCap,
    opts.charsPerLine,
    opts.rowSafetyFactor
  );
}

function estimateNotesExtraClosingLines(notes, charsPerLine = 32) {
  if (notes == null || !String(notes).trim()) return 0;
  return estimateTextLines(notes, charsPerLine) + 2;
}

const PDF_PAGINATION_PRESETS = {
  /** 永順報價 QU（較矮 header） */
  wingShunQuote: {
    charsPerLine: 36,
    pageHeaderLines: 9,
    closingBlockLines: 12,
    pageBodyLines: 44,
  },
  /**
   * 超越工程 SML 報價（banner header 較高；Puppeteer scale 1.3 + footer 28mm）。
   * 舊值 mid=26 / last=9 過度保守 → 每頁只塞 2–3 項、半頁空白；已按實頁調高可用行數。
   */
  supermaxSmlQuote: {
    charsPerLine: 36,
    pageHeaderLines: 11,
    closingBlockLines: 12,
    pageBodyLines: 44,
  },
  wingShunShipRenewal: {
    charsPerLine: 36,
    pageHeaderLines: 10,
    closingBlockLines: 12,
    pageBodyLines: 44,
  },
  supermaxShipRenewal: {
    charsPerLine: 36,
    pageHeaderLines: 11,
    closingBlockLines: 12,
    pageBodyLines: 42,
  },
  /**
   * 吊船租賃項目頁：末頁只有合共／折扣／總金額 + notes，簽名喺「租賃說明」頁。
   * 舊 closing=12 再加 notesExtra → lastCap≈13，5 項明明一頁夠位都被迫拆頁（52039）。
   */
  supermaxShipRental: {
    charsPerLine: 36,
    pageHeaderLines: 11,
    closingBlockLines: 5,
    pageBodyLines: 42,
  },
  wingShunWse: {
    charsPerLine: 36,
    pageHeaderLines: 11,
    closingBlockLines: 12,
    pageBodyLines: 44,
  },
  /** 超越工程發票 SMI／同類表格式 */
  supermaxSmiInvoice: {
    charsPerLine: 36,
    pageHeaderLines: 11,
    closingBlockLines: 12,
    pageBodyLines: 44,
  },
  /**
   * 超越工程 S 單／簽收單（header 資訊列較多；末頁備註較短）
   * 舊 inline S_PDF_MAX=30 + safety 1.25 易半頁空。
   */
  supermaxSupplierS: {
    charsPerLine: 34,
    pageHeaderLines: 14,
    closingBlockLines: 8,
    pageBodyLines: 44,
  },
  /** Y／IP／SWP／finish 等表格式 S 單變體 */
  supermaxSupplierVariant: {
    charsPerLine: 34,
    pageHeaderLines: 12,
    closingBlockLines: 10,
    pageBodyLines: 44,
  },
  /**
   * 吊船租賃「附加項目」：獨立分頁、無簽名預留；用行數打包（唔再用固定 N 筆）。
   */
  shipQuoteRentalExtra: {
    charsPerLine: 40,
    pageHeaderLines: 12,
    closingBlockLines: 0,
    pageBodyLines: 44,
  },
  /**
   * 吊船租賃「租賃說明」：末頁有付款／有效期／簽名。
   * 舊 lastCap≈18 → 11 條說明被迫拆成「3 條一頁 + 8 條一頁」半空；調高令常規說明可一頁裝完。
   */
  shipQuoteRentalTerms: {
    charsPerLine: 38,
    pageHeaderLines: 11,
    closingBlockLines: 8,
    pageBodyLines: 46,
  },
};

const TEMPLATE_PRESET_MAP = {
  quote: 'wingShunQuote',
  sml: 'supermaxSmlQuote',
  'shipquote-renewal': 'supermaxShipRenewal',
  wse: 'wingShunWse',
  'shipquote-rental': 'supermaxShipRental',
  smi: 'supermaxSmiInvoice',
  s: 'supermaxSupplierS',
  's-renewal': 'supermaxSupplierS',
  's-rental': 'supermaxSupplierS',
  y: 'supermaxSupplierVariant',
  ip: 'supermaxSupplierVariant',
  ih: 'supermaxSupplierVariant',
  swp: 'supermaxSupplierVariant',
  finish: 'supermaxSupplierVariant',
  'wse-receipt': 'wingShunWse',
};

function getPresetOptions(presetKey, overrides = {}) {
  const base = PDF_PAGINATION_PRESETS[presetKey];
  if (!base) {
    throw new Error(`Unknown PDF pagination preset: ${presetKey}`);
  }
  return { ...base, ...overrides };
}

function getPdfPaginationPugLocals(presetKey, items, overrides = {}) {
  const options = getPresetOptions(presetKey, overrides);
  const itemChunks = buildItemDisplayPageChunks(items, options);

  return {
    itemChunks,
    paginationMeta: {
      preset: presetKey,
      pageCount: itemChunks.length,
      singlePageDoc: itemChunks.length === 1,
    },
  };
}

function getPdfPaginationPugLocalsForTemplate(templateName, result, overrides = {}) {
  const key = TEMPLATE_PRESET_MAP[String(templateName || '').toLowerCase()];
  if (!key) return {};
  const notesExtra = estimateNotesExtraClosingLines(result?.notes);
  return getPdfPaginationPugLocals(key, result?.items || [], {
    ...overrides,
    extraClosingLines: (overrides.extraClosingLines ?? 0) + notesExtra,
  });
}

const DEFAULT_RENTAL_EXTRA_ITEMS = [
  { description: '續租-導向吊船 (GSWP-P1)', unit: '日', unitPrice: 270 },
  { description: '額外電源線(200米以外部份)', unit: '米', unitPrice: 18 },
  { description: '因井道漏水落雨整壞爬纜器,需更換爬纜器', unit: '套', unitPrice: 8000 },
  { description: '因地盤非法使用嚴重超重,以導致爬纜器損壞需更換爬纜器', unit: '部', unitPrice: 12000 },
  { description: '吊船改吊點重新安排檢驗F2/F3證書', unit: '部', unitPrice: 2000 },
  { description: '三角足場續租(每14日)', unit: '部', unitPrice: 1000 },
  { description: '三角足場裝設及拆卸費用', unit: '部', unitPrice: 5000 },
];

const DEFAULT_RENTAL_TERMS_LINES = [
  '租用價格包括吊船交機及來回運輸費用(不包括離島地區)。',
  '由確定收到租金起計, 90天後送貨。',
  '價格第二及三項為消耗品, 恕不提供租用服務。',
  '租用期間本公司會提供免費自然損耗的維修及使用方法支援(不包括人為損壞)。',
  '預約維修由收到租用者通知24小時內安排修理, 維修工作時間為星期一到六9:00-17:00, 法定假日順延一天。',
  '租用期間如因壞機而影響地盤工作, 本公司可恕不負責。',
  '地盤吊船負荷測試及檢驗證明書(FORM3)需要由租方負責(本公司會提供協助完成)。',
  '在吊船上工作人員須持有吊船工作人員證書或已接受相關訓練。',
  '租用者必須安全正確方法操作, 不應超載負荷或改裝, 否則本公司有權禁止使用。',
  '所有地盤使用人員及第三者保險由租用者負責。',
  '租用者須維持租用吊船原樣及完整, 如有遺失及損壞, 照價賠償。',
];

function plainRentalExtraRow(row) {
  if (!row) return null;
  const plain = typeof row.toObject === 'function' ? row.toObject() : row;
  const unitPrice =
    plain.unitPrice != null && plain.unitPrice !== '' && Number.isFinite(Number(plain.unitPrice))
      ? Number(plain.unitPrice)
      : plain.price != null && plain.price !== '' && Number.isFinite(Number(plain.price))
        ? Number(plain.price)
        : undefined;
  return {
    description: plain.description != null ? String(plain.description) : '',
    unit: plain.unit != null ? String(plain.unit) : '',
    unitPrice,
    sortOrder: plain.sortOrder ?? 0,
  };
}

function buildRentalExtraPageChunks(model) {
  const rentalRowsRaw =
    model?.rentalExtraItems?.length > 0 ? model.rentalExtraItems : DEFAULT_RENTAL_EXTRA_ITEMS;
  const rentalRows = rentalRowsRaw
    .map(plainRentalExtraRow)
    .filter((row) => row && row.description)
    .sort((a, b) => (a.sortOrder || 0) - (b.sortOrder || 0));

  const opts = getPresetOptions('shipQuoteRentalExtra');
  const displayRows = rentalRows.map((row) => ({
    ...row,
    contentText: row.description,
  }));
  // 附加項目頁無簽名：midCap ≈ lastCap；同一套由前向後打包
  return packRowsIntoPages(
    displayRows,
    Math.max(6, opts.pageBodyLines - opts.pageHeaderLines),
    Math.max(6, opts.pageBodyLines - opts.pageHeaderLines - (opts.closingBlockLines || 0)),
    opts.charsPerLine,
    opts.rowSafetyFactor ?? 1.05
  );
}

function buildRentalTermsClosing(model, moment) {
  const defaultPayment = '租賃合約確定須先付全數租金, 其他配件及費用裝設完成付款。';
  const paymentText =
    model?.pdfPaymentMethod != null && String(model.pdfPaymentMethod).trim()
      ? String(model.pdfPaymentMethod).trim()
      : defaultPayment;
  const defaultValidity = model?.expiredDate
    ? `${moment(model.expiredDate).utcOffset(480).format('DD-MM-YYYY')} 或 90天`
    : '90天';
  const validityText =
    model?.pdfQuoteValidity != null && String(model.pdfQuoteValidity).trim()
      ? String(model.pdfQuoteValidity).trim()
      : defaultValidity;
  return { paymentText, validityText };
}

/** 解析租賃說明：每行一條；去掉行首既有編號後再按序編 1、2、3… */
function parseRentalTermLines(model) {
  const custom = model?.rentalDescription && String(model.rentalDescription).trim();
  const rawLines = custom
    ? String(custom).split(/\r\n|\n|\r/).filter((l) => String(l).trim())
    : DEFAULT_RENTAL_TERMS_LINES.slice();

  return rawLines.map((line, index) => ({
    lineNumber: index + 1,
    contentText: stripLeadingItemIndex(String(line).trim()),
  }));
}

function expandRentalTermDisplayRows(termRows, opts) {
  const midPageCap = Math.max(6, opts.pageBodyLines - opts.pageHeaderLines);
  const displayRows = [];

  termRows.forEach((row) => {
    const totalLines = estimateTextLines(row.contentText, opts.charsPerLine, opts.rowSafetyFactor ?? 1.05);
    if (totalLines <= midPageCap) {
      displayRows.push({ ...row, showNumber: true });
      return;
    }
    const segments = splitTextByLineBudget(row.contentText, midPageCap, opts.charsPerLine);
    segments.forEach((seg, segIdx) => {
      displayRows.push({
        lineNumber: row.lineNumber,
        contentText: seg,
        showNumber: segIdx === 0,
      });
    });
  });

  return displayRows;
}

function buildRentalTermsPageChunks(model, moment) {
  const opts = getPresetOptions('shipQuoteRentalTerms');
  const termRows = parseRentalTermLines(model);
  const displayRows = expandRentalTermDisplayRows(termRows, opts);
  const closingOnLast = opts.closingBlockLines;
  const midPageCap = Math.max(6, opts.pageBodyLines - opts.pageHeaderLines);
  const lastPageBodyCap = Math.max(
    3,
    opts.pageBodyLines - opts.pageHeaderLines - closingOnLast
  );

  const termsChunks = packRowsIntoPages(
    displayRows,
    midPageCap,
    lastPageBodyCap,
    opts.charsPerLine,
    opts.rowSafetyFactor ?? 1.05
  );

  return {
    termsChunks,
    rentalTermsClosing: buildRentalTermsClosing(model, moment),
  };
}

function getShipQuoteRentalPdfPugLocals(model, moment) {
  const notesExtra = estimateNotesExtraClosingLines(model?.notes);
  const itemLocals = getPdfPaginationPugLocals('supermaxShipRental', model?.items || [], {
    extraClosingLines: notesExtra,
  });
  const { termsChunks, rentalTermsClosing } = buildRentalTermsPageChunks(model, moment);

  return {
    ...itemLocals,
    extraChunks: buildRentalExtraPageChunks(model),
    termsChunks,
    rentalTermsClosing,
  };
}

// 向後相容舊名稱
const WING_SHUN_QUOTE_PDF_PAGINATION_OPTIONS = PDF_PAGINATION_PRESETS.wingShunQuote;

function buildQuotePdfPageChunks(items, options = {}) {
  return buildItemDisplayPageChunks(items, options);
}

function getWingShunQuotePdfPugLocals(items, overrides = {}) {
  return getPdfPaginationPugLocals('wingShunQuote', items, overrides);
}

module.exports = {
  PUPPETEER_PRINT_SCALE,
  stripLeadingItemIndex,
  buildItemContentText,
  resolvePdfDisplayUnitPrice,
  invoiceHasLineProjectPercentage,
  estimateTextLines,
  buildItemDisplayPageChunks,
  buildTextLinePageChunks,
  buildQuotePdfPageChunks,
  PDF_PAGINATION_PRESETS,
  TEMPLATE_PRESET_MAP,
  getPresetOptions,
  getPdfPaginationPugLocals,
  getPdfPaginationPugLocalsForTemplate,
  getShipQuoteRentalPdfPugLocals,
  getWingShunQuotePdfPugLocals,
  WING_SHUN_QUOTE_PDF_PAGINATION_OPTIONS,
};
