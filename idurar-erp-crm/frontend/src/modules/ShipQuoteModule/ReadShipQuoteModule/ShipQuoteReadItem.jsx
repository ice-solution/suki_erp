import { useState, useEffect, useRef } from 'react';
import { Divider } from 'antd';
import dayjs from 'dayjs';

import { Button, Row, Col, Descriptions, Statistic, Tag, Modal, message, Table, Space, Input, Select, InputNumber, Radio } from 'antd';
import { PageHeader } from '@ant-design/pro-layout';
import {
  EditOutlined,
  FilePdfOutlined,
  CloseCircleOutlined,
  RetweetOutlined,
  ArrowUpOutlined,
  SyncOutlined,
  LinkOutlined,
} from '@ant-design/icons';

import { useSelector, useDispatch } from 'react-redux';
import useLanguage from '@/locale/useLanguage';
import { erp } from '@/redux/erp/actions';

import { selectCurrentItem, selectListItems } from '@/redux/erp/selectors';

import { DOWNLOAD_BASE_URL, API_BASE_URL } from '@/config/serverApiConfig';
import PreviewPdfButton from '@/components/PreviewPdfButton';
import { useMoney, useDate } from '@/settings';
import { useNavigate, useLocation } from 'react-router-dom';
import { request } from '@/request';
import { useFollowUpDisplayName } from '@/hooks/useFollowUpDisplayName';
import { multilineStyle, renderMultilineText } from '@/utils/renderMultilineText';
import axios from 'axios';
import storePersist from '@/redux/storePersist';
import { selectLastNumberSettings } from '@/redux/settings/selectors';
import { getSuggestedNextNumber, getSuggestedNextInvoiceNumber } from '@/utils/lastNumberSettings';
import SupplierOrderNumberFields from '@/components/SupplierOrderNumberFields';
import InvoiceOrderNumberFields from '@/components/InvoiceOrderNumberFields';
import PoNumberSyncModal from '@/components/PoNumberSyncModal';
import {
  DEFAULT_SHIP_RENTAL_EXTRA_ITEMS,
  DEFAULT_SHIP_PDF_PAYMENT_METHOD,
  DEFAULT_SHIP_RENTAL_TERM_LINES,
  formatNumberedRentalTerms,
  parseRentalExtraItems,
} from '@/modules/ShipQuoteModule/Forms/ShipQuoteTableForm';

function defaultShipPdfQuoteValidityLine(erp) {
  if (!erp) return '90天';
  if (erp.expiredDate) {
    return `${dayjs(erp.expiredDate).format('DD-MM-YYYY')} 或 90天`;
  }
  return '90天';
}

// 表格欄位順序：項目, Description, 數量, 單價, 總計
const Item = ({ item, currentErp }) => {
  const { moneyFormatter } = useMoney();
  return (
    <Row gutter={[12, 0]} key={item._id}>
      <Col className="gutter-row" span={5}>
        <p style={{ marginBottom: 0 }}>{item.itemName || '-'}</p>
      </Col>
      <Col className="gutter-row" span={8}>
        <p style={{ marginBottom: 0, ...multilineStyle }}>{item.description || '-'}</p>
      </Col>
      <Col className="gutter-row" span={3}>
        <p style={{ textAlign: 'right', marginBottom: 0 }}>{item.quantity ?? '-'}</p>
      </Col>
      <Col className="gutter-row" span={4}>
        <p style={{ textAlign: 'right', marginBottom: 0 }}>
          {item.price != null ? moneyFormatter({ amount: item.price, currency_code: currentErp.currency }) : '-'}
        </p>
      </Col>
      <Col className="gutter-row" span={4}>
        <p style={{ textAlign: 'right', fontWeight: '700', marginBottom: 0 }}>
          {item.total != null ? moneyFormatter({ amount: item.total, currency_code: currentErp.currency }) : '-'}
        </p>
      </Col>
      <Divider dashed style={{ marginTop: 0, marginBottom: 15 }} />
    </Row>
  );
};

/** 合併 header poNumber 與各行 poNumber，去重且保留順序（與報價單 read 一致） */
function collectShipQuotePoNumbers(erp) {
  const out = [];
  const push = (v) => {
    const s = v == null ? '' : String(v).trim();
    if (s && !out.includes(s)) out.push(s);
  };
  if (Array.isArray(erp?.poNumbers)) {
    erp.poNumbers.forEach(push);
  }
  if (erp?.poNumber != null && String(erp.poNumber).trim()) {
    const raw = String(erp.poNumber).trim();
    if (raw.includes(',')) {
      raw.split(',').forEach((x) => push(x));
    } else {
      push(raw);
    }
  }
  if (erp?.items?.length) {
    erp.items.forEach((item) => push(item?.poNumber));
  }
  return out;
}

