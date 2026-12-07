/**
 * WSE 發票簽收單：Puppeteer + wse-receipt.pug（版面依 S 單，抬頭永順）
 */
const fs = require('fs');
const path = require('path');
const pug = require('pug');
const moment = require('moment');
const puppeteer = require('puppeteer');

const { loadSettings } = require('@/middlewares/settings');
const useLanguage = require('@/locale/useLanguage');
const { useMoney, useDate } = require('@/settings');
const { formatDiscountPct, formatDiscountMoneyForPdf } = require('@/helpers/formatDiscountForPdf');
const {
  buildStandardQuoteFooterTemplate,
  WING_SHUN_PDF_BOTTOM_MARGIN,
} = require('../shared/quotePdfFooterTemplate');
const { attachPdfBrandImages } = require('../shared/pdfBrandImages');

function isWseInvoice(model) {
  return String(model?.numberPrefix || '').toUpperCase() === 'WSE';
}

function resolveWseReceiptTemplatePath() {
  const fileNameLower = 'wse-receipt.pug';
  const candidates = [
    path.join(__dirname, '../../pdf', fileNameLower),
    path.join(process.cwd(), 'src', 'pdf', fileNameLower),
    path.join(process.cwd(), 'backend', 'src', 'pdf', fileNameLower),
  ];
  const found = candidates.find((p) => fs.existsSync(p));
  if (!found) {
    throw new Error(`wse-receipt.pug not found. Tried: ${candidates.join(', ')}`);
  }
  return found;
}

/**
 * @param {object} model - Invoice（WSE）
 * @returns {Promise<Buffer>}
 */
async function generateWseReceiptPdfBuffer(model) {
  if (!isWseInvoice(model)) {
    throw new Error('只有 WSE 發票可下載簽收單');
  }

  const settings = await loadSettings();
  const selectedLang = settings['idurar_app_language'];
  const translate = useLanguage({ selectedLang });

  const {
    currency_symbol,
    currency_position,
    decimal_sep,
    thousand_sep,
    cent_precision,
    zero_format,
  } = settings;

  const { moneyFormatter } = useMoney({
    settings: {
      currency_symbol,
      currency_position,
      decimal_sep,
      thousand_sep,
      cent_precision,
      zero_format,
    },
  });
  const { dateFormat } = useDate({ settings });

  settings.public_server_file = process.env.PUBLIC_SERVER_FILE || '';
  attachPdfBrandImages(settings);

  const { getPdfPaginationPugLocalsForTemplate } = require('@/helpers/pdfPagination');
  const htmlContent = pug.renderFile(resolveWseReceiptTemplatePath(), {
    model,
    settings,
    translate,
    dateFormat,
    moneyFormatter,
    formatDiscountPct,
    formatDiscountMoneyForPdf,
    moment,
    isPuppeteer: true,
    ...getPdfPaginationPugLocalsForTemplate('wse-receipt', model),
  });

  const launchOpts = {
    headless: true,
    args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage'],
  };
  if (process.env.PUPPETEER_EXECUTABLE_PATH) {
    launchOpts.executablePath = process.env.PUPPETEER_EXECUTABLE_PATH;
  }
  const browser = await puppeteer.launch(launchOpts);

  try {
    const page = await browser.newPage();
    await page.setContent(htmlContent, { waitUntil: 'load', timeout: 120000 });
    await page.emulateMediaType('print');

    const pdfBuffer = await page.pdf({
      format: 'A4',
      printBackground: true,
      scale: 1.3,
      displayHeaderFooter: true,
      headerTemplate: '<div></div>',
      footerTemplate: buildStandardQuoteFooterTemplate(),
      margin: {
        top: '12mm',
        right: '10mm',
        bottom: WING_SHUN_PDF_BOTTOM_MARGIN,
        left: '10mm',
      },
    });
    return Buffer.from(pdfBuffer);
  } finally {
    await browser.close();
  }
}

module.exports = {
  isWseInvoice,
  generateWseReceiptPdfBuffer,
};
