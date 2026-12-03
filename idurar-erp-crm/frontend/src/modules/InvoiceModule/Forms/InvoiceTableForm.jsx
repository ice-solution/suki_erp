import { useState, useEffect, useRef } from 'react';
import dayjs from 'dayjs';
import { Form, Input, InputNumber, Button, Select, Divider, Row, Col, Switch, Table, AutoComplete, Modal, message, Space } from 'antd';

import { PlusOutlined, DeleteOutlined, LinkOutlined, EditOutlined } from '@ant-design/icons';
import axios from 'axios';
import { useNavigate } from 'react-router-dom';

import { DatePicker } from 'antd';

import AutoCompleteAsync from '@/components/AutoCompleteAsync';
import MoneyInputFormItem from '@/components/MoneyInputFormItem';
import { selectLastNumberSettings, selectItemUnitOptions } from '@/redux/settings/selectors';
import { useDate, useMoney } from '@/settings';
import useLanguage from '@/locale/useLanguage';

import calculate from '@/utils/calculate';
import { computeInvoiceTotals } from '@/utils/invoiceTotals';
import { SERVICE_TYPE_OPTIONS } from '@/utils/serviceTypeAccountCode';
import { useSelector } from 'react-redux';
import { request } from '@/request';
import ContactPersonAutoComplete from '@/components/ContactPersonAutoComplete';
import FollowUpBySelect from '@/components/FollowUpBySelect';
import {
  DiscountAmountPdfCheckboxCol,
  DiscountPercentPdfCheckboxCol,
  discountPdfFieldsFromRecord,
} from '@/components/DiscountPdfCheckbox';
import { getSuggestedNextInvoiceNumber } from '@/utils/lastNumberSettings';
import SuggestedNextNumberButton from '@/components/SuggestedNextNumberButton';
import { renderMultilineText } from '@/utils/renderMultilineText';

export default function InvoiceTableForm({ subTotal = 0, current = null }) {
  const lastNumberSettings = useSelector(selectLastNumberSettings);

  if (lastNumberSettings?.last_smi_number === undefined) {
    return <></>;
  }

  return <LoadInvoiceTableForm subTotal={subTotal} current={current} />;
}

const INVOICE_NUMBER_PREFIXES = ['SMI', 'WSE', 'SP'];

/** 發票付款條款（已廢除「一／二／三個月」，舊資料載入時會對應為 30／60／90 日） */
const PAYMENT_TERMS_SELECT_OPTIONS = [
  { value: '30日', label: '30日' },
  { value: '60日', label: '60日' },
  { value: '90日', label: '90日' },
  { value: '自訂', label: '自訂' },
  { value: '即時付款', label: '即時付款' },
];

function normalizeSelectOptions(list, { valueKey = 'value', labelKey = 'label' } = {}) {
  const seen = new Set();
  return (list || [])
    .map((item) => {
      const value = item?.[valueKey];
      if (value == null || value === '') return null;
      const key = String(value);
      if (seen.has(key)) return null;
      seen.add(key);
      return {
        key,
        value: key,
        label: item?.[labelKey] || key,
      };
    })
    .filter(Boolean);
}

function normalizeClientIds(values) {
  if (!Array.isArray(values)) return [];
  return values
    .map((c) => (c && typeof c === 'object' ? c._id : c))
    .filter((id) => id != null && id !== '')
    .map(String);
}

function normalizeLegacyInvoicePaymentTerms(terms) {
  const t = terms == null || terms === '' ? '30日' : String(terms);
  if (t === '一個月') return '30日';
  if (t === '兩個月') return '60日';
  if (t === '三個月') return '90日';
  return t;
}

/** B 模式：統一為「轉出後單價」令 qty×price=total；原單價放 originalUnitPrice 供 PDF */
function normalizeBModeInvoiceItem(item) {
  if (!item) return item;
  const pct =
    item.lineProjectPercentage != null && item.lineProjectPercentage !== ''
      ? Number(item.lineProjectPercentage)
      : null;
  if (pct == null || !Number.isFinite(pct) || pct <= 0) return item;

  const qty = Number(item.quantity);
  const price = Number(item.price);
  const total = Number(item.total);
  const safeQty = qty > 0 ? qty : 1;
  if (!Number.isFinite(price) || !Number.isFinite(total)) return item;

  // 已有原單價且 price 已是轉出後單價
  if (item.originalUnitPrice != null && item.originalUnitPrice !== '') {
    return item;
  }

  // 舊資料：price 仍是報價原單價（qty×price×pct/100 ≈ total）
  if (Math.abs(price * safeQty * (pct / 100) - total) < 0.05) {
    return {
      ...item,
      originalUnitPrice: price,
      price: Number((total / safeQty).toFixed(2)),
      lineProjectPercentage: pct,
    };
  }

  // price 已是轉出後單價：補原單價
  if (Math.abs(price * safeQty - total) < 0.05) {
    return {
      ...item,
      originalUnitPrice: Number(((total * 100) / (pct * safeQty)).toFixed(2)),
      lineProjectPercentage: pct,
    };
  }

  return item;
}

