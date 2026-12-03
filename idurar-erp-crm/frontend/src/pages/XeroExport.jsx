import React, { useState } from 'react';
import { Link } from 'react-router-dom';
import { Card, DatePicker, Button, message, Space, Table } from 'antd';
import { DownloadOutlined } from '@ant-design/icons';
import dayjs from 'dayjs';
import { request } from '@/request';
import { getAccountCodeByServiceType } from '@/utils/serviceTypeAccountCode';

const { RangePicker } = DatePicker;

const XERO_CSV_HEADER =
  'ContactName,EmailAddress,POAddressLine1,POAddressLine2,POAddressLine3,POAddressLine4,POCity,PORegion,POPostalCode,POCountry,InvoiceNumber,Reference,InvoiceDate,DueDate,Total,InventoryItemCode,Description,Quantity,UnitAmount,Discount,AccountCode,TaxType,TaxAmount,TrackingName1,TrackingOption1,TrackingName2,TrackingOption2,Currency,BrandingTheme';

function escapeCsvCell(val) {
  if (val == null || val === '') return '';
  const s = String(val);
  if (s.includes(',') || s.includes('"') || s.includes('\n')) return `"${s.replace(/"/g, '""')}"`;
  return s;
}

/** Xero 金額欄固定小數點後 2 位 */
function formatXeroMoney(val) {
  const n = Number(val);
  if (val == null || Number.isNaN(n)) return '0.00';
  return n.toFixed(2);
}

function resolveXeroDueDate(inv) {
  // 新：paymentEntries 可多筆，Xero DueDate 取最後一個（以日期最大者為準）
  const entries = Array.isArray(inv?.paymentEntries) ? inv.paymentEntries : [];
  const dates = entries
    .map((e) => e?.paymentDueDate)
    .filter(Boolean)
    .map((d) => dayjs(d))
    .filter((d) => d.isValid());

  if (dates.length) {
    const last = dates.sort((a, b) => a.valueOf() - b.valueOf())[dates.length - 1];
    return last.format('YYYY-MM-DD');
  }

  // 舊欄位相容
  return inv?.paymentDueDate ? dayjs(inv.paymentDueDate).format('YYYY-MM-DD') : '';
}

/** 發票次序：SMI → SP → WSE，其餘排後；同類型單號由大到小 */
const INVOICE_PREFIX_RANK = { SMI: 0, SP: 1, WSE: 2 };

function parseInvoiceNumberForSort(number) {
  const raw = String(number ?? '').trim();
  const m = raw.match(/^([0-9]+)(.*)$/);
  if (!m) {
    return { num: 0, suffix: raw.toLowerCase() };
  }
  return {
    num: parseInt(m[1], 10) || 0,
    suffix: (m[2] || '').toLowerCase(),
  };
}

function compareInvoiceForXeroExport(a, b) {
  const rankA = INVOICE_PREFIX_RANK[a?.numberPrefix] ?? 99;
  const rankB = INVOICE_PREFIX_RANK[b?.numberPrefix] ?? 99;
  if (rankA !== rankB) return rankA - rankB;

  const na = parseInvoiceNumberForSort(a?.number);
  const nb = parseInvoiceNumberForSort(b?.number);
  if (nb.num !== na.num) return nb.num - na.num;
  if (nb.suffix !== na.suffix) return nb.suffix.localeCompare(na.suffix);
  return String(b?.number || '').localeCompare(String(a?.number || ''), undefined, {
    numeric: true,
    sensitivity: 'base',
  });
}