/** 圖紙連結：補上 https:// 以便新分頁開啟 */
function resolveExternalHref(raw) {
  const v = raw != null ? String(raw).trim() : '';
  if (!v) return '';
  if (/^https?:\/\//i.test(v)) return v;
  if (v.startsWith('/')) return v;
  return `https://${v}`;
}

export default function ShipQuoteReadItem({ config, selectedItem }) {
  const { followUpDisplayName } = useFollowUpDisplayName();
  const translate = useLanguage();
  const { entity, ENTITY_NAME } = config;
  const dispatch = useDispatch();
  const navigate = useNavigate();
  const location = useLocation();
  const fromProject = location.state?.fromProject;

  const { moneyFormatter } = useMoney();
  const { result: currentResult } = useSelector(selectCurrentItem);
  const { result: listResult } = useSelector(selectListItems);
  const { result: searchResult } = useSelector((state) => state.erp?.search || {});

  const resetErp = {
    status: '',
    client: {
      name: '',
      email: '',
      phone: '',
      address: '',
    },
    subTotal: 0,
    discountTotal: 0,
    discount: 0,
    total: 0,
    credit: 0,
    number: 0,
    year: 0,
  };

  const [itemslist, setItemsList] = useState([]);
  const [currentErp, setCurrentErp] = useState(selectedItem ?? resetErp);
  const [client, setClient] = useState({});
  const [convertLoading, setConvertLoading] = useState(false);
  const [convertShipQuoteToSLoading, setConvertShipQuoteToSLoading] = useState(false);
  const convertShipQuoteToSLockRef = useRef(false);
  /** null | 'supplier'（上單）| 'invoice'（轉發票） */
  const [poModalMode, setPoModalMode] = useState(null);
  const [selectedPoNumber, setSelectedPoNumber] = useState(null);
  const [availablePoNumbers, setAvailablePoNumbers] = useState([]);
  const [poPreviewLines, setPoPreviewLines] = useState([]);
  const [poPreviewLoading, setPoPreviewLoading] = useState(false);
  const [poOrderQtyByIndex, setPoOrderQtyByIndex] = useState({});
  /** 上單：已勾選的 itemIndex（字串） */
  const [selectedPoItemKeys, setSelectedPoItemKeys] = useState([]);
  const [invoiceConversionMode, setInvoiceConversionMode] = useState('A');
  const [poLinePctByIndex, setPoLinePctByIndex] = useState({});
  const [poInvoiceMeta, setPoInvoiceMeta] = useState(null);
  const lastNumberSettings = useSelector(selectLastNumberSettings);
  const [supplierOrderPrefix, setSupplierOrderPrefix] = useState('S');
  const [supplierOrderNumber, setSupplierOrderNumber] = useState('');
  const [invoiceOrderPrefix, setInvoiceOrderPrefix] = useState('SMI');
  const [invoiceOrderNumber, setInvoiceOrderNumber] = useState('');
  const [poSyncOpen, setPoSyncOpen] = useState(false);

  let storedCtx = null;
  try {
    storedCtx = JSON.parse(sessionStorage.getItem(`nav_ctx_${String(entity || '').toLowerCase()}`) || 'null');
  } catch (e) {
    storedCtx = null;
  }
  const params = new URLSearchParams(location.search || '');
  const navQ = (params.get('q') != null ? String(params.get('q')) : (storedCtx?.q || '')).trim();
  const navIsSearchMode = !!(navQ || storedCtx?.isSearchMode);
  const navIdsFromRedux = (navIsSearchMode ? (Array.isArray(searchResult) ? searchResult : []) : (Array.isArray(listResult?.items) ? listResult.items : []))
    .map((x) => x?._id)
    .filter(Boolean)
    .map((x) => String(x));
  const navIds = navIdsFromRedux.length ? navIdsFromRedux : (Array.isArray(storedCtx?.ids) ? storedCtx.ids : []);
  const navIndex = navIds.findIndex((id) => String(id) === String(currentErp?._id));
  const [neighborPrevId, setNeighborPrevId] = useState(null);
  const [neighborNextId, setNeighborNextId] = useState(null);
  const prevId = neighborPrevId != null ? neighborPrevId : (navIndex > 0 ? navIds[navIndex - 1] : null);
  const nextId =
    neighborNextId != null ? neighborNextId : (navIndex >= 0 && navIndex < navIds.length - 1 ? navIds[navIndex + 1] : null);

  useEffect(() => {
    // 直接貼 read URL 進來時，補撈 list/search 結果以計算上一頁/下一頁
    if (!currentErp?._id) return;
    if (navIdsFromRedux.length > 0) return;
    if (Array.isArray(storedCtx?.ids) && storedCtx.ids.length > 0) return;
    if (navQ) {
      dispatch(
        erp.search({
          entity,
          options: {
            q: navQ,
            fields: 'address,invoiceNumber,number,numberPrefix,contactPerson',
          },
        })
      );
      return;
    }
    dispatch(erp.list({ entity, options: { page: 1, items: 500 } }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentErp?._id, navQ]);

  useEffect(() => {
    if (!currentErp?._id) return;
    (async () => {
      try {
        const data = await request.get({
          entity: `${entity}/neighbors/${currentErp._id}`,
          params: navQ ? { q: navQ } : {},
        });
        setNeighborPrevId(data?.result?.prevId ?? null);
        setNeighborNextId(data?.result?.nextId ?? null);
      } catch (e) {
        // ignore
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentErp?._id, navQ]);

  const displayNumber = currentErp?.numberPrefix && currentErp?.number
    ? `${currentErp.numberPrefix}-${currentErp.number}`
    : (currentErp?.number != null ? String(currentErp.number) : '-');

  const convertedInvoiceIds = new Set();
  (currentErp?.converted?.invoices || []).forEach((id) => {
    if (id) convertedInvoiceIds.add(String(id));
  });
  const invRef = currentErp?.converted?.invoice;
  if (invRef) convertedInvoiceIds.add(String(invRef._id || invRef));
  const convertedInvoiceCount = convertedInvoiceIds.size;

  const shipQuotePoLines = collectShipQuotePoNumbers(currentErp);

  useEffect(() => {
    const controller = new AbortController();
    if (currentResult) {
      const { invoice, _id, ...others } = currentResult;
      setCurrentErp({ ...others, ...invoice, _id });
    }
    return () => controller.abort();
  }, [currentResult]);

  useEffect(() => {
    if (currentErp?.clients && currentErp.clients.length > 0) {
      // 設置第一個客戶作為主要客戶，用於顯示聯絡信息
      setClient(currentErp.clients[0]);
    } else if (currentErp?.client) {
      // 向後兼容，如果還有舊的client字段
      setClient(currentErp.client);
    }
  }, [currentErp]);

  useEffect(() => {
    if (currentErp?.items) {
      setItemsList(currentErp.items);
    }
  }, [currentErp]);

  useEffect(() => {
    if (!poModalMode || !selectedPoNumber || !currentErp?._id) {
      return undefined;
    }
    const statusEntity =
      poModalMode === 'invoice'
        ? `${entity}/po-invoice-status/${currentErp._id}`
        : `${entity}/po-order-status/${currentErp._id}`;
    let cancelled = false;
    (async () => {
      setPoPreviewLoading(true);
      try {
        const data = await request.get({
          entity: statusEntity,
          params: { poNumber: selectedPoNumber },
        });
        if (cancelled) return;
        if (data?.success && Array.isArray(data?.result?.lines)) {
          setPoPreviewLines(data.result.lines);
          setPoOrderQtyByIndex({});
          setPoLinePctByIndex({});
          setSelectedPoItemKeys([]);
          if (poModalMode === 'invoice') {
            setPoInvoiceMeta({
              lockedConversionMode: data.result.lockedConversionMode || null,
            });
            const locked = data.result.lockedConversionMode;
            if (locked === 'A' || locked === 'B') {
              setInvoiceConversionMode(locked);
            }
          }
        } else {
          setPoPreviewLines([]);
          setPoOrderQtyByIndex({});
          setSelectedPoItemKeys([]);
          setPoInvoiceMeta(null);
          if (data?.message) {
            message.error(data.message);
          }
        }
      } catch (e) {
        if (!cancelled) {
          setPoPreviewLines([]);
          setPoOrderQtyByIndex({});
          setSelectedPoItemKeys([]);
        }
      } finally {
        if (!cancelled) setPoPreviewLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [poModalMode, selectedPoNumber, currentErp?._id, entity]);

  useEffect(() => {
    if (poModalMode !== 'supplier') return;
    const suggested = getSuggestedNextNumber(lastNumberSettings, supplierOrderPrefix, 'supplier');
    setSupplierOrderNumber(String(suggested));
  }, [poModalMode, supplierOrderPrefix, lastNumberSettings]);

  useEffect(() => {
    if (poModalMode !== 'invoice') return;
    const suggested = getSuggestedNextInvoiceNumber(lastNumberSettings, invoiceOrderPrefix);
    setInvoiceOrderNumber(String(suggested));
  }, [poModalMode, invoiceOrderPrefix, lastNumberSettings]);

  const closePoModal = () => {
    setPoModalMode(null);
    setSelectedPoNumber(null);
    setPoPreviewLines([]);
    setPoOrderQtyByIndex({});
    setSelectedPoItemKeys([]);
    setPoPreviewLoading(false);
    setInvoiceConversionMode('A');
    setPoLinePctByIndex({});
    setPoInvoiceMeta(null);
    setSupplierOrderPrefix('S');
    setSupplierOrderNumber('');
    setInvoiceOrderPrefix('SMI');
    setInvoiceOrderNumber('');
  };

  const openPoModal = (mode) => {
    const poNumbers = collectShipQuotePoNumbers(currentErp);
    if (poNumbers.length === 0) {
      message.warning('沒有 P.O number：請在單頭或項目填寫 P.O 後再操作');
      return;
    }
    setPoModalMode(mode);
    setAvailablePoNumbers(poNumbers);
    setSelectedPoNumber(null);
    setPoPreviewLines([]);
    setPoOrderQtyByIndex({});
    setSelectedPoItemKeys([]);
  };

  const handleConvertToInvoice = async () => {
    if (!currentErp.items || currentErp.items.length === 0) {
      message.warning('此 Quote 沒有項目，無法轉換');
      return;
    }
    const quoteNumber =
      (currentErp.invoiceNumber && String(currentErp.invoiceNumber).trim()) ||
      (currentErp.numberPrefix && currentErp.number
        ? `${currentErp.numberPrefix}-${currentErp.number}`
        : '');
    if (!quoteNumber) {
      message.warning('無法取得 Quote 編號');
      return;
    }
    try {
      const checkResult = await request.checkProject({ invoiceNumber: quoteNumber });
      if (!checkResult?.success || !checkResult?.result) {
        message.error('請先在 Project Management 建立此 Quote Number 的項目，方可開發票');
        return;
      }
    } catch {
      message.error('請先在 Project Management 建立此 Quote Number 的項目，方可開發票');
      return;
    }
    openPoModal('invoice');
  };

  const executeConvertToInvoice = async () => {
    if (!selectedPoNumber) {
      message.warning('請選擇 P.O number');
      return;
    }

    const poNumber = selectedPoNumber;
    const payload = { poNumber, conversionMode: invoiceConversionMode };

    if (invoiceConversionMode === 'B') {
      const selectedSet = new Set(selectedPoItemKeys.map(String));
      const lines = poPreviewLines
        .filter((row) => selectedSet.has(String(row.itemIndex)))
        .map((row) => ({
          itemIndex: row.itemIndex,
          percentage: Number(poLinePctByIndex[row.itemIndex]) || 0,
        }))
        .filter((l) => l.percentage > 0);

      if (lines.length === 0) {
        message.warning('請先勾選項目，並填寫大於 0 的專案佔比 %（空白視為 0，不轉換）');
        return;
      }

      for (const line of lines) {
        const row = poPreviewLines.find((r) => r.itemIndex === line.itemIndex);
        const remaining = row?.remainingPercentage ?? 100;
        if (line.percentage > remaining) {
          message.warning(`第 ${line.itemIndex + 1} 行專案佔比不可超過餘額 ${remaining}%`);
          return;
        }
      }
      payload.lines = lines;
    } else {
      const selectedSet = new Set(selectedPoItemKeys.map(String));
      const lines = poPreviewLines
        .filter((row) => selectedSet.has(String(row.itemIndex)))
        .map((row) => ({
          itemIndex: row.itemIndex,
          quantity: Math.floor(Number(poOrderQtyByIndex[row.itemIndex]) || 0),
        }))
        .filter((l) => l.quantity > 0);

      if (lines.length === 0) {
        message.warning('請先勾選項目，並填寫大於 0 的本次轉發票數量（空白視為 0，不轉換）');
        return;
      }
      payload.lines = lines;
    }

    if (!String(invoiceOrderNumber || '').trim()) {
      message.warning('請填寫發票編號');
      return;
    }

    payload.numberPrefix = invoiceOrderPrefix;
    payload.number = String(invoiceOrderNumber).trim();

    closePoModal();
    setConvertLoading(true);
    try {
      axios.defaults.baseURL = API_BASE_URL;
      axios.defaults.withCredentials = true;
      const auth = storePersist.get('auth');
      if (auth) {
        axios.defaults.headers.common['Authorization'] = `Bearer ${auth.current.token}`;
      }
      const response = await axios.post(`shipquote/convert/${currentErp._id}`, payload);
      if (response?.data?.success) {
        message.success('Quote 已成功轉換成 Invoice！');
        navigate(`/invoice/read/${response.data.result._id}`);
        dispatch(erp.read({ entity, id: currentErp._id }));
      } else {
        message.error('轉換失敗：' + (response?.data?.message || '未知錯誤'));
      }
    } catch (error) {
      console.error('轉換錯誤:', error);
      message.error('轉換過程中發生錯誤：' + (error.response?.data?.message || error.message));
    } finally {
      setConvertLoading(false);
    }
  };

  // Ship Quote 轉 S 單：與報價單相同，選 P.O、拆量、餘額
  const handleConvertShipQuoteToS = async () => {
    const quoteNumber =
      (currentErp.invoiceNumber && String(currentErp.invoiceNumber).trim()) ||
      (currentErp.numberPrefix && currentErp.number
        ? `${currentErp.numberPrefix}-${currentErp.number}`
        : '');
    if (!quoteNumber) {
      message.warning('無法取得 Quote 編號');
      return;
    }
    try {
      const checkResult = await request.checkProject({ invoiceNumber: quoteNumber });
      if (!checkResult?.success || !checkResult?.result) {
        message.error('請先在 Project Management 建立此 Quote Number 的項目，方可上單');
        return;
      }
    } catch {
      message.error('請先在 Project Management 建立此 Quote Number 的項目，方可上單');
      return;
    }

    openPoModal('supplier');
  };

  const executeConvertShipQuoteToS = async () => {
    if (convertShipQuoteToSLockRef.current || convertShipQuoteToSLoading) {
      return;
    }
    if (!selectedPoNumber) {
      message.warning('請選擇 P.O number');
      return;
    }

    const selectedSet = new Set(selectedPoItemKeys.map(String));
    const lines = poPreviewLines
      .filter((row) => selectedSet.has(String(row.itemIndex)))
      .map((row) => ({
        itemIndex: row.itemIndex,
        quantity: Math.floor(Number(poOrderQtyByIndex[row.itemIndex]) || 0),
      }))
      .filter((l) => l.quantity > 0);

    if (lines.length === 0) {
      message.warning('請先勾選項目，並填寫大於 0 的本次上單數量（空白視為 0，不上單）');
      return;
    }

    if (!String(supplierOrderNumber || '').trim()) {
      message.warning('請填寫 S 單編號');
      return;
    }

    const poNumber = selectedPoNumber;
    const numberPrefix = supplierOrderPrefix;
    const number = String(supplierOrderNumber).trim();
    convertShipQuoteToSLockRef.current = true;
    setConvertShipQuoteToSLoading(true);
    try {
      axios.defaults.baseURL = API_BASE_URL;
      axios.defaults.withCredentials = true;
      const auth = storePersist.get('auth');
      if (auth) {
        axios.defaults.headers.common['Authorization'] = `Bearer ${auth.current.token}`;
      }

      const response = await axios.post(`${entity}/convertToSupplierQuote/${currentErp._id}`, {
        poNumber,
        lines,
        numberPrefix,
        number,
      });
      if (response?.data?.success) {
        closePoModal();
        message.success('Ship Quote 已成功上單（S 單）！');
        dispatch(erp.read({ entity, id: currentErp._id }));
        navigate(`/supplierquote/read/${response.data.result._id}`);
      } else {
        message.error('轉換失敗：' + (response?.data?.message || '未知錯誤'));
      }
    } catch (error) {
      console.error('轉換錯誤:', error);
      message.error('轉換過程中發生錯誤：' + (error.response?.data?.message || error.message));
    } finally {
      convertShipQuoteToSLockRef.current = false;
      setConvertShipQuoteToSLoading(false);
    }
  };

  return (
    <>
      <div
        className="read-prevnext-search-bar"
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 12,
          marginBottom: 8,
        }}
      >
        <div style={{ minWidth: 120 }}>
          <Button
            disabled={!prevId}
            onClick={() => {
              if (!prevId) return;
              navigate(`/${entity.toLowerCase()}/read/${prevId}`, {
                state: { isSearchMode: navIsSearchMode, q: navQ },
              });
            }}
          >
            上一頁
          </Button>
        </div>
        <div style={{ flex: 1, display: 'flex', justifyContent: 'center' }}>
          <Input.Search
            allowClear
            placeholder="搜尋並返回列表"
            defaultValue={navQ}
            style={{ width: 360, maxWidth: '100%' }}
            onSearch={(value) => {
              const q = value != null ? String(value).trim() : '';
              navigate(`/${entity.toLowerCase()}${q ? `?q=${encodeURIComponent(q)}` : ''}`);
            }}
          />
        </div>
        <div style={{ minWidth: 120, display: 'flex', justifyContent: 'flex-end' }}>
          <Button
            disabled={!nextId}
            onClick={() => {
              if (!nextId) return;
              navigate(`/${entity.toLowerCase()}/read/${nextId}`, {
                state: { isSearchMode: navIsSearchMode, q: navQ },
              });
            }}
          >
            下一頁
          </Button>
        </div>
      </div>
      <PageHeader
        onBack={() => {
          if (fromProject) {
            navigate(-1);
          } else {
            navigate(`/${entity.toLowerCase()}`);
          }
        }}
        title={`吊船Quote # ${displayNumber}`}
        ghost={false}
        tags={[
          <Tag key="status" color={currentErp.status === 'draft' ? 'blue' : 'green'}>
            {currentErp.status && translate(currentErp.status)}
          </Tag>,
        ]}
        extra={
          <div
            style={{
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'flex-end',
              gap: 8,
            }}
          >
            <Space wrap size="small">
              <Button
                key="sq-close"
                onClick={() => {
                  if (fromProject) {
                    navigate(-1);
                  } else {
                    navigate(`/${entity.toLowerCase()}`);
                  }
                }}
                icon={<CloseCircleOutlined />}
              >
                {translate('Close')}
              </Button>
              <Button
                key="sq-pdf"
                onClick={() => {
                  const v = encodeURIComponent(
                    String(currentErp?.modified_at || currentErp?.updated || Date.now())
                  );
                  window.open(
                    `${DOWNLOAD_BASE_URL}${entity}/${entity}-${currentErp._id}.pdf?v=${v}`,
                    '_blank'
                  );
                }}
                icon={<FilePdfOutlined />}
              >
                {translate('Download PDF')}
              </Button>
              <PreviewPdfButton
                key="sq-pdf-preview"
                entity={entity}
                id={currentErp._id}
                modifiedAt={currentErp?.modified_at || currentErp?.updated}
              />
            </Space>
            <Space wrap size="small">
              <Button
                key="sq-sync-po"
                onClick={() => {
                  if (shipQuotePoLines.length === 0) {
                    message.warning('沒有 P.O number：請在單頭或項目填寫 P.O 後再操作');
                    return;
                  }
                  setPoSyncOpen(true);
                }}
                icon={<SyncOutlined />}
              >
                同步更新 P.O
              </Button>
              <Button
                key="sq-to-s"
                onClick={handleConvertShipQuoteToS}
                loading={convertShipQuoteToSLoading}
                icon={<ArrowUpOutlined />}
              >
                上單
              </Button>
              <Button
                key="sq-convert-inv"
                onClick={handleConvertToInvoice}
                loading={convertLoading}
                icon={<RetweetOutlined />}
                style={{
                  backgroundColor: convertedInvoiceCount > 0 ? '#52c41a' : undefined,
                  borderColor: convertedInvoiceCount > 0 ? '#52c41a' : undefined,
                  color: convertedInvoiceCount > 0 ? '#fff' : undefined,
                }}
              >
                {translate('Convert to Invoice')}
              </Button>
              <Button
                key="sq-edit"
                onClick={() => {
                  dispatch(
                    erp.currentAction({
                      actionType: 'update',
                      data: currentErp,
                    })
                  );
                  navigate(`/${entity.toLowerCase()}/table/update/${currentErp._id}`);
                }}
                type="primary"
                icon={<EditOutlined />}
              >
                {translate('Edit')}
              </Button>
            </Space>
          </div>
        }
        style={{
          padding: '20px 0px',
        }}
      >
        <Row>
          <Statistic title="Status" value={currentErp.status} />
          <Statistic
            title={translate('SubTotal')}
            value={moneyFormatter({
              amount: currentErp.subTotal,
              currency_code: currentErp.currency,
            })}
            style={{
              margin: '0 32px',
            }}
          />
          <Statistic
            title={translate('Total')}
            value={moneyFormatter({ amount: currentErp.total, currency_code: currentErp.currency })}
            style={{
              margin: '0 32px',
            }}
          />
          <Statistic
            title={translate('Paid')}
            value={moneyFormatter({
              amount: currentErp.credit,
              currency_code: currentErp.currency,
            })}
            style={{
              margin: '0 32px',
            }}
          />
        </Row>
      </PageHeader>
      <Divider dashed />
      <Descriptions title={translate('Clients Information')}>
        <Descriptions.Item label={translate('Clients')} span={3}>
          {currentErp.clients && currentErp.clients.length > 0 ? (
            <div>
              {currentErp.clients.map((client, index) => (
                <Tag key={client._id || index} style={{ marginBottom: 4, marginRight: 4 }}>
                  {client.name}
                </Tag>
              ))}
            </div>
          ) : (
            currentErp.client?.name || '-'
          )}
        </Descriptions.Item>
        <Descriptions.Item label={translate('Primary Contact Address')}>{client.address}</Descriptions.Item>
        <Descriptions.Item label={translate('Primary Contact Email')}>{client.email}</Descriptions.Item>
        <Descriptions.Item label={translate('Primary Contact Phone')}>{client.phone}</Descriptions.Item>
      </Descriptions>
      
      <Descriptions title={translate('Quote Details')}>
        <Descriptions.Item label="Quote Type">{currentErp.numberPrefix}</Descriptions.Item>
        <Descriptions.Item label={translate('Number')}>{currentErp.number}</Descriptions.Item>
        <Descriptions.Item label="報價日期">{currentErp.date ? dayjs(currentErp.date).format('YYYY-MM-DD') : '-'}</Descriptions.Item>
        <Descriptions.Item label={translate('Type')}>{currentErp.type}</Descriptions.Item>
        {currentErp.type === '吊船' && currentErp.shipType && (
          <Descriptions.Item label={translate('Ship Type')}>{currentErp.shipType}</Descriptions.Item>
        )}
        <Descriptions.Item label="Quote Number">{currentErp.invoiceNumber}</Descriptions.Item>
        <Descriptions.Item label={translate('Contact Person')}>{currentErp.contactPerson || '-'}</Descriptions.Item>
        <Descriptions.Item label={translate('P.O Number')} span={3}>
          {shipQuotePoLines.length > 0 ? (
            <span style={{ whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}>{shipQuotePoLines.join('\n')}</span>
          ) : (
            '-'
          )}
        </Descriptions.Item>
        <Descriptions.Item label={translate('Subcontractor Count')}>{currentErp.subcontractorCount || '-'}</Descriptions.Item>
        <Descriptions.Item label={translate('Cost Price')}>{currentErp.costPrice ? `$${currentErp.costPrice}` : '-'}</Descriptions.Item>
        <Descriptions.Item label={translate('Completed')}>{currentErp.isCompleted ? translate('Yes') : translate('No')}</Descriptions.Item>
        <Descriptions.Item label="跟單人">{followUpDisplayName(currentErp)}</Descriptions.Item>
        <Descriptions.Item label="修改時間">{currentErp.modified_at ? dayjs(currentErp.modified_at).format('YYYY-MM-DD HH:mm') : '-'}</Descriptions.Item>
        <Descriptions.Item label="修改人">{currentErp.updatedBy ? (currentErp.updatedBy.name + (currentErp.updatedBy.surname ? ' ' + currentErp.updatedBy.surname : '') || currentErp.updatedBy.email || '-') : '-'}</Descriptions.Item>
        <Descriptions.Item label="圖紙連結" span={3}>
          {currentErp.drawingLink ? (
            <a
              href={resolveExternalHref(currentErp.drawingLink)}
              target="_blank"
              rel="noopener noreferrer"
            >
              <LinkOutlined style={{ marginRight: 6 }} />
              {String(currentErp.drawingLink).trim()}
            </a>
          ) : (
            '-'
          )}
        </Descriptions.Item>
        <Descriptions.Item label="內部通訊" span={3}>
          <span style={{ whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}>
            {currentErp.internalCommunication != null && String(currentErp.internalCommunication).trim()
              ? String(currentErp.internalCommunication).trim()
              : '-'}
          </span>
        </Descriptions.Item>
      </Descriptions>
      
      <Row gutter={[12, 0]} style={{ marginTop: 16, marginBottom: 16 }}>
        <Col span={12}>
          <p><strong>{translate('Project Address')}:</strong></p>
          <p>{currentErp.address || '-'}</p>
        </Col>
      </Row>

      {currentErp.shipType === '租賃' && (
        <>
          <Divider orientation="left">租賃附加項目（PDF「附加項目」）</Divider>
          <Table
            size="small"
            pagination={false}
            rowKey={(_, i) => `rental-extra-${i}`}
            style={{ marginBottom: 16 }}
            columns={[
              {
                title: '序',
                width: 48,
                render: (_, __, index) => index + 1,
              },
              {
                title: '摘要',
                dataIndex: 'description',
                ellipsis: false,
                render: (t) => (t ? renderMultilineText(t) : '-'),
              },
              {
                title: '單價/單位',
                key: 'unitPricePerUnit',
                width: 180,
                align: 'right',
                render: (_, row) => {
                  const unitLabel = row?.unit != null && String(row.unit).trim() ? String(row.unit).trim() : '-';
                  const v = row?.unitPrice;
                  if (v == null || v === '' || Number.isNaN(Number(v))) return '-';
                  return `${moneyFormatter({ amount: Number(v), currency_code: currentErp.currency })}/${unitLabel}`;
                },
              },
            ]}
            dataSource={parseRentalExtraItems(currentErp.rentalExtraItems)}
          />
          {(!currentErp.rentalExtraItems || currentErp.rentalExtraItems.length === 0) && (
            <p style={{ color: '#888', fontSize: 12, marginTop: -8, marginBottom: 16 }}>
              （尚未儲存自訂列時，PDF 使用與系統預設相同之附加項目表）
            </p>
          )}
          <Divider orientation="left">租賃說明（PDF「租賃說明」）</Divider>
          {currentErp.rentalDescription && String(currentErp.rentalDescription).trim() ? (
            <p style={{ whiteSpace: 'pre-wrap', wordBreak: 'break-word', marginBottom: 16 }}>
              {String(currentErp.rentalDescription).trim()}
            </p>
          ) : (
            <p style={{ whiteSpace: 'pre-wrap', wordBreak: 'break-word', marginBottom: 16, color: '#888', fontSize: 13 }}>
              （未自訂：PDF 使用以下預設條款）
              {'\n'}
              {formatNumberedRentalTerms(DEFAULT_SHIP_RENTAL_TERM_LINES)}
            </p>
          )}
          <Divider orientation="left">付款方法、報價有效期（PDF）</Divider>
          <p style={{ marginBottom: 8 }}>
            <strong>付款方法</strong>
          </p>
          {currentErp.pdfPaymentMethod != null && String(currentErp.pdfPaymentMethod).trim() ? (
            <p style={{ whiteSpace: 'pre-wrap', wordBreak: 'break-word', marginBottom: 16 }}>
              {String(currentErp.pdfPaymentMethod).trim()}
            </p>
          ) : (
            <p style={{ color: '#888', fontSize: 13, marginBottom: 16 }}>
              （未自訂：PDF 使用預設）{DEFAULT_SHIP_PDF_PAYMENT_METHOD}
            </p>
          )}
          <p style={{ marginBottom: 8 }}>
            <strong>報價有效期</strong>
          </p>
          {currentErp.pdfQuoteValidity != null && String(currentErp.pdfQuoteValidity).trim() ? (
            <p style={{ whiteSpace: 'pre-wrap', wordBreak: 'break-word', marginBottom: 16 }}>
              {String(currentErp.pdfQuoteValidity).trim()}
            </p>
          ) : (
            <p style={{ color: '#888', fontSize: 13, marginBottom: 16 }}>
              （未自訂：PDF 依報價失效日期顯示）{defaultShipPdfQuoteValidityLine(currentErp)}
            </p>
          )}
        </>
      )}

      <Divider />
      <Row gutter={[12, 0]}>
        <Col className="gutter-row" span={5}>
          <p><strong>項目</strong></p>
        </Col>
        <Col className="gutter-row" span={8}>
          <p><strong>Description</strong></p>
        </Col>
        <Col className="gutter-row" span={3}>
          <p style={{ textAlign: 'right' }}><strong>數量</strong></p>
        </Col>
        <Col className="gutter-row" span={4}>
          <p style={{ textAlign: 'right' }}><strong>單價</strong></p>
        </Col>
        <Col className="gutter-row" span={4}>
          <p style={{ textAlign: 'right' }}><strong>總計</strong></p>
        </Col>
      </Row>
      {itemslist.map((item) => (
        <Item key={item._id} item={item} currentErp={currentErp} />
      ))}
      <div
        style={{
          width: '300px',
          float: 'right',
          textAlign: 'right',
          fontWeight: '700',
        }}
      >
        <Row gutter={[12, -5]}>
          <Col className="gutter-row" span={12}>
            <p>{translate('Sub Total')} :</p>
          </Col>

          <Col className="gutter-row" span={12}>
            <p>
              {moneyFormatter({ amount: currentErp.subTotal, currency_code: currentErp.currency })}
            </p>
          </Col>
          <Col className="gutter-row" span={12}>
            <p>
              {translate('Discount')} ({Math.round(currentErp.discount || 0)} %) :
            </p>
          </Col>
          <Col className="gutter-row" span={12}>
            <p>
              {moneyFormatter({ amount: currentErp.discountTotal, currency_code: currentErp.currency })}
            </p>
          </Col>
          <Col className="gutter-row" span={12}>
            <p>{translate('Total')} :</p>
          </Col>
          <Col className="gutter-row" span={12}>
            <p>
              {moneyFormatter({ amount: currentErp.total, currency_code: currentErp.currency })}
            </p>
          </Col>
        </Row>
      </div>

      <Modal
        title={
          poModalMode === 'invoice'
            ? '選擇 P.O Number 與轉發票方式（吊船報價）'
            : '選擇 P.O Number 與本次上單數量（吊船報價）'
        }
        open={poModalMode != null}
        onOk={poModalMode === 'invoice' ? executeConvertToInvoice : executeConvertShipQuoteToS}
        onCancel={closePoModal}
        okText={poModalMode === 'invoice' ? '確認轉換' : '確認上單'}
        cancelText="取消"
        width={800}
        confirmLoading={
          poModalMode === 'supplier' ? convertShipQuoteToSLoading : convertLoading
        }
        okButtonProps={{
          disabled:
            convertShipQuoteToSLoading ||
            convertLoading ||
            !selectedPoNumber ||
            poPreviewLoading ||
            (poModalMode === 'supplier' && !String(supplierOrderNumber || '').trim()) ||
            (poModalMode === 'invoice' && !String(invoiceOrderNumber || '').trim()) ||
            (poModalMode === 'invoice'
              ? invoiceConversionMode === 'B'
                ? !selectedPoItemKeys.some((key) => {
                    const row = poPreviewLines.find((r) => String(r.itemIndex) === String(key));
                    const pct = Number(poLinePctByIndex[row?.itemIndex]) || 0;
                    return (
                      row &&
                      (row.remainingPercentage ?? 100) > 0 &&
                      pct > 0 &&
                      pct <= (row.remainingPercentage ?? 100)
                    );
                  })
                : !selectedPoItemKeys.some((key) => {
                    const row = poPreviewLines.find((r) => String(r.itemIndex) === String(key));
                    return (
                      row &&
                      row.remainingQty > 0 &&
                      Math.floor(Number(poOrderQtyByIndex[row.itemIndex]) || 0) > 0
                    );
                  })
              : !selectedPoItemKeys.some((key) => {
                  const row = poPreviewLines.find((r) => String(r.itemIndex) === String(key));
                  return (
                    row &&
                    row.remainingQty > 0 &&
                    Math.floor(Number(poOrderQtyByIndex[row.itemIndex]) || 0) > 0
                  );
                })),
        }}
      >
        <div style={{ marginBottom: 16 }}>
          <p>
            {poModalMode === 'invoice'
              ? '請選擇 P.O Number 與轉發票方式（A 按行數量／B 專案佔比），勾選項目後再填寫數量或 %（預設空白；空白視為 0，不轉換）。'
              : '請選擇 P.O Number，勾選要上單的項目，再填寫「本次上單」數量（預設空白；空白視為 0，不上單；不可超過餘額）。'}
          </p>
          {poModalMode === 'supplier' ? (
            <SupplierOrderNumberFields
              prefix={supplierOrderPrefix}
              number={supplierOrderNumber}
              onPrefixChange={setSupplierOrderPrefix}
              onNumberChange={setSupplierOrderNumber}
              mergedLastNumbers={lastNumberSettings}
            />
          ) : null}
          {poModalMode === 'invoice' ? (
            <InvoiceOrderNumberFields
              prefix={invoiceOrderPrefix}
              number={invoiceOrderNumber}
              onPrefixChange={setInvoiceOrderPrefix}
              onNumberChange={setInvoiceOrderNumber}
              mergedLastNumbers={lastNumberSettings}
            />
          ) : null}
          <Select
            style={{ width: '100%' }}
            placeholder="選擇 P.O Number"
            value={selectedPoNumber}
            onChange={(v) => {
              setSelectedPoNumber(v);
              setPoPreviewLines([]);
              setPoOrderQtyByIndex({});
              setSelectedPoItemKeys([]);
              setPoInvoiceMeta(null);
              setPoLinePctByIndex({});
            }}
          >
            {availablePoNumbers.map((po) => (
              <Select.Option key={po} value={po}>
                {po}
              </Select.Option>
            ))}
          </Select>
        </div>
        {poModalMode === 'invoice' && selectedPoNumber ? (
          <div style={{ marginBottom: 16 }}>
            <div style={{ marginBottom: 8, fontWeight: 500 }}>轉發票方式</div>
            <Radio.Group
              value={invoiceConversionMode}
              onChange={(e) => {
                setInvoiceConversionMode(e.target.value);
                setPoLinePctByIndex({});
                setPoOrderQtyByIndex({});
                setSelectedPoItemKeys([]);
              }}
            >
              <Radio value="A" disabled={poInvoiceMeta?.lockedConversionMode === 'B'}>
                A — 按 P.O 行數量（拆量）
              </Radio>
              <Radio value="B" disabled={poInvoiceMeta?.lockedConversionMode === 'A'}>
                B — 逐項專案佔比
              </Radio>
            </Radio.Group>
            {poInvoiceMeta?.lockedConversionMode ? (
              <div style={{ marginTop: 8, color: '#888', fontSize: 12 }}>
                此報價已鎖定為方式 {poInvoiceMeta.lockedConversionMode}，不可改用其他方式。
              </div>
            ) : null}
          </div>
        ) : null}
        {selectedPoNumber &&
        (poModalMode === 'supplier' ||
          (poModalMode === 'invoice' && invoiceConversionMode === 'A')) ? (
          <Table
            size="small"
            loading={poPreviewLoading}
            pagination={false}
            rowKey={(r) => String(r.itemIndex)}
            dataSource={poPreviewLines}
            rowSelection={{
              selectedRowKeys: selectedPoItemKeys,
              onChange: (keys) => {
                const nextKeys = (keys || []).map(String);
                setSelectedPoItemKeys(nextKeys);
                setPoOrderQtyByIndex((prev) => {
                  const kept = {};
                  nextKeys.forEach((key) => {
                    const idx = Number(key);
                    if (prev[idx] != null && prev[idx] !== '') {
                      kept[idx] = prev[idx];
                    }
                  });
                  return kept;
                });
              },
              getCheckboxProps: (row) => ({
                disabled: !(row.remainingQty > 0),
              }),
            }}
            columns={[
              { title: '品名', dataIndex: 'itemName', key: 'itemName', width: 120, ellipsis: true },
              {
                title: '說明',
                dataIndex: 'description',
                key: 'description',
                ellipsis: true,
                render: (t) => <span style={multilineStyle}>{t || '-'}</span>,
              },
              { title: '單位', dataIndex: 'unit', key: 'unit', width: 72, render: (u) => (u != null && String(u).trim() ? u : '-') },
              { title: '報價數量', dataIndex: 'quoteQuantity', key: 'quoteQuantity', width: 88 },
              {
                title: poModalMode === 'invoice' ? '已開票' : '已上單',
                dataIndex: 'orderedQty',
                key: 'orderedQty',
                width: 72,
              },
              { title: '餘額', dataIndex: 'remainingQty', key: 'remainingQty', width: 72 },
              {
                title: poModalMode === 'invoice' ? '本次轉發票' : '本次上單',
                key: 'thisQty',
                width: 120,
                render: (_, row) => {
                  const selected = selectedPoItemKeys.includes(String(row.itemIndex));
                  const raw = poOrderQtyByIndex[row.itemIndex];
                  return (
                    <InputNumber
                      min={0}
                      max={row.remainingQty}
                      precision={0}
                      disabled={!selected}
                      placeholder=""
                      value={selected && raw != null && raw !== '' ? raw : null}
                      onChange={(v) => {
                        if (v === null || v === undefined || v === '') {
                          setPoOrderQtyByIndex((prev) => {
                            const next = { ...prev };
                            delete next[row.itemIndex];
                            return next;
                          });
                          return;
                        }
                        const n = Math.floor(Number(v) || 0);
                        setPoOrderQtyByIndex((prev) => ({
                          ...prev,
                          [row.itemIndex]: Math.min(Math.max(0, n), row.remainingQty),
                        }));
                      }}
                    />
                  );
                },
              },
            ]}
          />
        ) : null}
        {selectedPoNumber && poModalMode === 'invoice' && invoiceConversionMode === 'B' ? (
          <Table
            size="small"
            loading={poPreviewLoading}
            pagination={false}
            rowKey={(r) => String(r.itemIndex)}
            dataSource={poPreviewLines}
            rowSelection={{
              selectedRowKeys: selectedPoItemKeys,
              onChange: (keys) => {
                const nextKeys = (keys || []).map(String);
                setSelectedPoItemKeys(nextKeys);
                setPoLinePctByIndex((prev) => {
                  const kept = {};
                  nextKeys.forEach((key) => {
                    const idx = Number(key);
                    if (prev[idx] != null && prev[idx] !== '') {
                      kept[idx] = prev[idx];
                    }
                  });
                  return kept;
                });
              },
              getCheckboxProps: (row) => ({
                disabled: !((row.remainingPercentage ?? 100) > 0),
              }),
            }}
            columns={[
              { title: '品名', dataIndex: 'itemName', key: 'itemName', width: 120, ellipsis: true },
              {
                title: '說明',
                dataIndex: 'description',
                key: 'description',
                ellipsis: true,
                render: (t) => <span style={multilineStyle}>{t || '-'}</span>,
              },
              {
                title: '項目金額',
                dataIndex: 'itemValue',
                key: 'itemValue',
                width: 110,
                render: (v) =>
                  moneyFormatter({ amount: Number(v) || 0, currency_code: currentErp.currency }),
              },
              { title: '已轉 %', dataIndex: 'invoicedPercentage', key: 'invoicedPercentage', width: 72 },
              { title: '餘額 %', dataIndex: 'remainingPercentage', key: 'remainingPercentage', width: 72 },
              {
                title: '本次專案佔比 (%)',
                key: 'thisPct',
                width: 140,
                render: (_, row) => {
                  const selected = selectedPoItemKeys.includes(String(row.itemIndex));
                  const raw = poLinePctByIndex[row.itemIndex];
                  return (
                    <InputNumber
                      min={0}
                      max={row.remainingPercentage ?? 100}
                      precision={2}
                      disabled={!selected}
                      placeholder=""
                      value={selected && raw != null && raw !== '' ? raw : null}
                      onChange={(v) => {
                        if (v === null || v === undefined || v === '') {
                          setPoLinePctByIndex((prev) => {
                            const next = { ...prev };
                            delete next[row.itemIndex];
                            return next;
                          });
                          return;
                        }
                        const n = Number(v) || 0;
                        setPoLinePctByIndex((prev) => ({
                          ...prev,
                          [row.itemIndex]: Math.min(Math.max(0, n), row.remainingPercentage ?? 100),
                        }));
                      }}
                    />
                  );
                },
              },
              {
                title: '本次轉出發票金額',
                key: 'transferAmount',
                width: 130,
                render: (_, row) => {
                  const pct = Number(poLinePctByIndex[row.itemIndex]) || 0;
                  const amount = ((Number(row.itemValue) || 0) * pct) / 100;
                  return moneyFormatter({ amount, currency_code: currentErp.currency });
                },
              },
            ]}
          />
        ) : null}
        {selectedPoNumber && poModalMode === 'invoice' && invoiceConversionMode === 'A' ? (
          <p style={{ color: '#1890ff', fontSize: '12px', marginTop: 12 }}>
            ℹ️ 先勾選項目再填「本次轉發票」。空白＝0（不轉換）。餘額 = 報價數量 − 此 P.O 已開票數量總和。可多次轉發票。
          </p>
        ) : null}
        {selectedPoNumber && poModalMode === 'invoice' && invoiceConversionMode === 'B' ? (
          <p style={{ color: '#1890ff', fontSize: '12px', marginTop: 12 }}>
            ℹ️ 先勾選項目再填 %。空白＝0（不轉換）。B 模式：發票該行金額 = <strong>項目金額 × 佔比%</strong>
            。餘額 % = 100 − 已轉 %。Project「整個佔比%」= 發票總額 ÷ 專案總額。
          </p>
        ) : null}
        {selectedPoNumber && poModalMode === 'supplier' ? (
          <p style={{ color: '#1890ff', fontSize: '12px', marginTop: 12 }}>
            ℹ️ 先勾選項目再填「本次上單」。空白＝0（不上單）。餘額 = 報價數量 − 此 P.O 已上單數量總和。可多次上單。
          </p>
        ) : null}
      </Modal>

      <PoNumberSyncModal
        open={poSyncOpen}
        onClose={() => setPoSyncOpen(false)}
        entity={entity}
        documentId={currentErp?._id}
        poOptions={shipQuotePoLines}
        onSuccess={() => dispatch(erp.read({ entity, id: currentErp._id }))}
      />
    </>
  );
}