function LoadInvoiceTableForm({ subTotal: propSubTotal = 0, current = null }) {
  const translate = useLanguage();
  const { dateFormat } = useDate();
  const { moneyFormatter, currency_symbol, currency_position, cent_precision } = useMoney();
  const lastNumberSettings = useSelector(selectLastNumberSettings);
  const itemUnitOptions = useSelector(selectItemUnitOptions);
  const [lastNumber, setLastNumber] = useState(() =>
    getSuggestedNextInvoiceNumber(lastNumberSettings, 'SMI')
  );
  const navigate = useNavigate();

  const [subTotal, setSubTotal] = useState(0);
  const [total, setTotal] = useState(0);
  const [discount, setDiscount] = useState(0);
  const [currentYear, setCurrentYear] = useState(() => new Date().getFullYear());
  const [selectedType, setSelectedType] = useState('服務');
  
  // Item form states
  const [items, setItems] = useState([]);
  const [editingItemKey, setEditingItemKey] = useState(null);
  const [currentItem, setCurrentItem] = useState({
    sourceItemNumber: '',
    itemName: '',
    description: '',
    quantity: 1,
    unit: 'JOB',
    price: 0,
    total: 0,
    sourceItemIndex: undefined,
    lineProjectPercentage: undefined,
    originalUnitPrice: undefined,
  });
  const [sourceItemCatalog, setSourceItemCatalog] = useState(null);
  const [sourceItemMessage, setSourceItemMessage] = useState('');
  const [sourceItemMessageType, setSourceItemMessageType] = useState('info');
  const [projectItems, setProjectItems] = useState([]);
  const [clients, setClients] = useState([]);
  const [clientRecords, setClientRecords] = useState([]);
  const [suppliers, setSuppliers] = useState([]);
  const [loading, setLoading] = useState(false);
  
  const form = Form.useFormInstance();
  const watchedClients = Form.useWatch('clients', form) || [];
  const quoteTypeValue = Form.useWatch('numberPrefix', form);
  const numberValue = Form.useWatch('number', form);
  const [quoteOptions, setQuoteOptions] = useState([]);
  const [quoteSearchLoading, setQuoteSearchLoading] = useState(false);
  /** 輸入 Discount Amount 期間唔用折扣% 反寫金額，避免 InputNumber 跳小數 */
  const discountAmountEditingRef = useRef(false);
  /** 最後改嘅係金額定 %：amount 時保留你打嘅金額，唔再用 % 反算覆蓋 */
  const discountSourceRef = useRef('percent');

  const invoiceNumberPrefixInitial =
    current?.numberPrefix && INVOICE_NUMBER_PREFIXES.includes(current.numberPrefix)
      ? current.numberPrefix
      : 'SMI';

  useEffect(() => {
    if (!current?._id) return;
    const rawClients = form.getFieldValue('clients');
    if (Array.isArray(rawClients) && rawClients.some((c) => c && typeof c === 'object')) {
      form.setFieldValue('clients', normalizeClientIds(rawClients));
    }
    const supplier = form.getFieldValue('supplier');
    if (supplier && typeof supplier === 'object') {
      form.setFieldValue('supplier', supplier._id);
    }
  }, [current?._id, form]);

  useEffect(() => {
    if (current?._id) return;
    const prefix = quoteTypeValue || 'SMI';
    const next = getSuggestedNextInvoiceNumber(lastNumberSettings, prefix);
    setLastNumber(next);
    form.setFieldsValue({ number: String(next) });
  }, [quoteTypeValue, lastNumberSettings, current?._id, form]);

  // 發票日 + 付款條款 → 到期日（自訂：不計算，由用戶手選）
  const getPaymentDueDate = (dateVal, terms) => {
    if (!dateVal || terms === '自訂') return null;
    const d = dayjs.isDayjs(dateVal) ? dateVal : dayjs(dateVal);
    if (!d.isValid()) return null;
    if (terms === '30日') return d.add(30, 'day');
    if (terms === '60日') return d.add(60, 'day');
    if (terms === '90日') return d.add(90, 'day');
    if (terms === '即時付款') return d.endOf('month');
    return null;
  };

  const syncPaymentDueDatesFromDateAndTerms = () => {
    const dateVal = form.getFieldValue('date');
    const entries = form.getFieldValue('paymentEntries') || [];
    entries.forEach((_, idx) => {
      const terms = form.getFieldValue(['paymentEntries', idx, 'paymentTerms']);
      if (terms === '自訂') return;
      const due = getPaymentDueDate(dateVal, terms);
      if (due) {
        form.setFieldValue(['paymentEntries', idx, 'paymentDueDate'], due);
      }
    });
  };

  const onDateChange = () => {
    syncPaymentDueDatesFromDateAndTerms();
  };

  const buildAutoPaymentEntryRow = (credit) => {
    const dateVal = form.getFieldValue('date');
    const firstEntry = (form.getFieldValue('paymentEntries') || [])[0];
    const terms = firstEntry?.paymentTerms || '30日';
    const due =
      firstEntry?.paymentDueDate != null
        ? toDayjsOrNull(firstEntry.paymentDueDate)
        : getPaymentDueDate(dateVal, terms);
    return {
      paymentStatus: 'paid',
      paymentDueDate: due,
      paymentTerms: terms,
      credit: Number(Number(credit).toFixed(cent_precision ?? 2)),
      paidDate: dayjs(),
    };
  };

  const applyRemainingPaymentOnFullPaid = () => {
    const invoiceTotal = Number(total) || 0;
    if (invoiceTotal <= 0) {
      message.warning('發票總額為 0，無需填寫付款');
      return;
    }

    const entries = [...(form.getFieldValue('paymentEntries') || [])];
    const paidSum = entries.reduce((sum, row) => {
      const v = row?.credit != null && row.credit !== '' ? Number(row.credit) : 0;
      return calculate.add(sum, Math.max(0, Number.isFinite(v) ? v : 0));
    }, 0);

    const remaining = Number.parseFloat(
      Number(calculate.sub(invoiceTotal, paidSum)).toFixed(cent_precision ?? 2)
    );
    if (remaining <= 0) return;

    const emptyIdx = entries.findIndex(
      (row) => row?.credit == null || row.credit === '' || Number(row.credit) === 0
    );

    if (emptyIdx >= 0) {
      const next = entries.map((row, idx) => {
        if (idx !== emptyIdx) return row;
        return {
          ...row,
          credit: remaining,
          paidDate: row.paidDate ? toDayjsOrNull(row.paidDate) : dayjs(),
          paymentStatus: 'paid',
        };
      });
      form.setFieldsValue({ paymentEntries: next });
    } else {
      form.setFieldsValue({
        paymentEntries: [...entries, buildAutoPaymentEntryRow(remaining)],
      });
    }
  };

  const handleFullPaidChange = (checked) => {
    form.setFieldsValue({ fullPaid: checked });
    if (checked) applyRemainingPaymentOnFullPaid();
  };

  // 新增發票時依預設 date + 第一筆 paymentTerms 自動帶出 Payment due date
  useEffect(() => {
    if (current) return;
    const timer = setTimeout(() => {
      const d = form.getFieldValue('date');
      const pe = form.getFieldValue('paymentEntries');
      const t = pe?.[0]?.paymentTerms || '30日';
      if (d && t && t !== '自訂') {
        const due = getPaymentDueDate(d, t);
        if (due) form.setFieldValue(['paymentEntries', 0, 'paymentDueDate'], due);
      }
    }, 100);
    return () => clearTimeout(timer);
  }, [current]);

  const buildPaymentEntriesFromLegacy = (src) => {
    if (!src) return [];
    return [
      {
        paymentStatus: src.paymentStatus || 'unpaid',
        paymentDueDate: src.paymentDueDate ? dayjs(src.paymentDueDate) : null,
        paymentTerms: normalizeLegacyInvoicePaymentTerms(src.paymentTerms || '30日'),
        credit: src.credit != null ? src.credit : 0,
        paidDate: src.paidDate ? dayjs(src.paidDate) : null,
      },
    ];
  };

  const toDayjsOrNull = (v) => {
    if (!v) return null;
    if (dayjs.isDayjs(v)) return v;
    const d = dayjs(v);
    return d.isValid() ? d : null;
  };

  // 注意：invoiceNumber 字段是用來搜索和選擇 Quote 的，不是 Invoice 自己的編號
  // Invoice 自己的編號會從 Quote Type + Number 自動生成（在後端處理）

  // 搜索 Quote Number（從 Quote 中搜索）
  const searchQuoteNumbers = async (searchText) => {
    if (!searchText || searchText.length < 1) {
      setQuoteOptions([]);
      return;
    }

    setQuoteSearchLoading(true);
    try {
      // 從 Quote 中搜索
      const response = await request.search({
        entity: 'quote',
        options: { q: searchText, fields: 'numberPrefix,number' }
      });

      const options = (response?.result || [])
        .map(quote => {
          // 使用 Quote Type + number 格式
          if (quote.numberPrefix && quote.number) {
            const quoteNumber = `${quote.numberPrefix}-${quote.number}`;
            return { value: quoteNumber, label: quoteNumber };
          }
          // 向後兼容：如果沒有 numberPrefix 和 number，使用 invoiceNumber
          if (quote.invoiceNumber) {
            return { value: quote.invoiceNumber, label: quote.invoiceNumber };
          }
          return null;
        })
        .filter(opt => opt !== null);

      setQuoteOptions(options);
    } catch (error) {
      console.error('搜索 Quote Number 失敗:', error);
      setQuoteOptions([]);
    } finally {
      setQuoteSearchLoading(false);
    }
  };
  
  const handleDiscountChange = (value) => {
    discountAmountEditingRef.current = false;
    discountSourceRef.current = 'percent';
    const v = value == null || value === '' ? 0 : Number(value);
    setDiscount(v);
    form.setFieldValue('discount', v);
  };

  /** 輸入中：只寫入金額、更新總計預覽；失焦先回推折扣% 並四捨五入 */
  const handleDiscountAmountChange = (value) => {
    discountAmountEditingRef.current = true;
    discountSourceRef.current = 'amount';
    if (value == null || value === '') {
      form.setFieldValue('discountTotal', null);
      const split = computeInvoiceTotals({
        subTotal,
        discount: 0,
      }).splitSubTotal;
      setTotal(Number.parseFloat(Number(split).toFixed(cent_precision ?? 2)));
      return;
    }
    form.setFieldValue('discountTotal', value);
    const split = computeInvoiceTotals({
      subTotal,
      discount: 0,
    }).splitSubTotal;
    const amount = Math.min(Math.max(0, Number(value) || 0), split > 0 ? split : Number.POSITIVE_INFINITY);
    setTotal(Number.parseFloat(Number(calculate.sub(split, amount)).toFixed(cent_precision ?? 2)));
  };

  const handleDiscountAmountBlur = () => {
    const raw = form.getFieldValue('discountTotal');
    const num = raw == null || raw === '' ? 0 : Number(raw);
    const splitSubTotal = Number(subTotal) || 0;
    const cap = splitSubTotal > 0 ? Math.min(Math.max(0, num), splitSubTotal) : Math.max(0, num);
    const amountRounded = Number(cap.toFixed(cent_precision ?? 2));
    // 用金額反推 %（高精度），但之後以金額為準，避免 %→金額 出現 30000.02
    const discPct = splitSubTotal > 0 ? (amountRounded / splitSubTotal) * 100 : 0;
    const pctRounded = Number(discPct.toFixed(10));
    discountSourceRef.current = 'amount';
    setDiscount(pctRounded);
    form.setFieldsValue({
      discount: pctRounded,
      discountTotal: amountRounded,
    });
    setTotal(
      Number.parseFloat(Number(calculate.sub(splitSubTotal, amountRounded)).toFixed(cent_precision ?? 2))
    );
    discountAmountEditingRef.current = false;
  };

  // 檢查 Quote Number 是否對應現有項目
  const checkExistingProject = async (invoiceNumber) => {
    if (!invoiceNumber || invoiceNumber.trim() === '') return;
    
    try {
      const result = await request.checkProject({ invoiceNumber: invoiceNumber.trim() });
      if (result.success && result.result) {
        const project = result.result;
        Modal.confirm({
          title: '發現相同 Quote Number 的項目',
          content: (
            <div>
              <p>發現已存在相同 Quote Number 的項目：</p>
              <ul>
                <li><strong>Quote Number:</strong> {project.invoiceNumber}</li>
                <li><strong>P.O Number:</strong> {project.poNumber || '未設定'}</li>
                <li><strong>描述:</strong> {project.description || '無描述'}</li>
                <li><strong>狀態:</strong> {project.status}</li>
                <li><strong>成本承擔方:</strong> {project.costBy}</li>
              </ul>
              <p>是否要在創建Invoice後自動關聯到此項目？</p>
            </div>
          ),
          okText: '是，保存後關聯',
          cancelText: '否，僅保存',
          icon: <LinkOutlined />,
          onOk: () => {
            message.info('保存後將自動關聯到項目');
            form.setFieldsValue({ shouldLinkToProject: project._id });
          },
          onCancel: () => {
            message.info('將僅創建Invoice，不關聯到項目');
          },
        });
      }
    } catch (error) {
      console.log('檢查項目時出錯:', error);
      // 靜默處理錯誤，不影響用戶體驗
    }
  };

  // 獲取工程項目列表和客戶列表
  useEffect(() => {
    fetchProjectItems();
    fetchClients();
    fetchSuppliers();
  }, []);

  const fetchClients = async () => {
    try {
      const response = await request.listAll({ entity: 'client' });
      
      const clientData = response?.result;
      if (Array.isArray(clientData)) {
        setClientRecords(clientData);
        const clientOptions = normalizeSelectOptions(
          clientData.map((client) => ({
            value: client._id,
            label: client.name,
          }))
        );
        setClients(clientOptions);
      } else {
        setClients([]);
        setClientRecords([]);
      }
    } catch (error) {
      console.error('獲取客戶列表失敗:', error);
      setClients([]);
      setClientRecords([]);
    }
  };

  const fetchSuppliers = async () => {
    try {
      const response = await request.listAll({ entity: 'supplier' });
      const data = response?.result;
      if (Array.isArray(data)) {
        setSuppliers(
          normalizeSelectOptions(
            data.map((s) => ({
              value: s._id,
              label: s.name,
            }))
          )
        );
      } else {
        setSuppliers([]);
      }
    } catch (error) {
      console.error('獲取供應商列表失敗:', error);
      setSuppliers([]);
    }
  };

  const fetchProjectItems = async () => {
    try {
      setLoading(true);
      console.log('🔍 Fetching ProjectItems from API...');
      
      // 使用真實的ProjectItem API
      const response = await request.list({ 
        entity: 'projectitem',
        options: { 
          items: 100 // 獲取更多項目
        }
      });
      
      console.log('📋 ProjectItem API response:', response);
      
      if (response.success && response.result?.items) {
        // 轉換API數據格式為組件期望的格式
        const apiProjectItems = response.result.items.map(item => ({
          item_name: item.itemName,
          price: item.price,
          description: item.description,
          category: item.category,
          unit: item.unit,
          _id: item._id
        }));
        setProjectItems(apiProjectItems);
        console.log(`✅ Loaded ${apiProjectItems.length} ProjectItems from API`);
      } else {
        console.warn('❌ ProjectItem API failed, using fallback mock data');
        // 如果API失敗，使用備用的模擬數據
        const fallbackItems = [
          { item_name: '水泥', price: 500, description: '高級水泥', category: '建材' },
          { item_name: '鋼筋', price: 800, description: '建築用鋼筋', category: '建材' },
          { item_name: '磚塊', price: 200, description: '紅磚', category: '建材' },
          { item_name: '玻璃', price: 300, description: '建築玻璃', category: '建材' },
          { item_name: '木材', price: 600, description: '建築木材', category: '建材' },
          { item_name: '油漆', price: 150, description: '內牆油漆', category: '建材' },
          { item_name: '電線', price: 100, description: '電力線材', category: '設備' },
          { item_name: '管道', price: 250, description: '水管', category: '設備' },
        ];
        setProjectItems(fallbackItems);
      }
    } catch (error) {
      console.error('❌ Error fetching ProjectItems:', error);
      // 使用備用的模擬數據
      const fallbackItems = [
        { item_name: '水泥', price: 500, description: '高級水泥', category: '建材' },
        { item_name: '鋼筋', price: 800, description: '建築用鋼筋', category: '建材' },
        { item_name: '磚塊', price: 200, description: '紅磚', category: '建材' },
        { item_name: '玻璃', price: 300, description: '建築玻璃', category: '建材' },
        { item_name: '木材', price: 600, description: '建築木材', category: '建材' },
        { item_name: '油漆', price: 150, description: '內牆油漆', category: '建材' },
        { item_name: '電線', price: 100, description: '電力線材', category: '設備' },
        { item_name: '管道', price: 250, description: '水管', category: '設備' },
      ];
      setProjectItems(fallbackItems);
    } finally {
      setLoading(false);
    }
  };

  // 單獨處理current客戶數據，確保客戶選項正確顯示
  useEffect(() => {
    if (current) {
      const { 
        clients: currentClients = [], 
      } = current;
      
      // 處理客戶數據（新舊格式兼容）
      let clientsToAdd = [];
      
      if (currentClients && Array.isArray(currentClients) && currentClients.length > 0) {
        // 新格式：clients數組
        currentClients.forEach(client => {
          if (client && client._id && client.name) {
            clientsToAdd.push({
              value: client._id,
              label: client.name
            });
          }
        });
      } else if (current.client) {
        // 舊格式：單個client字段
        if (current.client && current.client._id && current.client.name) {
          clientsToAdd.push({
            value: current.client._id,
            label: current.client.name
          });
        }
      }
      
      // 如果有需要添加的客戶選項，合併到現有選項中
      if (clientsToAdd.length > 0) {
        setClients((prevClients) =>
          normalizeSelectOptions([...prevClients, ...clientsToAdd])
        );
      }

      if (current.supplier?._id) {
        const supplierOption = {
          value: current.supplier._id,
          label: current.supplier.name || String(current.supplier._id),
        };
        setSuppliers((prev) => normalizeSelectOptions([...prev, supplierOption]));
      }
    }
  }, [current]);

  // 延遲設置表單值，確保clients選項已經載入
  useEffect(() => {
    if (current && clients.length > 0) {
      const { 
        discount = 0, 
        year, 
        number, 
        type = '服務',
        items: currentItems = [], 
        clients: currentClients = [], 
        subTotal: currentSubTotal = 0,
        shipType,
        subcontractorCount,
        costPrice 
      } = current;
      
      setCurrentYear(year);
      setLastNumber(number);
      setSelectedType(type);
      setDiscount(discount != null && discount !== '' ? Number(discount) : 0);
      
      // 先依 orderFromQuoteLines 位置寫入 sourceItemIndex（再排序顯示），刪改時可退回報價餘額
      const orderLines = Array.isArray(current.orderFromQuoteLines)
        ? current.orderFromQuoteLines
        : [];
      const itemsWithSource = currentItems.map((item, index) => {
        const sourceItemIndex =
          item.sourceItemIndex != null && item.sourceItemIndex !== ''
            ? Number(item.sourceItemIndex)
            : orderLines[index]?.itemIndex != null
              ? Number(orderLines[index].itemIndex)
              : undefined;
        let lineProjectPercentage =
          item.lineProjectPercentage != null && item.lineProjectPercentage !== ''
            ? Number(item.lineProjectPercentage)
            : undefined;
        if (
          (lineProjectPercentage == null || Number.isNaN(lineProjectPercentage)) &&
          sourceItemIndex != null
        ) {
          const matched = orderLines.find((l) => Number(l.itemIndex) === Number(sourceItemIndex));
          if (matched?.percentage != null && matched.percentage !== '') {
            lineProjectPercentage = Number(matched.percentage);
          }
        }
        return normalizeBModeInvoiceItem({
          ...item,
          sourceItemIndex,
          lineProjectPercentage,
        });
      });

      // 按 itemName 中的數字排序
      const sortedItems = [...itemsWithSource].sort((a, b) => {
        const getNumber = (str) => {
          if (!str) return 0;
          const match = str.toString().match(/\d+/);
          return match ? parseInt(match[0], 10) : 0;
        };
        const numA = getNumber(a.itemName);
        const numB = getNumber(b.itemName);
        if (numA !== numB) {
          return numA - numB;
        }
        // 如果數字相同，按字符串排序
        return (a.itemName || '').localeCompare(b.itemName || '');
      });
      
      // 確保每個 item 都有一個穩定的唯一 key
      setItems(sortedItems.map((item, index) => ({ 
        ...item, 
        key: item.key || item._id || `item-${index}-${Date.now()}` 
      })));
      
      // 計算subTotal（允許負數影響總額；B 模式 price 已是轉出後單價）
      let calculatedSubTotal = 0;
      if (sortedItems && sortedItems.length > 0) {
        sortedItems.forEach((item) => {
          if (item && item.quantity != null && item.price !== undefined && item.price !== null) {
            let itemTotal = calculate.multiply(item.quantity, item.price);
            calculatedSubTotal = calculate.add(calculatedSubTotal, itemTotal);
          }
        });
      }
      setSubTotal(calculatedSubTotal || currentSubTotal);
      
      // 處理客戶數據（新舊格式兼容）
      let clientIds = [];
      
      if (currentClients && Array.isArray(currentClients) && currentClients.length > 0) {
        clientIds = normalizeClientIds(currentClients);
      } else if (current.client) {
        clientIds = normalizeClientIds([current.client]);
      }
      
      const supplierId = current.supplier?._id || current.supplier || undefined;
      // 使用setTimeout確保在下一個事件循環中設置表單值
      setTimeout(() => {
        const paymentEntries =
          current.paymentEntries && Array.isArray(current.paymentEntries) && current.paymentEntries.length
            ? current.paymentEntries.map((p) => ({
                ...p,
                paymentDueDate: p?.paymentDueDate ? dayjs(p.paymentDueDate) : null,
                paidDate: p?.paidDate ? dayjs(p.paidDate) : null,
                paymentTerms: normalizeLegacyInvoicePaymentTerms(p?.paymentTerms || '30日'),
              }))
            : buildPaymentEntriesFromLegacy(current);

        form.setFieldsValue({ 
          items: currentItems,
          clients: clientIds,
          supplier: supplierId,
          type: type,
          shipType: shipType,
          subcontractorCount: subcontractorCount,
          costPrice: costPrice,
          paymentEntries: paymentEntries.length ? paymentEntries : undefined,
          projectPercentageLabel: current.projectPercentageLabel || '專案佔比 (%)',
          projectPercentage:
            current.projectPercentage != null && current.projectPercentage !== ''
              ? current.projectPercentage
              : 100,
          fullPaid: current.fullPaid === true,
          discount: discount != null && discount !== '' ? discount : 0,
          discountTotal:
            current.discountTotal != null && current.discountTotal !== ''
              ? Number(Number(current.discountTotal).toFixed(cent_precision ?? 2))
              : undefined,
          ...discountPdfFieldsFromRecord(current),
        });
      }, 100);
    }
  }, [current, form, clients]);

  useEffect(() => {
    const loadSourceItems = async () => {
      if (!current?._id) {
        setSourceItemCatalog(null);
        return;
      }
      try {
        const res = await request.get({
          entity: `invoice/source-items/${current._id}`,
        });
        if (res?.success) {
          setSourceItemCatalog(res.result || null);
        } else {
          setSourceItemCatalog(null);
        }
      } catch (error) {
        console.error('取得發票來源報價項目失敗:', error);
        setSourceItemCatalog(null);
      }
    };
    void loadSourceItems();
  }, [current?._id]);

  // 計算subTotal當items改變時（允許負數影響總額；B 模式 price 已是轉出後單價）
  useEffect(() => {
    let newSubTotal = 0;
    if (items && items.length > 0) {
      items.forEach((item) => {
        if (item && item.quantity != null && item.price !== undefined && item.price !== null) {
          let itemTotal = calculate.multiply(item.quantity, item.price);
          newSubTotal = calculate.add(newSubTotal, itemTotal);
        }
      });
    }
    setSubTotal(newSubTotal);
    
    // 同步更新表單的items字段
    form.setFieldsValue({ items: items });
  }, [items, form]);

  // 依小計、折扣% 更新折扣金額與總計（整個佔比% 不乘入總額）
  useEffect(() => {
    if (discountAmountEditingRef.current) return;

    const splitSubTotal = computeInvoiceTotals({
      subTotal,
      discount: 0,
    }).splitSubTotal;

    // 以金額為準：保留你輸入嘅折扣金額，只更新總計；小計變動時封頂並回推 %
    if (discountSourceRef.current === 'amount') {
      const raw = form.getFieldValue('discountTotal');
      const num = raw == null || raw === '' ? 0 : Number(raw);
      const cap =
        splitSubTotal > 0 ? Math.min(Math.max(0, num), splitSubTotal) : Math.max(0, num);
      const amountRounded = Number(cap.toFixed(cent_precision ?? 2));
      const discPct = splitSubTotal > 0 ? (amountRounded / splitSubTotal) * 100 : 0;
      const pctRounded = Number(discPct.toFixed(10));
      if (amountRounded !== num) {
        form.setFieldValue('discountTotal', amountRounded);
      }
      if (pctRounded !== discount) {
        setDiscount(pctRounded);
        form.setFieldValue('discount', pctRounded);
      }
      setTotal(
        Number.parseFloat(Number(calculate.sub(splitSubTotal, amountRounded)).toFixed(cent_precision ?? 2))
      );
      return;
    }

    const { discountTotal: discountAmount, total: currentTotal } = computeInvoiceTotals({
      subTotal,
      discount,
    });
    const rounded = Number.parseFloat(Number(discountAmount).toFixed(cent_precision ?? 2));
    form.setFieldValue('discountTotal', rounded);
    setTotal(Number.parseFloat(Number(currentTotal).toFixed(cent_precision ?? 2)));
  }, [subTotal, discount, form, cent_precision]);

  const splitSubTotalForDiscount = computeInvoiceTotals({
    subTotal,
    discount: 0,
  }).splitSubTotal;

  // 處理項目選擇
  const handleItemSelect = (value, option) => {
    const selectedItem = projectItems.find(item => item.item_name === value);
    if (selectedItem) {
      setCurrentItem({
        ...currentItem,
        itemName: selectedItem.item_name,
        unit: selectedItem.unit || currentItem.unit,
        price: selectedItem.price || 0,
        total: calculate.multiply(currentItem.quantity, selectedItem.price || 0)
      });
    }
  };

  // 搜索工程項目
  const handleSearch = (searchText) => {
    if (!searchText) {
      return projectItems.map(item => ({
        value: item.item_name,
        label: `${item.item_name} - ${item.price ? `$${item.price}` : '無價格'}`
      }));
    }
    
    return projectItems
      .filter(item => 
        item.item_name.toLowerCase().includes(searchText.toLowerCase()) ||
        (item.description && item.description.toLowerCase().includes(searchText.toLowerCase()))
      )
      .map(item => ({
        value: item.item_name,
        label: `${item.item_name} - ${item.price ? `$${item.price}` : '無價格'}`
      }));
  };

  const sourceItemMap = new Map(
    (sourceItemCatalog?.items || []).map((row) => [Number(row.itemNo), row])
  );
  const hasSourceQuoteLink = Boolean(current?._id && sourceItemCatalog?.sourceId);
  /** 由報價／吊船報價轉出的發票：鎖定 Quote Number，避免改連結單號 */
  const isQuoteNumberLocked = Boolean(
    current?._id &&
      (current.sourceQuote ||
        current.sourceShipQuote ||
        current?.converted?.quote ||
        current?.converted?.shipQuote ||
        current?.converted?.from === 'quote' ||
        current?.converted?.from === 'shipQuote' ||
        hasSourceQuoteLink)
  );

  const getDraftReservedQtyForSourceIndex = (sourceItemIndex, excludingKey = null) =>
    (items || []).reduce((sum, item) => {
      const idx = Number(item?.sourceItemIndex);
      if (!Number.isFinite(idx) || idx !== Number(sourceItemIndex)) return sum;
      if (excludingKey != null && String(item.key) === String(excludingKey)) return sum;
      return sum + Math.max(0, Math.floor(Number(item.quantity) || 0));
    }, 0);

  const resolveSourceItemSelection = (rawValue, { silent = false } = {}) => {
    const text = String(rawValue || '').trim();
    const base = {
      ...currentItem,
      sourceItemNumber: text,
    };
    if (!text) {
      setCurrentItem({
        ...base,
        sourceItemIndex: undefined,
      });
      setSourceItemMessage('');
      setSourceItemMessageType('info');
      return;
    }
    const itemNo = Number(text);
    if (!Number.isFinite(itemNo) || itemNo <= 0) {
      setCurrentItem({
        ...base,
        sourceItemIndex: undefined,
      });
      setSourceItemMessage('找不到來源項次，會當作手動新增 item');
      setSourceItemMessageType('warning');
      return;
    }
    const row = sourceItemMap.get(itemNo);
    if (!row) {
      setCurrentItem({
        ...base,
        sourceItemIndex: undefined,
      });
      setSourceItemMessage('找不到來源項次，會當作手動新增 item');
      setSourceItemMessageType('warning');
      return;
    }
    if (!row.matchesPo) {
      setCurrentItem({
        ...base,
        sourceItemIndex: undefined,
      });
      setSourceItemMessage(`第 ${itemNo} 行存在，但不屬於 P.O. ${sourceItemCatalog?.poNumber || ''}`);
      setSourceItemMessageType('error');
      if (!silent) message.error(`第 ${itemNo} 行不屬於 P.O. ${sourceItemCatalog?.poNumber || ''}`);
      return;
    }
    setCurrentItem({
      ...base,
      itemName: row.itemName || '',
      description: row.description || '',
      unit: row.unit || base.unit || 'JOB',
      price: row.price != null ? row.price : base.price,
      total: calculate.multiply(base.quantity || 1, row.price != null ? row.price : base.price || 0),
      sourceItemIndex: row.itemIndex,
    });
    setSourceItemMessage(
      `來源 ${sourceItemCatalog?.sourceNumber || '報價單'} 第 ${itemNo} 行，可用餘額 ${row.remainingForThisDoc}`
    );
    setSourceItemMessageType(row.remainingForThisDoc > 0 ? 'success' : 'error');
    if (!silent && row.remainingForThisDoc <= 0) {
      message.error(`第 ${itemNo} 行已沒有可開票餘額`);
    }
  };

  // 更新當前項目
  const updateCurrentItem = (field, value) => {
    if (field === 'sourceItemNumber') {
      setCurrentItem({ ...currentItem, sourceItemNumber: value });
      return;
    }
    const updatedItem = { ...currentItem, [field]: value };
    
    if (field === 'quantity' || field === 'price') {
      updatedItem.total = calculate.multiply(updatedItem.quantity, updatedItem.price);
    }
    
    setCurrentItem(updatedItem);
  };

  // 編輯項目
  const editItem = (record) => {
    const itemKey = record.key;
    if (!itemKey) {
      console.error('Item key is missing:', record);
      return;
    }
    setCurrentItem({
      sourceItemNumber:
        record.sourceItemIndex !== undefined && record.sourceItemIndex !== null
          ? String(Number(record.sourceItemIndex) + 1)
          : '',
      itemName: record.itemName || '',
      description: record.description || '',
      quantity: record.quantity || 1,
      unit: record.unit || 'JOB',
      price: record.price || 0,
      total: record.total || 0,
      sourceItemIndex: record.sourceItemIndex,
      lineProjectPercentage:
        record.lineProjectPercentage != null && record.lineProjectPercentage !== ''
          ? Number(record.lineProjectPercentage)
          : undefined,
      originalUnitPrice:
        record.originalUnitPrice != null && record.originalUnitPrice !== ''
          ? Number(record.originalUnitPrice)
          : undefined,
    });
    setEditingItemKey(itemKey);
    if (record.sourceItemIndex !== undefined && record.sourceItemIndex !== null) {
      const sourceNo = Number(record.sourceItemIndex) + 1;
      const row = sourceItemMap.get(sourceNo);
      if (row?.matchesPo) {
        setSourceItemMessage(
          `來源 ${sourceItemCatalog?.sourceNumber || '報價單'} 第 ${sourceNo} 行，可用餘額 ${row.remainingForThisDoc}`
        );
        setSourceItemMessageType(row.remainingForThisDoc > 0 ? 'success' : 'error');
      }
    } else {
      setSourceItemMessage('');
      setSourceItemMessageType('info');
    }
  };

  // 添加或更新項目到列表
  const addItemToList = () => {
    // 允許正數（加數）或負數（減數），但不允許 0
    if (!currentItem.itemName || currentItem.quantity === null || currentItem.quantity === undefined || currentItem.quantity === 0) {
      return;
    }

    if (
      hasSourceQuoteLink &&
      currentItem.sourceItemIndex !== undefined &&
      currentItem.sourceItemIndex !== null
    ) {
      const sourceNo = Number(currentItem.sourceItemIndex) + 1;
      const row = sourceItemMap.get(sourceNo);
      const requestQty = Math.max(0, Math.floor(Number(currentItem.quantity) || 0));
      if (!row?.matchesPo) {
        message.error(`第 ${sourceNo} 行不屬於來源 P.O.`);
        return;
      }
      const reservedByOtherDraftRows = getDraftReservedQtyForSourceIndex(
        currentItem.sourceItemIndex,
        editingItemKey
      );
      const draftRemaining = Math.max(0, Number(row.remainingForThisDoc || 0) - reservedByOtherDraftRows);
      if (requestQty > draftRemaining) {
        message.error(
          `第 ${sourceNo} 行開票數量 ${requestQty} 超過可用餘額 ${draftRemaining}`
        );
        return;
      }
    }

    const itemTotal = calculate.multiply(currentItem.quantity, currentItem.price);
    
    let updatedItems;
    if (editingItemKey) {
      // 編輯模式：更新現有項目
      updatedItems = items.map(item => 
        item.key === editingItemKey 
          ? { ...currentItem, key: editingItemKey, total: itemTotal }
          : item
      );
      setEditingItemKey(null);
    } else {
      // 添加模式：添加新項目
      const newItem = {
        ...currentItem,
        key: Date.now(), // 用作唯一標識
        total: itemTotal
      };
      updatedItems = [...items, newItem];
    }

    setItems(updatedItems);
    form.setFieldsValue({ items: updatedItems });

    // 重置當前項目
    setCurrentItem({
      sourceItemNumber: '',
      itemName: '',
      description: '',
      quantity: 1,
      unit: 'JOB',
      price: 0,
      total: 0,
      sourceItemIndex: undefined,
      lineProjectPercentage: undefined,
      originalUnitPrice: undefined,
    });
    setSourceItemMessage('');
    setSourceItemMessageType('info');
  };

  // 移除項目
  const removeItem = (key) => {
    const updatedItems = items.filter(item => item.key !== key);
    setItems(updatedItems);
    form.setFieldsValue({ items: updatedItems });
  };

  // Table columns
  const columns = [
    {
      title: translate('Item'),
      dataIndex: 'itemName',
      key: 'itemName',
      width: '5%',
    },
    {
      title: translate('Description'),
      dataIndex: 'description',
      key: 'description',
      width: '38%',
      render: (text) => renderMultilineText(text),
    },
    {
      title: '佔比 %',
      dataIndex: 'lineProjectPercentage',
      key: 'lineProjectPercentage',
      width: '8%',
      render: (pct) =>
        pct != null && pct !== '' && Number.isFinite(Number(pct)) ? `${Number(pct)}%` : '-',
    },
    {
      title: translate('Quantity'),
      dataIndex: 'quantity',
      key: 'quantity',
      width: '10%',
    },
    {
      title: '單位',
      dataIndex: 'unit',
      key: 'unit',
      width: '8%',
      render: (unit) => unit || 'JOB',
    },
    {
      title: translate('Price'),
      dataIndex: 'price',
      key: 'price',
      width: '12%',
      render: (price) => {
        // 如果是負數價格，用紅色顯示
        if (price < 0) {
          return <span style={{ color: '#ff4d4f' }}>{moneyFormatter({ amount: price || 0 })}</span>;
        }
        return moneyFormatter({ amount: price || 0 });
      },
    },
    {
      title: translate('Total'),
      dataIndex: 'total',
      key: 'total',
      width: '12%',
      render: (total) => {
        // 如果是負數總計，用紅色顯示
        if (total < 0) {
          return <span style={{ color: '#ff4d4f' }}>{moneyFormatter({ amount: total || 0 })}</span>;
        }
        return moneyFormatter({ amount: total || 0 });
      },
    },
    {
      title: translate('Action'),
      key: 'action',
      width: '7%',
      render: (_, record) => (
        <div style={{ display: 'flex', gap: '8px' }}>
          <Button 
            type="text" 
            icon={<EditOutlined />} 
            onClick={() => editItem(record)}
            size="small"
            style={{ color: '#1890ff' }}
          />
          <Button 
            type="text" 
            danger 
            icon={<DeleteOutlined />} 
            onClick={() => removeItem(record.key)}
            size="small"
          />
        </div>
      ),
    },
  ];

  return (
    <>
      <Row gutter={[12, 0]}>
        <Col className="gutter-row" span={6}>
          <Form.Item
            name="clients"
            label={translate('Clients')}
            rules={[
              {
                required: true,
                message: 'Please select at least one client',
              },
            ]}
          >
            <Select
              mode="multiple"
              placeholder="Select clients"
              showSearch
              optionFilterProp="label"
              filterOption={(input, option) =>
                option?.label?.toLowerCase().indexOf(input.toLowerCase()) >= 0
              }
              options={clients}
              style={{ width: '100%' }}
              loading={loading}
              notFoundContent="No clients found"
            />
          </Form.Item>
        </Col>
        <Col className="gutter-row" span={6}>
          <Form.Item
            name="supplier"
            label={translate('suppliers')}
          >
            <Select
              placeholder={translate('suppliers')}
              showSearch
              allowClear
              optionFilterProp="label"
              filterOption={(input, option) =>
                option?.label?.toLowerCase().indexOf(input.toLowerCase()) >= 0
              }
              options={suppliers}
              style={{ width: '100%' }}
              loading={loading}
              notFoundContent="No suppliers found"
            />
          </Form.Item>
        </Col>
        <Col className="gutter-row" span={3}>
          <Form.Item
            label="Invoice Type"
            name="numberPrefix"
            initialValue={invoiceNumberPrefixInitial}
            rules={[
              {
                required: true,
              },
            ]}
          >
            <Select
              placeholder="選擇 Invoice Type"
              options={[
                { value: 'SMI', label: 'SMI' },
                { value: 'WSE', label: 'WSE' },
                { value: 'SP', label: 'SP' },
              ]}
            />
          </Form.Item>
        </Col>
        <Col className="gutter-row" span={4}>
          <Form.Item
            label={translate('number')}
            name="number"
            initialValue={current?._id ? undefined : lastNumber.toString()}
            rules={[
              {
                required: true,
              },
            ]}
            extra={
              current?._id ? null : (
              <span>
                按一下向伺服器查詢目前最後號碼 +1（避免其他人已上單而編號過期）。
                <SuggestedNextNumberButton
                  kind="invoice"
                  prefix={quoteTypeValue || 'SMI'}
                  onApply={(next) => {
                    setLastNumber(Number(next) || next);
                    form.setFieldsValue({ number: String(next) });
                  }}
                />
              </span>
              )
            }
          >
            <Input style={{ width: '100%' }} />
          </Form.Item>
        </Col>
        <Col className="gutter-row" span={4}>
          <Form.Item
            label={translate('year')}
            name="year"
            initialValue={currentYear}
            rules={[
              {
                required: true,
              },
            ]}
          >
            <InputNumber style={{ width: '100%' }} />
          </Form.Item>
        </Col>
        <Col className="gutter-row" span={5}>
          <FollowUpBySelect current={current} />
        </Col>
        <Col className="gutter-row" span={5}>
          <Form.Item
            label="Service Type"
            name="type"
            initialValue="服務"
            rules={[
              {
                required: true,
              },
            ]}
          >
            <Select
              onChange={(value) => setSelectedType(value)}
              options={SERVICE_TYPE_OPTIONS.map((opt) => ({
                value: opt.value,
                label: `${opt.label} (${opt.accountCode})`,
              }))}
            />
          </Form.Item>
        </Col>
      </Row>

      <Row gutter={[12, 0]}>
        <Col className="gutter-row" span={4}>
          <Form.Item
            label={translate('Status')}
            name="status"
            initialValue="sent"
          >
            <Select
              options={[
                { value: 'sent', label: translate('Sent') },
                { value: 'paid', label: translate('Paid') },
                { value: 'cancelled', label: translate('cancelled') },
              ]}
            />
          </Form.Item>
        </Col>
        <Col className="gutter-row" span={5}>
          <Form.Item
            label={translate('Date')}
            name="date"
            initialValue={dayjs()}
            rules={[
              {
                required: true,
              },
            ]}
          >
            <DatePicker style={{ width: '100%' }} format={dateFormat} onChange={onDateChange} />
          </Form.Item>
        </Col>
        <Col className="gutter-row" span={5}>
          <Form.Item label={translate('Note')} name="notes" style={{ display: selectedType === '服務' ? 'block' : 'none' }}>
            <Input.TextArea rows={1} />
          </Form.Item>
        </Col>
      </Row>

      <Row gutter={[12, 0]}>
        <Col className="gutter-row" span={24}>
          <Form.Item label="內部通訊" name="internalCommunication">
            <Input.TextArea
              rows={3}
              placeholder="內部通訊（選填）"
              autoSize={{ minRows: 2, maxRows: 10 }}
              style={{ width: '100%' }}
            />
          </Form.Item>
        </Col>
      </Row>

      <Row gutter={[12, 0]}>
        <Col className="gutter-row" span={4}>
          <Form.Item
            label={translate('Completed')}
            name="isCompleted"
            valuePropName="checked"
            initialValue={false}
          >
            <Switch />
          </Form.Item>
        </Col>
        <Col className="gutter-row" span={5}>
          <Form.Item
            label="Quote Number"
            name="invoiceNumber"
            extra={
              isQuoteNumberLocked
                ? '此發票由報價轉出，Quote Number（連結單號）不可更改'
                : undefined
            }
          >
            <AutoComplete
              placeholder="搜索 Quote Number (從 Quote 中搜索)"
              options={quoteOptions}
              onSearch={searchQuoteNumbers}
              onSelect={(value) => checkExistingProject(value)}
              onBlur={(e) => checkExistingProject(e.target.value)}
              allowClear={!isQuoteNumberLocked}
              disabled={isQuoteNumberLocked}
              notFoundContent={quoteSearchLoading ? '搜索中...' : '無匹配的 Quote Number'}
            />
          </Form.Item>
        </Col>
        <Col className="gutter-row" span={5}>
          <Form.Item label={translate('P.O Number')} name="poNumber">
            <Input placeholder="輸入P.O Number" />
          </Form.Item>
        </Col>
        <Col className="gutter-row" span={5}>
          <Form.Item label={translate('Contact Person')} name="contactPerson">
            <ContactPersonAutoComplete
              clientIds={normalizeClientIds(watchedClients)}
              clientRecords={clientRecords}
              placeholder={translate('contact_person')}
            />
          </Form.Item>
        </Col>
        <Col className="gutter-row" span={5}>
          <Form.Item
            label={translate('Subcontractor Count')}
            name="subcontractorCount"
          >
            <InputNumber 
              min={0} 
              style={{ width: '100%' }} 
              placeholder="代工數"
            />
          </Form.Item>
        </Col>
        <Col className="gutter-row" span={5}>
          <Form.Item
            label={translate('Cost Price')}
            name="costPrice"
          >
            <InputNumber 
              min={0} 
              precision={2}
              style={{ width: '100%' }} 
              addonBefore="$"
              placeholder="成本價"
            />
          </Form.Item>
        </Col>
      </Row>

      <Row gutter={[12, 0]}>
        <Col className="gutter-row" span={6} style={{ display: selectedType === '吊船' ? 'block' : 'none' }}>
          <Form.Item
            label={translate('Ship Type')}
            name="shipType"
          >
            <Select
              placeholder="選擇船舶類型"
              options={[
                { value: '續租', label: '續租' },
                { value: '租賃', label: '租賃' },
              ]}
            />
          </Form.Item>
        </Col>
        <Col className="gutter-row" span={18}>
          <Form.Item label={translate('Project Address')} name="address">
            <Input />
          </Form.Item>
        </Col>
      </Row>

      {/* Invoice特有字段 */}
      <Divider orientation="left">付款信息</Divider>
      <Form.List
        name="paymentEntries"
        initialValue={[
          { paymentStatus: 'unpaid', paymentDueDate: null, paymentTerms: '30日', credit: 0, paidDate: null },
        ]}
      >
        {(fields, { add, remove }) => (
          <>
            {fields.map((field, idx) => {
              const { key, name, ...restField } = field;
              return (
              <Row key={key} gutter={[12, 0]} align="middle">
                <Col className="gutter-row" span={4}>
                  <Form.Item
                    {...restField}
                    label={idx === 0 ? translate('Payment Status') : ' '}
                    name={[name, 'paymentStatus']}
                    initialValue="unpaid"
                  >
                    <Select
                      options={[
                        { value: 'unpaid', label: translate('Unpaid') },
                        { value: 'paid', label: translate('Paid') },
                      ]}
                    />
                  </Form.Item>
                </Col>
                <Col className="gutter-row" span={5}>
                  <Form.Item
                    {...restField}
                    label={idx === 0 ? translate('Payment Due Date') : ' '}
                    name={[name, 'paymentDueDate']}
                    getValueProps={(value) => ({ value: toDayjsOrNull(value) })}
                  >
                    <DatePicker style={{ width: '100%' }} format={dateFormat} allowClear />
                  </Form.Item>
                </Col>
                <Col className="gutter-row" span={4}>
                  <Form.Item
                    {...restField}
                    label={idx === 0 ? translate('Payment Terms') : ' '}
                    name={[name, 'paymentTerms']}
                    initialValue="30日"
                  >
                    <Select
                      options={PAYMENT_TERMS_SELECT_OPTIONS}
                      onChange={(value) => {
                        if (value === '自訂') {
                          form.setFieldValue(['paymentEntries', name, 'paymentDueDate'], null);
                          return;
                        }
                        const dateVal = form.getFieldValue('date');
                        const due = getPaymentDueDate(dateVal, value);
                        if (due) {
                          form.setFieldValue(['paymentEntries', name, 'paymentDueDate'], due);
                        }
                      }}
                    />
                  </Form.Item>
                </Col>
                <Col className="gutter-row" span={5}>
                  <Form.Item
                    {...restField}
                    label={idx === 0 ? '部份付款 (Partially paid)' : ' '}
                    name={[name, 'credit']}
                    initialValue={0}
                  >
                    <InputNumber
                      min={0}
                      precision={2}
                      style={{ width: '100%' }}
                      placeholder="0"
                    />
                  </Form.Item>
                </Col>
                <Col className="gutter-row" span={4}>
                  <Form.Item
                    {...restField}
                    label={idx === 0 ? translate('paid_date') : ' '}
                    name={[name, 'paidDate']}
                    getValueProps={(value) => ({ value: toDayjsOrNull(value) })}
                  >
                    <DatePicker style={{ width: '100%' }} format={dateFormat} placeholder={translate('paid_date')} />
                  </Form.Item>
                </Col>
                <Col className="gutter-row" span={2}>
                  <Space>
                    <Button
                      type="link"
                      onClick={() => {
                        add({
                          paymentStatus: 'unpaid',
                          paymentDueDate: null,
                          paymentTerms: '30日',
                          credit: 0,
                          paidDate: null,
                        });
                        setTimeout(() => syncPaymentDueDatesFromDateAndTerms(), 0);
                      }}
                    >
                      +
                    </Button>
                    <Button
                      type="link"
                      danger
                      disabled={fields.length <= 1}
                      onClick={() => remove(name)}
                    >
                      -
                    </Button>
                  </Space>
                </Col>
              </Row>
              );
            })}
          </>
        )}
      </Form.List>

      <Row gutter={[12, 0]}>
        <Col className="gutter-row" span={6}>
          <Form.Item label="Full paid" name="fullPaid" valuePropName="checked" initialValue={false}>
            <Switch checkedChildren="Y" unCheckedChildren="N" onChange={handleFullPaidChange} />
          </Form.Item>
        </Col>
      </Row>

      <Divider dashed />

      {/* Add Item Section */}
      <div style={{ marginBottom: 16, padding: '16px', backgroundColor: '#fafafa', borderRadius: '6px' }}>
        <h4 style={{ marginBottom: 12 }}>添加項目</h4>
        {hasSourceQuoteLink ? (
          <div style={{ marginBottom: 8, fontSize: 12, color: '#666' }}>
            來源單：{sourceItemCatalog.sourceNumber || '-'} | P.O.：{sourceItemCatalog.poNumber || '-'}
            （可刪除明細；儲存後數量會退返報價餘額。輸入來源項次可按餘額加項。）
          </div>
        ) : null}
        {sourceItemMessage ? (
          <div
            style={{
              marginBottom: 8,
              fontSize: 12,
              color:
                sourceItemMessageType === 'error'
                  ? '#cf1322'
                  : sourceItemMessageType === 'success'
                    ? '#389e0d'
                    : sourceItemMessageType === 'warning'
                      ? '#d48806'
                      : '#666',
            }}
          >
            {sourceItemMessage}
          </div>
        ) : null}
        <Row gutter={[12, 8]}>
          {hasSourceQuoteLink ? (
            <Col span={2}>
              <label>來源項次</label>
              <Input
                placeholder="項次"
                value={currentItem.sourceItemNumber}
                onChange={(e) => updateCurrentItem('sourceItemNumber', e.target.value)}
                onBlur={(e) => resolveSourceItemSelection(e.target.value)}
              />
            </Col>
          ) : null}
          <Col span={hasSourceQuoteLink ? 2 : 2}>
            <label>項目名稱</label>
            <AutoComplete
              placeholder="選擇項目"
              onSearch={handleSearch}
              onSelect={handleItemSelect}
              value={currentItem.itemName}
              onChange={(value) => updateCurrentItem('itemName', value)}
              loading={loading}
              showSearch
              filterOption={false}
              options={handleSearch('')}
              style={{ width: '100%' }}
            />
          </Col>
          <Col span={hasSourceQuoteLink ? 10 : 11}>
            <label>描述</label>
            <Input.TextArea
              placeholder="描述（Shift+Enter 換行）"
              value={currentItem.description}
              onChange={(e) => updateCurrentItem('description', e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) e.preventDefault();
              }}
              rows={2}
              autoSize={{ minRows: 2, maxRows: 6 }}
              style={{ width: '100%' }}
            />
          </Col>
          <Col span={3}>
            <label>數量</label>
            <InputNumber 
              placeholder="數量（正=加，負=減）"
              value={currentItem.quantity}
              onChange={(value) => updateCurrentItem('quantity', value)}
              style={{ width: '100%' }}
            />
          </Col>
          <Col span={3}>
            <label>單位</label>
            <Select
              placeholder="單位"
              value={currentItem.unit}
              onChange={(value) => updateCurrentItem('unit', value)}
              showSearch
              allowClear
              filterOption={(input, option) =>
                (option?.label ?? '').toLowerCase().includes(input.toLowerCase())
              }
              options={itemUnitOptions}
              style={{ width: '100%' }}
              notFoundContent="請到 Settings 新增單位"
            />
          </Col>
          <Col span={3}>
            <label>價格</label>
            <InputNumber
              placeholder="價格（可輸入負數）"
              value={currentItem.price}
              onChange={(value) => updateCurrentItem('price', value)}
              style={{ width: '100%' }}
            />
          </Col>
          <Col span={2} style={{ display: 'flex', alignItems: 'end' }}>
            <Button 
              type="primary" 
              icon={editingItemKey ? <EditOutlined /> : <PlusOutlined />} 
              onClick={addItemToList}
              disabled={!currentItem.itemName || currentItem.quantity === null || currentItem.quantity === undefined || currentItem.quantity === 0}
              style={{ marginTop: '22px', width: '100%' }}
              key={editingItemKey ? 'update-btn' : 'add-btn'}
            >
              {editingItemKey ? translate('Update') : ''}
            </Button>
          </Col>
        </Row>
      </div>

      {/* Items Table */}
      <Table
        dataSource={items}
        columns={columns}
        pagination={false}
        size="small"
        rowKey={(record, index) => record.key || index}
        locale={{ emptyText: translate('No items added') }}
      />

      {/* Hidden Form Items for submission */}
      <Form.Item name="items" style={{ display: 'none' }}>
        <Input />
      </Form.Item>
      <Form.Item name="shouldLinkToProject" style={{ display: 'none' }}>
        <Input />
      </Form.Item>

      <Divider dashed />
      
      <div style={{ position: 'relative', width: ' 100%', float: 'right' }}>
        <Row gutter={[12, -5]}>
          <Col className="gutter-row" span={5}>
            <Form.Item>
              <Button type="primary" htmlType="submit" icon={<PlusOutlined />} block>
                {translate('Save')}
              </Button>
            </Form.Item>
          </Col>
        </Row>
        <Row gutter={[12, -5]}>
          <Col className="gutter-row" span={4} offset={15}>
            <p
              style={{
                paddingLeft: '12px',
                paddingTop: '5px',
                margin: 0,
                textAlign: 'right',
              }}
            >
              {translate('Sub Total')} :
            </p>
          </Col>
          <Col className="gutter-row" span={5}>
            <MoneyInputFormItem readOnly value={subTotal} />
          </Col>
        </Row>
        <Row gutter={[12, -5]}>
          <Col className="gutter-row" span={4} offset={15}>
            <Form.Item
              name="projectPercentageLabel"
              initialValue="專案佔比 (%)"
              style={{ marginBottom: 0 }}
            >
              <Input placeholder="例如：專案佔比 (%)" />
            </Form.Item>
          </Col>
          <Col className="gutter-row" span={5}>
            <Form.Item
              name="projectPercentage"
              tooltip="只作顯示（例如 PDF 頁尾）；不影響本單總額。總額 = 行金額小計 − 折扣。"
              initialValue={100}
              style={{ marginBottom: 0 }}
            >
              <InputNumber
                min={0}
                max={100}
                precision={2}
                style={{ width: '100%' }}
                placeholder="0–100"
                addonAfter="%"
              />
            </Form.Item>
          </Col>
        </Row>
        <Row gutter={[12, -5]}>
          <Col className="gutter-row" span={4} offset={15}>
            <p
              style={{
                paddingLeft: '12px',
                paddingTop: '5px',
                margin: 0,
                textAlign: 'right',
              }}
            >
              {translate('Discount')} (%) :
            </p>
          </Col>
          <Col className="gutter-row" span={4}>
            <Form.Item
              name="discount"
              initialValue={0}
              rules={[
                {
                  required: false,
                },
              ]}
            >
              <InputNumber
                min={0}
                max={100}
                precision={4}
                style={{ width: '100%' }}
                placeholder="0"
                onChange={handleDiscountChange}
              />
            </Form.Item>
          </Col>
          <DiscountPercentPdfCheckboxCol />
        </Row>
        <Row gutter={[12, -5]}>
          <Col className="gutter-row" span={4} offset={15}>
            <p
              style={{
                paddingLeft: '12px',
                paddingTop: '5px',
                margin: 0,
                textAlign: 'right',
              }}
            >
              {translate('Discount Amount')} :
            </p>
          </Col>
          <Col className="gutter-row" span={4}>
            <Form.Item
              name="discountTotal"
              rules={[{ required: false }]}
              style={{ marginBottom: 0 }}
            >
              <InputNumber
                min={0}
                max={splitSubTotalForDiscount > 0 ? splitSubTotalForDiscount : undefined}
                style={{ width: '100%' }}
                controls={false}
                onChange={handleDiscountAmountChange}
                onBlur={handleDiscountAmountBlur}
                addonBefore={currency_position === 'before' ? currency_symbol : undefined}
                addonAfter={currency_position === 'after' ? currency_symbol : undefined}
              />
            </Form.Item>
          </Col>
          <DiscountAmountPdfCheckboxCol />
        </Row>
        <Row gutter={[12, -5]}>
          <Col className="gutter-row" span={4} offset={15}>
            <p
              style={{
                paddingLeft: '12px',
                paddingTop: '5px',
                margin: 0,
                textAlign: 'right',
              }}
            >
              {translate('Total')} :
            </p>
          </Col>
          <Col className="gutter-row" span={5}>
            <MoneyInputFormItem readOnly value={total} />
          </Col>
        </Row>
      </div>
    </>
  );
}