export default function XeroExport() {
  const [dateRange, setDateRange] = useState([dayjs().startOf('month'), dayjs().endOf('month')]);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [downloadLoading, setDownloadLoading] = useState(false);
  const [previewRows, setPreviewRows] = useState([]);
  const [csvContent, setCsvContent] = useState('');
  const [csvFilename, setCsvFilename] = useState('');

  const resolveInvoiceTotal = (inv) => {
    if (inv.total != null && !Number.isNaN(Number(inv.total))) {
      return Number(inv.total);
    }
    const items = inv.items || [];
    return items.reduce((sum, item) => {
      const line =
        item.total != null
          ? Number(item.total)
          : (item.price != null && item.quantity != null
              ? Number(item.price) * Number(item.quantity)
              : 0);
      return sum + (Number.isFinite(line) ? line : 0);
    }, 0);
  };

  /** 工程／專案地址：優先發票 address，否則用關聯 Project.address */
  const resolveProjectAddress = (inv) => {
    const fromInvoice = inv.address != null ? String(inv.address).trim() : '';
    if (fromInvoice !== '') return fromInvoice;
    const fromProject = inv.project && typeof inv.project === 'object' ? inv.project.address : '';
    return fromProject != null ? String(fromProject).trim() : '';
  };

  const buildPreviewAndCsv = (invoices, dateFrom, dateTo) => {
    const branchByInvoiceType = { SMI: 'Supermax', WSE: 'Wing Shun', SP: 'supermax' };

    const rows = [XERO_CSV_HEADER];
    const outPreviewRows = [];
    let rowIndex = 0;

    const sortedInvoices = [...(invoices || [])].sort(compareInvoiceForXeroExport);

    for (const inv of sortedInvoices) {
      const client = inv.client || (inv.clients && inv.clients[0]);
      const contactName = client?.name || '';
      const accountCode = getAccountCodeByServiceType(inv.type) || '';
      const invoiceNumber = `${inv.numberPrefix || 'SMI'}-${inv.number}`;
      const invoiceDate = inv.date ? dayjs(inv.date).format('YYYY-MM-DD') : '';
      const dueDate = resolveXeroDueDate(inv);

      const trackingOption1 = branchByInvoiceType[inv.numberPrefix] || '';
      const description = resolveProjectAddress(inv);
      const quantity = 1;
      const isCancelled =
        String(inv.status || '').toLowerCase() === 'cancelled' ||
        String(inv.status || '').toLowerCase() === 'cancel';
      const unitAmount = isCancelled
        ? 0
        : Number(Number(resolveInvoiceTotal(inv)).toFixed(2));

      rows.push(
        [
          escapeCsvCell(contactName),
          '', // EmailAddress
          '', '', '', '', '', '', '', '', // PO address
          escapeCsvCell(invoiceNumber),
          '', // Reference
          escapeCsvCell(invoiceDate),
          escapeCsvCell(dueDate),
          '', // Total
          '', // InventoryItemCode
          escapeCsvCell(description),
          escapeCsvCell(quantity),
          escapeCsvCell(formatXeroMoney(unitAmount)),
          '', // Discount
          escapeCsvCell(accountCode),
          'Tax Exempt (0%)', // TaxType
          '', // TaxAmount
          'branch', // TrackingName1
          escapeCsvCell(trackingOption1), // TrackingOption1
          '', '', // TrackingName2, TrackingOption2
          'HKD', // Currency
          '', // BrandingTheme
        ].join(',')
      );

      outPreviewRows.push({
        key: inv._id ? String(inv._id) : `row-${rowIndex}`,
        invoiceId: inv._id,
        contactName,
        invoiceNumber,
        invoiceDate,
        dueDate,
        accountCode,
        description,
        quantity,
        unitAmount,
        taxType: 'Tax Exempt (0%)',
      });
      rowIndex += 1;
    }

    const csv = rows.join('\n');
    return {
      csv,
      filename: `xero_export_${dateFrom}_${dateTo}.csv`,
      previewRows: outPreviewRows,
    };
  };

  const handlePreview = async () => {
    if (!dateRange || dateRange.length !== 2) {
      message.warning('請選擇日期範圍');
      return;
    }
    const dateFrom = dateRange[0].format('YYYY-MM-DD');
    const dateTo = dateRange[1].format('YYYY-MM-DD');
    setPreviewLoading(true);
    try {
      const data = await request.get({
        entity: 'invoice/export-xero',
        params: { dateFrom, dateTo },
      });
      const invoices = data?.result || [];
      if (invoices.length === 0) {
        message.info('該日期範圍內沒有發票');
        setPreviewRows([]);
        setCsvContent('');
        setCsvFilename('');
        return;
      }
      const { csv, filename, previewRows: outPreviewRows } = buildPreviewAndCsv(invoices, dateFrom, dateTo);
      setCsvContent(csv);
      setCsvFilename(filename);
      setPreviewRows(outPreviewRows);

      message.success(`已列出 ${outPreviewRows.length} 張發票（待你下載 CSV）`);
    } catch (err) {
      message.error(err?.message || '滙出失敗');
    } finally {
      setPreviewLoading(false);
    }
  };

  const handleDownload = async () => {
    if (!csvContent) {
      message.warning('請先列出資料');
      return;
    }
    setDownloadLoading(true);
    try {
      const blob = new Blob(['\uFEFF' + csvContent], { type: 'text/csv;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = csvFilename || 'xero_export.csv';
      a.click();
      URL.revokeObjectURL(url);
      message.success('CSV 下載已開始');
    } catch (err) {
      message.error(err?.message || 'CSV 下載失敗');
    } finally {
      setDownloadLoading(false);
    }
  };

  const columns = [
    { title: 'ContactName', dataIndex: 'contactName', key: 'contactName', width: 140 },
    {
      title: 'InvoiceNumber',
      dataIndex: 'invoiceNumber',
      key: 'invoiceNumber',
      width: 150,
      render: (text, record) =>
        record.invoiceId ? (
          <Link to={`/invoice/read/${record.invoiceId}`} onClick={(e) => e.stopPropagation()}>
            {text}
          </Link>
        ) : (
          text
        ),
    },
    { title: 'InvoiceDate', dataIndex: 'invoiceDate', key: 'invoiceDate', width: 110 },
    { title: 'DueDate', dataIndex: 'dueDate', key: 'dueDate', width: 110 },
    { title: 'AccountCode', dataIndex: 'accountCode', key: 'accountCode', width: 110 },
    { title: 'Description', dataIndex: 'description', key: 'description', ellipsis: true, width: 220 },
    { title: 'Quantity', dataIndex: 'quantity', key: 'quantity', width: 90 },
    { title: 'UnitAmount', dataIndex: 'unitAmount', key: 'unitAmount', width: 110 },
  ];

  return (
    <div style={{ padding: 24 }}>
      <Card title="Xero 發票滙出" style={{ maxWidth: 1100 }}>
        <Space direction="vertical" size="middle" style={{ width: '100%' }}>
          <div>
            <label style={{ display: 'block', marginBottom: 8 }}>選擇日期範圍（依發票日期）</label>
            <RangePicker
              value={dateRange}
              onChange={(dates) => {
                setDateRange(dates || []);
                setPreviewRows([]);
                setCsvContent('');
                setCsvFilename('');
              }}
              format="YYYY-MM-DD"
              style={{ width: '100%' }}
            />
          </div>
        </Space>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: 16 }}>
          <Button type="primary" icon={<DownloadOutlined />} onClick={handlePreview} loading={previewLoading}>
            列出資料
          </Button>
          {previewRows.length > 0 && (
            <Button
              type="primary"
              icon={<DownloadOutlined />}
              onClick={handleDownload}
              loading={downloadLoading}
            >
              下載 CSV
            </Button>
          )}
        </div>
        <p style={{ marginTop: 16, color: '#666', fontSize: 12 }}>
          每張發票一列：Description 為專案／工程地址（優先發票 address，否則 Project.address）；Quantity=1；UnitAmount
          為該張發票總額（status=cancelled 則為 0）。排序：<strong>SMI → SP → WSE</strong>，同類型單號<strong>由大到小</strong>。
        </p>

        {previewRows.length > 0 && (
          <>
            <div style={{ marginTop: 16 }}>
              <Table
                size="small"
                rowKey="key"
                columns={columns}
                dataSource={previewRows}
                pagination={{
                  showSizeChanger: true,
                  pageSizeOptions: ['10', '20', '50', '100'],
                  defaultPageSize: 10,
                }}
              />
            </div>
          </>
        )}
      </Card>
    </div>
  );
}
