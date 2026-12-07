import dayjs from 'dayjs';
import utc from 'dayjs/plugin/utc';

dayjs.extend(utc);

/** 香港 = UTC+8（分鐘） */
export const HK_OFFSET_MINUTES = 480;

/** 當下香港時間 dayjs（固定 UTC+8，唔跟瀏覽器時區） */
export function hongKongNow() {
  return dayjs().utcOffset(HK_OFFSET_MINUTES);
}

/** 任意值 → 香港日曆 YYYY-MM-DD（避免 GMT+0 顯示偏一日） */
export function toHongKongDateKey(value) {
  if (value == null || value === '') return '';
  if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value.trim())) {
    return value.trim();
  }
  const m = dayjs(value).utcOffset(HK_OFFSET_MINUTES);
  return m.isValid() ? m.format('YYYY-MM-DD') : '';
}

/**
 * 香港日曆月：該月 1 號～月底（28/29/30/31）
 * @param {string|dayjs.Dayjs|Date|null} yearMonth YYYY-MM 或 dayjs
 */
export function hongKongMonthBounds(yearMonth) {
  let year;
  let monthIndex; // 0-based

  if (yearMonth == null || yearMonth === '') {
    const now = hongKongNow();
    year = now.year();
    monthIndex = now.month();
  } else if (typeof yearMonth === 'string' && /^\d{4}-\d{2}/.test(yearMonth.trim())) {
    const raw = yearMonth.trim().slice(0, 7);
    const [y, m] = raw.split('-').map((n) => parseInt(n, 10));
    year = y;
    monthIndex = m - 1;
  } else if (dayjs.isDayjs(yearMonth)) {
    // DatePicker 回傳嘅 dayjs 用牆鐘年月（用戶揀嘅月份），唔再轉瀏覽器 offset
    year = yearMonth.year();
    monthIndex = yearMonth.month();
  } else {
    const m = dayjs(yearMonth).utcOffset(HK_OFFSET_MINUTES);
    if (!m.isValid()) return null;
    year = m.year();
    monthIndex = m.month();
  }

  if (!Number.isFinite(year) || monthIndex < 0 || monthIndex > 11) return null;

  // 用 UTC 日期建構該月頭尾日曆日，再以香港 offset 顯示（純日曆，唔受瀏覽器 TZ 影響）
  const startUtc = new Date(Date.UTC(year, monthIndex, 1));
  const endUtc = new Date(Date.UTC(year, monthIndex + 1, 0)); // 月底日
  const pad = (n) => String(n).padStart(2, '0');
  const startDate = `${year}-${pad(monthIndex + 1)}-01`;
  const endDate = `${year}-${pad(monthIndex + 1)}-${pad(endUtc.getUTCDate())}`;
  const yearMonthStr = `${year}-${pad(monthIndex + 1)}`;

  return {
    yearMonth: yearMonthStr,
    startDate,
    endDate,
    monthDayjs: dayjs(startDate),
    startUtc,
    endUtc,
  };
}
