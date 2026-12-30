import React, { useEffect, useState, useCallback, useRef } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { createSalesInvoice, getSalesOrderById, getInvoiceSeries, createInvoiceSeries, previewNextInvoiceNo } from '@/services/salesApi';
import DocumentAddressPanel, { loadCustomerAddressDefaults, shippingStateRequired, SHIPPING_STATE_MESSAGE } from './components/DocumentAddressPanel';
import { createEwayBillDraft } from '@/services/ewayBillApi';
import { getItems } from '@/services/itemApi';
import { getCustomers, getCustomer } from '@/services/customerApi';
import SearchableSelect from '@/components/ui/SearchableSelect';
import { PATHS } from '@/routes/paths';
import { numberToWords } from '@/utils/numberToWords';
import toast from 'react-hot-toast';
import { ArrowUp, ArrowDown } from 'lucide-react';
import { useFeatureSettings } from '@/contexts/FeatureSettingsContext';
import { useFinancialYear } from '@/contexts/FinancialYearContext';
import { scanEntryApi } from '@/services/scanEntryApi';
import gridStyles from '@/features/sales/styles/salesOrderItemGrid.module.scss';
import api from '@/services/api';
import GstinStatusWarningModal from '@/features/sales/components/GstinStatusWarningModal';
import FinalTaxInvoiceConfirmModal from '@/features/sales/components/FinalTaxInvoiceConfirmModal';
import { useAuth } from '@/hooks/useAuth';
import { lookupCustomerPrice } from '@/features/sales/customerPriceList/lookupCustomerPrice';
import CustomerPriceSuggestionPanel from '@/features/sales/customerPriceList/CustomerPriceSuggestionPanel';
import {
    formatInvoiceCreatedToast,
    newIdempotencyKey,
    newRequestId,
    prefillInvoiceQtyFromRemaining,
    isUncertainInvoiceCreateFailure,
    resolveWebCreationSource,
} from '@/features/sales/salesInvoiceCreationUi';


function customerIdStr(id) {
    if (!id) return '';
    if (typeof id === 'object') return String(id._id || id.id || '');
    return String(id);
}

function customerDisplayName(c) {
    if (!c) return '';
    return String(c.name || c.company || c.customerName || '').trim();
}

const inp = { padding: '7px 10px', border: '1px solid #d1d5db', borderRadius: 6, fontSize: 13, width: '100%', boxSizing: 'border-box', outline: 'none', background: '#fff', color: '#374151' };
const tableInp = { padding: '7px 10px', border: '1px solid #e5e7eb', borderRadius: 6, fontSize: 13, width: '100%', boxSizing: 'border-box', outline: 'none', background: '#fff', color: '#111827', fontWeight: 600, textAlign: 'center' };
const labelStyle = { display: 'block', fontSize: 11, fontWeight: 700, color: '#6b7280', marginBottom: 4, textTransform: 'uppercase' };
const th = { padding: '8px 10px', textAlign: 'left', color: '#6b7280', fontWeight: 600, borderBottom: '2px solid #e5e7eb', fontSize: 11, textTransform: 'uppercase', background: '#f9fafb' };
const td = { padding: '8px 10px', borderBottom: '1px solid #f3f4f6', fontSize: 13 };
const lbl = { fontSize: '11px', color: '#64748b', display: 'block', marginBottom: '4px', fontWeight: 600, textTransform: 'uppercase' };

// E-Way Bill threshold (CGST Rule 138) — invoices at/above this need an EWB.
const EWAY_BILL_THRESHOLD = 50000;

const BLANK_ITEM = () => ({
    itemId: '',
    salesOrderLineId: null,
    itemCode: '',
    itemName: '',
    modelNo: '',
    description: '',
    additionalNotes: '',
    hsnCode: '',
    uom: 'NOS',
    qty: '',
    rate: '',
    gstRate: 18,
    discountPercent: 0,
    saleType: 'MANUFACTURED_SALE'
});

const Section = ({ title, children }) => (
    <div style={{ background: '#fff', border: '1px solid #e5e7eb', borderRadius: 12, padding: '18px 20px', marginBottom: 16, boxShadow: '0 1px 3px rgba(0,0,0,0.05)' }}>
        <h3 style={{ margin: '0 0 14px', fontSize: 13, fontWeight: 700, color: '#374151', textTransform: 'uppercase', letterSpacing: '0.05em', borderBottom: '1px solid #f3f4f6', paddingBottom: 10 }}>{title}</h3>
        {children}
    </div>
);
const Grid = ({ cols = 3, children }) => <div style={{ display: 'grid', gridTemplateColumns: `repeat(${cols}, 1fr)`, gap: 12 }}>{children}</div>;
const Field = ({ label, children, style = {} }) => <div style={style}><label style={labelStyle}>{label}</label>{children}</div>;

const AddSeriesModal = ({ isOpen, onClose, onSave }) => {
    const [submitting, setSubmitting] = useState(false);
    const [data, setData] = useState({
        seriesName: '',
        financialYear: '2025-26',
        prefix: '',
        startNumber: 1,
        padLength: 5,
        gstApplicable: true,
        isDefault: false,
        documentType: 'Tax Invoice'
    });

    if (!isOpen) return null;

    const handleSave = async () => {
        if (!data.seriesName || !data.financialYear || !data.prefix) return toast.error('Name, FY and Prefix are required');
        setSubmitting(true);
        try {
            const res = await createInvoiceSeries(data);
            toast.success('Series created!');
            onSave(res);
            onClose();
        } catch (e) {
            toast.error(e.response?.data?.message || 'Failed to create series');
        } finally {
            setSubmitting(false);
        }
    };

    return (
        <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.5)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 1000, backdropFilter: 'blur(4px)' }}>
            <div style={{ background: '#fff', padding: 24, borderRadius: 12, width: 450, boxShadow: '0 20px 25px -5px rgba(0,0,0,0.1)' }}>
                <h3 style={{ margin: '0 0 20px', fontSize: 16, fontWeight: 700 }}>+ Create New Invoice Series</h3>
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 16 }}>
                    <Field label="Series Name *" style={{ gridColumn: 'span 2' }}>
                        <input value={data.seriesName} onChange={e => setData(p => ({ ...p, seriesName: e.target.value }))} style={inp} placeholder="e.g. GST/SALE" />
                    </Field>
                    <Field label="Prefix (Unique) *">
                        <input value={data.prefix} onChange={e => setData(p => ({ ...p, prefix: e.target.value }))} style={inp} placeholder="GST" />
                    </Field>
                    <Field label="Financial Year *">
                        <input value={data.financialYear} onChange={e => setData(p => ({ ...p, financialYear: e.target.value }))} style={inp} placeholder="2025-26" />
                    </Field>
                    <Field label="Start Number">
                        <input type="number" value={data.startNumber} onChange={e => setData(p => ({ ...p, startNumber: e.target.value }))} style={inp} />
                    </Field>
                    <Field label="Digits Padding">
                        <input type="number" value={data.padLength} onChange={e => setData(p => ({ ...p, padLength: e.target.value }))} style={inp} />
                    </Field>
                    <label style={{ gridColumn: 'span 2', display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer', fontSize: 13, marginTop: 4 }}>
                        <input type="checkbox" checked={data.gstApplicable} onChange={e => setData(p => ({ ...p, gstApplicable: e.target.checked }))} style={{ width: 16, height: 16 }} />
                        <span style={{ fontWeight: 600 }}>GST Applicable (Enabled by default)</span>
                    </label>
                    <Field label="Document Type *" style={{ gridColumn: 'span 2' }}>
                        <select 
                            value={data.documentType} 
                            onChange={e => {
                                const val = e.target.value;
                                setData(p => ({ 
                                    ...p, 
                                    documentType: val, 
                                    gstApplicable: val === 'Estimate' ? false : p.gstApplicable 
                                }));
                            }} 
                            style={{ ...inp, fontWeight: 700 }}
                        >
                            <option value="Tax Invoice">Tax Invoice</option>
                            <option value="Estimate">Estimate (Non-GST)</option>
                        </select>
                    </Field>
                </div>
                <div style={{ marginTop: 24, display: 'flex', gap: 12, justifyContent: 'flex-end' }}>
                    <button onClick={() => { if (window.confirm('Discard changes?')) onClose(); }} style={{ padding: '8px 16px', background: '#f1f5f9', border: 'none', borderRadius: 7, cursor: 'pointer', fontWeight: 600 }}>Cancel</button>
                    <button onClick={handleSave} disabled={submitting} style={{ padding: '8px 24px', background: '#0d9488', color: '#fff', border: 'none', borderRadius: 7, cursor: 'pointer', fontWeight: 700 }}>
                        {submitting ? 'Creating...' : 'ADD & CONTINUE'}
                    </button>
                </div>
            </div>
        </div>
    );
};

function isEstimateSeriesDoc(s) {
    return s?.isEstimate === true || s?.documentType === 'Estimate';
}

/** Credit Note / Debit Note / Delivery Challan have dedicated modules — never in Tax Invoice series dropdown. */
function isSeparateModuleSeriesDoc(s) {
    const dt = String(s?.documentType || '');
    return dt === 'Credit Note' || dt === 'Debit Note' || dt === 'Delivery Challan';
}

/** New Tax Invoice screen: Estimate + Tax Invoice series only (metadata-based, not name hard-coding). */
function isInvoiceFormEligibleSeries(s) {
    return !isSeparateModuleSeriesDoc(s);
}

export default function SalesInvoiceFormPage({ listMode = 'invoice' }) {
    const isEstimateForm = listMode === 'estimate';
    const navigate = useNavigate();
    const [searchParams] = useSearchParams();
    const { isFeatureEnabled } = useFeatureSettings();
    const { selectedFY } = useFinancialYear();
    const { hasPermission, user } = useAuth();
    const scanEntryEnabled = isFeatureEnabled('accounting.enableAiSmartImport');
    const soId = searchParams.get('soId') || searchParams.get('sold');
    const [saving, setSaving] = useState(false);
    const [checkingCreate, setCheckingCreate] = useState(false);
    const [showFinalConfirmModal, setShowFinalConfirmModal] = useState(false);
    const [gstWarning, setGstWarning] = useState(null);
    const [gstSnapshot, setGstSnapshot] = useState(null);
    const [gstBusy, setGstBusy] = useState(false);
    const pendingSubmitRef = useRef(false);
    const gstDecisionRef = useRef(null); // { confirmedB2c, override }
    const [uploadingScan, setUploadingScan] = useState(false);
    const [seriesList, setSeriesList] = useState([]);
    const [previewInvoiceNo, setPreviewInvoiceNo] = useState('');
    /** Sales Order series to apply once Tax Invoice series list is ready */
    const soSeriesPrefRef = useRef({ id: '', name: '' });
    const idempotencyKeyRef = useRef(newIdempotencyKey());
    const requestIdRef = useRef(newRequestId());
    const createdInvoiceIdRef = useRef(null);
    const submitLockRef = useRef(false);

    // Fetch accurate next invoice number from backend (self-healing sync)
    const fetchPreviewNo = async (seriesId) => {
        if (!seriesId) { setPreviewInvoiceNo(''); return; }
        try {
            const res = await previewNextInvoiceNo(seriesId, 'SalesInvoice');
            setPreviewInvoiceNo(res.nextInvoiceNo || '');
        } catch { setPreviewInvoiceNo(''); }
    };
    const [showAddSeries, setShowAddSeries] = useState(false);
    const [form, setForm] = useState({
        invoiceDate: new Date().toISOString().slice(0, 10),
        seriesId: '',
        soId: soId || '',
        soNumber: '',
        orderType: '',
        dispatchThrough: '',
        buyerOrderNo: '',
        buyerOrderDate: '',
        paymentDueDate: '',
        customerName: '',
        customerId: '',
        customerGstin: '',
        customerPhone: '',
        billingState: '',
        billingStateCode: '',
        shippingAddress: '',
        shippingAddressSnapshot: null,
        shippingAddressSource: '',
        shippingCity: '',
        shippingState: '',
        shippingStateCode: '',
        shippingPostalCode: '',
        shippingCountry: 'India',
        shippingGstin: '',
        shippingPhone: '',
        gstType: 'CGST / SGST',
        placeOfSupply: '',
        paymentType: 'Credit',
        paymentTerms: '',
        gstApplicable: true,
        freightGstRate: 0,
        referralDetails: {
            sourceType: 'Direct',
            salespersonId: null,
            distributorId: null,
            incentiveApplicable: false,
            incentiveType: 'Percentage of sales',
            incentiveValue: 0,
        },
        remarks: '',
        items: [BLANK_ITEM()],
    });

    const [allItems, setAllItems] = useState([]);
    const [priceHints, setPriceHints] = useState({});
    const [allCustomers, setAllCustomers] = useState([]);

    useEffect(() => {
        // Pre-load all active items (inclusive of all saleable categories)
        getItems({ limit: 5000, active: true }).then(res => {
            const list = res?.data || res?.results || res || [];
            if (Array.isArray(list)) {
                const sorted = [...list].sort((a, b) => new Date(b.createdAt || 0) - new Date(a.createdAt || 0));
                setAllItems(sorted);
            }
        }).catch(e => console.error('Error loading items:', e));

        // Customer list API enforces limit <= 100 — page until complete.
        (async () => {
            try {
                const pageSize = 100;
                let page = 1;
                let all = [];
                let totalPages = 1;
                do {
                    const res = await getCustomers({ limit: pageSize, page });
                    const list = res?.results || res?.data || [];
                    if (Array.isArray(list) && list.length) all = all.concat(list);
                    totalPages = Number(res?.totalPages) || page;
                    if (!Array.isArray(list) || list.length < pageSize) break;
                    page += 1;
                } while (page <= totalPages && page <= 50);
                setAllCustomers(all);
            } catch (e) {
                console.error('Error loading customers:', e);
            }
        })();
    }, []);

    useEffect(() => {
        const state = (form.billingState || '').trim().toLowerCase();
        const code = (form.billingStateCode || '').trim();
        const isMH = state === 'maharashtra' || code === '27';
        const newGst = isMH ? 'CGST / SGST' : ((state || code) ? 'IGST' : form.gstType);
        if (newGst !== form.gstType) setF('gstType', newGst);
    }, [form.billingState, form.billingStateCode]);

    const loadSeries = useCallback(() => {
        getInvoiceSeries({ active: true }).then(async s => {
            const all = s || [];
            const list = isEstimateForm
                ? all.filter(isEstimateSeriesDoc)
                : all.filter(isInvoiceFormEligibleSeries);
            setSeriesList(list);

            // From Sales Order: inherit SO series only when it is valid for this form mode.
            // Tax Invoice path still does not auto-inherit Estimate (prefer Tax Invoice default);
            // Estimate remains selectable in the dropdown for intentional Estimate create.
            if (soId) {
                const prefId = String(soSeriesPrefRef.current.id || '').trim();
                const prefName = String(soSeriesPrefRef.current.name || '').trim().toLowerCase();
                let match = null;
                if (prefId) {
                    match = list.find((x) => String(x._id) === prefId) || null;
                }
                if (!match && prefName) {
                    match = list.find(
                        (x) => String(x.seriesName || '').trim().toLowerCase() === prefName
                    ) || null;
                }
                if (match) {
                    const matchId = String(match._id);
                    const gstOn = isEstimateForm
                        ? false
                        : (match.gstApplicable !== undefined ? match.gstApplicable !== false : true);
                    setForm((p) => {
                        if (String(p.seriesId || '') === matchId) return p;
                        return { ...p, seriesId: matchId, gstApplicable: p.gstApplicable !== undefined ? p.gstApplicable : gstOn };
                    });
                    await fetchPreviewNo(matchId);
                    return;
                }

                if (!isEstimateForm) {
                    // SO was on Estimate (or unknown) series — clear invalid inheritance; use Tax Invoice default if configured.
                    const taxDefault = list.find((x) => x.isDefaultForTaxInvoice) || null;
                    if (taxDefault) {
                        const matchId = String(taxDefault._id);
                        const gstOn = taxDefault.gstApplicable !== undefined ? taxDefault.gstApplicable !== false : true;
                        setForm((p) => ({ ...p, seriesId: matchId, gstApplicable: gstOn }));
                        await fetchPreviewNo(matchId);
                    } else {
                        setForm((p) => {
                            const stillValid = list.some((x) => String(x._id) === String(p.seriesId || ''));
                            return stillValid ? p : { ...p, seriesId: '' };
                        });
                        setPreviewInvoiceNo('');
                        toast.error(
                            'Please select ESTIMATE or a Tax Invoice series (e.g. JU/SALES). Credit Note uses its own form.',
                            { id: 'inv-series-required' }
                        );
                    }
                }
                return;
            }

            if (!form.seriesId && list.length > 0) {
                const autoSelect = isEstimateForm
                    ? (list.find((x) => x.isDefault) || list[0])
                    : list.find((x) => x.isDefaultForTaxInvoice);
                if (autoSelect) {
                    const gstOn = isEstimateForm
                        ? false
                        : (autoSelect.gstApplicable !== undefined ? autoSelect.gstApplicable : true);
                    setForm((p) => ({ ...p, seriesId: String(autoSelect._id), gstApplicable: gstOn }));
                    await fetchPreviewNo(autoSelect._id);
                } else {
                    toast.error(
                        isEstimateForm
                            ? 'Please create an active Estimate series in Invoice Series master.'
                            : 'Please set default series in Series Master.',
                        { id: 'inv-no-default' }
                    );
                }
            }
        }).catch(() => { });
    }, [form.seriesId, soId, isEstimateForm]);

    useEffect(() => {
        loadSeries();
    }, [loadSeries]);

    useEffect(() => {
        if (!soId) return;
        getSalesOrderById(soId).then(so => {
            // Inherit series from the Sales Order — so.seriesId may be populated (object) or raw id.
            const soSeries = so.seriesId && typeof so.seriesId === 'object' ? so.seriesId : null;
            const soSeriesId = String(soSeries?._id || so.seriesId || '').trim();
            const soSeriesName = String(
                soSeries?.seriesName || so.seriesName || ''
            ).trim();
            const soSeriesIsEstimate = isEstimateSeriesDoc(soSeries)
                || String(soSeriesName).toLowerCase() === 'estimate';

            // Tax Invoice form: never inherit Estimate series (hidden stale id caused today's incident).
            // Estimate form: may inherit Estimate series.
            const mayInheritSeries = isEstimateForm
                ? (soSeriesIsEstimate || !soSeriesId)
                : !soSeriesIsEstimate;
            const inheritSeriesId = mayInheritSeries ? soSeriesId : '';
            soSeriesPrefRef.current = mayInheritSeries
                ? { id: soSeriesId, name: soSeriesName }
                : { id: '', name: '' };

            if (inheritSeriesId) fetchPreviewNo(inheritSeriesId);
            else if (!isEstimateForm) setPreviewInvoiceNo('');

            setForm(p => ({
                ...p,
                soId,
                soNumber: so.soNumber,
                seriesId: inheritSeriesId || (isEstimateForm ? p.seriesId : ''),
                customerName: so.customerName || customerDisplayName(so.customerId) || '',
                customerId: customerIdStr(so.customerId),
                customerGstin: so.customerGstin || '',
                customerPhone: so.customerPhone || '',
                billingAddress: so.billingAddress || '',
                billingState: so.customerState || '',
                billingStateCode: so.customerStateCode || '',
                shippingAddress: so.shippingAddress || '',
                // Ship To defaults to the Sales Order snapshot (editable for this invoice only)
                shippingAddressSnapshot: so.shippingAddressSnapshot || null,
                shippingAddressSource: so.shippingAddressSource || '',
                gstType: so.gstType || 'CGST / SGST',
                gstApplicable: isEstimateForm
                    ? false
                    : (so.gstApplicable !== undefined ? so.gstApplicable : true),
                buyerOrderNo: so.customerPO || '',
                buyerOrderDate: so.customerPODate ? so.customerPODate.slice(0, 10) : '',
                paymentType: so.paymentType || 'Credit',
                remarks: so.remarks || '',
                freightAmount: so.freightAmount || '',
                freightGstRate: so.freightGstRate || 0,
                referralDetails: so.referralDetails || {
                    sourceType: 'Direct',
                    salespersonId: null,
                    distributorId: null,
                    incentiveApplicable: false,
                    incentiveType: 'Percentage of sales',
                    incentiveValue: 0,
                },
                items: so.items?.length ? so.items.map(i => {
                    const lineBilling = (so.billingState?.lines || []).find(
                        (l) => String(l.lineId) === String(i._id)
                    );
                    const remaining = lineBilling != null
                        ? Number(lineBilling.remainingQty)
                        : Number(i.qty) || 0;
                    return {
                    itemId: i.itemId || null,
                    salesOrderLineId: i._id || null,
                    itemCode: i.itemCode || i.code || i.sku || '', 
                    itemName: i.itemName || i.name || '', 
                    modelNo: i.modelNo || '', 
                    description: i.description || i.productDescription || i.itemName || i.name || '',
                    additionalNotes: i.additionalNotes || i.itemNotes || i.notes || i.addNotes || i.remark || '', 
                    hsnCode: i.hsnCode || '', 
                    uom: i.uom || 'NOS', 
                    qty: prefillInvoiceQtyFromRemaining(remaining),
                    rate: i.rate || '', 
                    gstRate: so.gstApplicable === false ? 0 : (i.gstRate || 18), 
                    discountPercent: 0,
                    saleType: i.saleType || 'MANUFACTURED_SALE'
                };
                }).filter((row) => Number(row.qty) > 0) : [BLANK_ITEM()],
            }));
            Promise.all(
                (so.items || [])
                    .map((i) => {
                        const lineBilling = (so.billingState?.lines || []).find(
                            (l) => String(l.lineId) === String(i._id)
                        );
                        const remaining = lineBilling != null
                            ? Number(lineBilling.remainingQty)
                            : Number(i.qty) || 0;
                        const qty = prefillInvoiceQtyFromRemaining(remaining);
                        return { itemId: i.itemId, qty };
                    })
                    .filter((row) => Number(row.qty) > 0)
                    .map(async (row, idx) => {
                        if (!row.itemId || !so.customerId) return null;
                        const hint = await lookupCustomerPrice({
                            customerId: so.customerId,
                            itemId: row.itemId,
                            qty: row.qty,
                            date: so.soDate,
                        });
                        return hint ? [idx, hint] : null;
                    })
            ).then((pairs) => {
                setPriceHints(Object.fromEntries(pairs.filter(Boolean)));
            });

            // Series list may already be loaded — re-apply only a form-valid series.
            getInvoiceSeries({ active: true }).then(async (all) => {
                const list = isEstimateForm
                    ? (all || []).filter(isEstimateSeriesDoc)
                    : (all || []).filter(isInvoiceFormEligibleSeries);
                setSeriesList(list);
                let match = inheritSeriesId
                    ? list.find((x) => String(x._id) === inheritSeriesId) || null
                    : null;
                if (!match && mayInheritSeries && soSeriesName) {
                    const nameKey = soSeriesName.toLowerCase();
                    match = list.find(
                        (x) => String(x.seriesName || '').trim().toLowerCase() === nameKey
                    ) || null;
                }
                if (!match && !isEstimateForm) {
                    match = list.find((x) => x.isDefaultForTaxInvoice) || null;
                }
                if (match) {
                    const matchId = String(match._id);
                    setForm((p) => ({ ...p, seriesId: matchId }));
                    await fetchPreviewNo(matchId);
                } else if (!isEstimateForm) {
                    setForm((p) => {
                        const stillValid = list.some((x) => String(x._id) === String(p.seriesId || ''));
                        return stillValid ? p : { ...p, seriesId: '' };
                    });
                    setPreviewInvoiceNo('');
                }
            }).catch(() => {});
        }).catch(() => toast.error('Failed to load SO details'));
    }, [soId, isEstimateForm]);

    const setF = (k, v) => setForm(p => ({ ...p, [k]: v }));
    const setItem = (i, k, v) => setForm(p => ({
        ...p,
        items: p.items.map((item, idx) => (idx === i ? { ...item, [k]: v } : item))
    }));
    const addItem = () => setForm(p => ({ ...p, items: [...p.items, BLANK_ITEM()] }));
    const removeItem = (i) => setForm(p => ({ ...p, items: p.items.filter((_, idx) => idx !== i) }));

    const applyCustomerPriceHint = async (index, itemId, qty, { applyRate } = {}) => {
        if (!form.customerId || !itemId) return;
        const hint = await lookupCustomerPrice({
            customerId: form.customerId,
            itemId,
            qty,
            date: form.invoiceDate,
        });
        if (!hint) return;
        setPriceHints((p) => ({ ...p, [index]: hint }));
        if (!applyRate) return;
        if (hint.priority !== 1 && hint.priority !== 2) return;
        if (hint.suggestedRate == null) return;
        setForm((p) => ({
            ...p,
            items: p.items.map((item, idx) => (
                idx === index ? { ...item, rate: hint.suggestedRate } : item
            )),
        }));
    };

    const handleItemSelect = (val, index) => {
        const selected = allItems.find(it => it._id === val);
        if (!selected) return;
        const existing = form.items[index];
        const lockRate = Boolean(soId && existing?.salesOrderLineId);
        let qtyKept = existing?.qty || 1;
        setForm(p => {
            const items = p.items.map((item, idx) => {
                if (idx !== index) return item;
                qtyKept = item.qty || 1;
                const rate = lockRate
                    ? item.rate
                    : (selected.standardRate || selected.rate || selected.sellingPrice || selected.salesPrice || 0);
                return {
                    ...item,
                    itemId: selected._id,
                    itemCode: selected.itemCode || selected.code || '',
                    itemName: selected.itemName || selected.name || '',
                    description: selected.description || selected.productDescription || selected.itemName || selected.name || '',
                    modelNo: selected.modelNo || '',
                    hsnCode: selected.hsnCode || '',
                    uom: selected.uom || 'NOS',
                    rate,
                    gstRate: selected.taxRate || selected.salesGst || selected.gstRate || 18,
                    qty: item.qty || 1,
                    additionalNotes: item.additionalNotes || '',
                    saleType: selected.itemCategory === 'TRADING' ? 'TRADING_SALE' : 'MANUFACTURED_SALE'
                };
            });
            return { ...p, items };
        });
        applyCustomerPriceHint(index, val, qtyKept, { applyRate: !lockRate });
    };

    const resolveGstForForm = async ({ forceRefresh = false, customerId, gstin, invoiceDate } = {}) => {
        const cid = customerId || form.customerId;
        const g = gstin || form.customerGstin;
        const d = invoiceDate || form.invoiceDate;
        if (!g || String(g).trim().length < 15) {
            setGstWarning(null);
            setGstSnapshot(null);
            return null;
        }
        try {
            setGstBusy(true);
            const { data } = await api.post('/gst-verification/resolve-transaction', {
                customerId: cid,
                gstin: g,
                transactionDate: d,
                documentType: 'Sales Invoice',
                forceRefresh,
            });
            const res = data?.data;
            if (!res) return null;
            const snap = {
                gstinUsed: res.gstin,
                gstLegalNameSnapshot: res.verification?.legalName || '',
                gstTradeNameSnapshot: res.verification?.tradeName || '',
                gstStatusSnapshot: res.currentPortalStatus || '',
                gstStatusOnTransactionDate: res.statusOnTransactionDate || '',
                gstRegistrationTypeSnapshot: res.verification?.registrationType || '',
                gstTreatmentSnapshot: res.recommendedGSTTreatment || '',
                gstr1CategorySnapshot: res.recommendedReturnCategory || '',
                cancellationDateSnapshot: res.cancellationDate || null,
                verificationDateSnapshot: res.verification?.fetchedAt || null,
                verificationProviderSnapshot: res.verification?.providerName || '',
                gstHistoryId: res.sourceHistoryId || null,
                decisionReason: res.resolutionReason || '',
                manualOverride: false,
                overrideReason: '',
            };
            setGstSnapshot(snap);
            if (res.statusOnTransactionDate === 'Cancelled' || res.requiresUserConfirmation) {
                setGstWarning({ ...res, invoiceDate: d });
            } else {
                setGstWarning(null);
            }
            return res;
        } catch (e) {
            // Provider absent / permission — do not block invoice; no false cancellation
            console.warn('[GST verify]', e?.response?.data?.message || e.message);
            return null;
        } finally {
            setGstBusy(false);
        }
    };

    const handleCustomerSelect = async (customerId) => {
        const selected = allCustomers.find(c => customerIdStr(c._id || c.id) === customerIdStr(customerId));
        if (!selected) return;

        try {
            // Fetch full customer details to get referral info
            const fullCustomer = await getCustomer(customerId);
            setForm(p => ({
                ...p,
                customerName: customerDisplayName(fullCustomer),
                customerId: customerIdStr(customerId),
                customerGstin: fullCustomer.gstin || fullCustomer.gstNumber || '',
                customerPhone: fullCustomer.mobile || '',
                billingAddress: fullCustomer.billingAddress || '',
                billingState: fullCustomer.state || '',
                billingStateCode: fullCustomer.stateCode || '',
                shippingAddress: fullCustomer.shippingAddress || fullCustomer.billingAddress || '',
                referralDetails: fullCustomer.referralDetails || {
                    sourceType: 'Direct',
                    salespersonId: null,
                    distributorId: null,
                    incentiveApplicable: false,
                    incentiveType: 'Percentage of sales',
                    incentiveValue: 0,
                }
            }));
            // Bill To = Customer Master primary; Ship To = default shipping / Secondary / Billing (read-only lookup)
            const addr = await loadCustomerAddressDefaults(customerId);
            if (addr) setForm(p => ({ ...p, ...addr }));
            await resolveGstForForm({
                customerId,
                gstin: fullCustomer.gstin || fullCustomer.gstNumber || '',
                invoiceDate: form.invoiceDate,
            });
        } catch (error) {
            toast.error('Failed to load customer details');
        }
    };

    // Live totals
    const isIGST = form.gstType === 'IGST';
    const gstApplicable = form.gstApplicable !== false;

    const processedItems = form.items.map(item => {
        const qty = Number(item.qty) || 0;
        const rate = Number(item.rate) || 0;
        const gross = qty * rate;
        const disc = Number(item.discountPercent) || 0;
        const discAmt = Math.round(gross * disc / 100 * 100) / 100;
        const taxable = gross - discAmt;
        const gstRate = gstApplicable ? (Number(item.gstRate) || 18) : 0;
        const cgstAmt = isIGST ? 0 : Math.round(taxable * gstRate / 2 / 100 * 100) / 100;
        const igstAmt = isIGST ? Math.round(taxable * gstRate / 100 * 100) / 100 : 0;
        return { ...item, gross, discAmt, taxable, cgstAmt, igstAmt, lineTotal: taxable + (gstApplicable ? (isIGST ? igstAmt : cgstAmt * 2) : 0) };
    });
    const totalItemTaxable = processedItems.reduce((s, i) => s + i.taxable, 0);
    const totalItemGst = gstApplicable ? processedItems.reduce((s, i) => s + (isIGST ? i.igstAmt : i.cgstAmt * 2), 0) : 0;

    const freight = Number(form.freightAmount) || 0;
    
    // Add freight to taxable amount
    const totalTaxable = totalItemTaxable + freight;

    // Use first item's GST rate if available, else default to 18
    const freightGstRate = gstApplicable ? (Number(form.freightGstRate) || (processedItems[0]?.gstRate || 18)) : 0;
    const freightGst = gstApplicable ? Math.round(freight * freightGstRate / 100 * 100) / 100 : 0;

    const totalGst = totalItemGst + freightGst;
    
    const grandTotal = totalTaxable + totalGst;
    const roundedTotal = Math.round(grandTotal);

    // ── Keyboard Navigation ───────────────────────────────────────────────
    const handleRowKeyDown = (e, rowIdx, colIdx) => {
        if (e.key === 'ArrowDown') {
            const next = document.querySelector(`[data-row="${rowIdx + 1}"][data-col="${colIdx}"]`);
            if (next) {
                e.preventDefault();
                next.focus();
            } else if (rowIdx === form.items.length - 1 && form.items[rowIdx].itemId) {
                addItem();
            }
        } else if (e.key === 'ArrowUp') {
            const prev = document.querySelector(`[data-row="${rowIdx - 1}"][data-col="${colIdx}"]`);
            if (prev) {
                e.preventDefault();
                prev.focus();
            }
        } else if (e.key === 'Enter') {
            const nextColTargets = [1, 3, 4, 5, 6, 7]; // Inputs only (Disc%/GST% hidden from row UI; values still in form/calc)
            const currentTargetIdx = nextColTargets.indexOf(colIdx);
            
            if (currentTargetIdx < nextColTargets.length - 1) {
                const nextCol = document.querySelector(`[data-row="${rowIdx}"][data-col="${nextColTargets[currentTargetIdx + 1]}"]`);
                if (nextCol) {
                    e.preventDefault();
                    nextCol.focus();
                }
            } else {
                if (rowIdx < form.items.length - 1) {
                    const nextRowCol1 = document.querySelector(`[data-row="${rowIdx + 1}"][data-col="1"]`);
                    if (nextRowCol1) {
                        e.preventDefault();
                        nextRowCol1.focus();
                    }
                } else {
                    addItem();
                }
            }
        }
    };

    /**
     * Step 1: Validate form & GSTIN status, then open the mandatory Final Confirmation Modal.
     * NEVER directly calls POST /api/v1/sales-invoices.
     */
    const handleOpenFinalConfirm = async () => {
        if (submitLockRef.current || saving || checkingCreate) return;
        if (createdInvoiceIdRef.current) {
            toast.error('This invoice was already created. Open the invoice instead of creating another.');
            navigate(PATHS.SALES.INVOICE_DETAIL(createdInvoiceIdRef.current), { replace: true });
            return;
        }

        if (!form.seriesId) {
            return toast.error(
                isEstimateForm
                    ? '⚠️ Please select an Estimate series. The estimate number is generated from the selected series.'
                    : 'Please select ESTIMATE or a Tax Invoice series (e.g. JU/SALES).'
            );
        }

        const selectedSeries = seriesList.find((s) => String(s._id) === String(form.seriesId));
        const seriesInDropdown = Boolean(selectedSeries);
        const isEstimate = isEstimateSeriesDoc(selectedSeries);
        // Invoice create screen: only Estimate + Tax Invoice series (never Credit Note / Debit / Challan).
        if (!isEstimateForm) {
            if (!seriesInDropdown || isSeparateModuleSeriesDoc(selectedSeries)) {
                return toast.error(
                    'Please select ESTIMATE or a Tax Invoice series. Credit Note uses its dedicated form.'
                );
            }
        }
        if (isEstimate && form.gstApplicable === true) {
            return toast.error('Estimate document is non-GST document and cannot be included in GSTR-1 or GSTR-3B. Please disable GST or use a Tax Invoice series.');
        }

        if (!form.customerName) {
            return toast.error('Customer name is required');
        }
        if (shippingStateRequired(form.shippingAddressSource, form.shippingAddressSnapshot)) {
            return toast.error(SHIPPING_STATE_MESSAGE);
        }
        if (form.items.some(i => !i.itemName || !i.qty || !i.rate)) {
            return toast.error('All items need name, qty, and rate');
        }

        if (form.customerGstin && String(form.customerGstin).length >= 15) {
            const res = await resolveGstForForm({ forceRefresh: false });
            const decided = gstDecisionRef.current;
            const confirmedB2c = decided?.confirmedB2c || ['B2C', 'B2CS', 'B2CL'].includes(String(gstSnapshot?.gstr1CategorySnapshot || ''));
            const overridden = decided?.override || gstSnapshot?.manualOverride;
            if (res && (res.statusOnTransactionDate === 'Cancelled' || res.requiresUserConfirmation) && !overridden && !confirmedB2c) {
                pendingSubmitRef.current = true;
                setGstWarning({ ...res, invoiceDate: form.invoiceDate });
                return;
            }
        }

        setShowFinalConfirmModal(true);
    };

    /**
     * Step 2: Called ONLY after user ticks confirmation checkbox and clicks
     * CONFIRM CREATE TAX INVOICE inside FinalTaxInvoiceConfirmModal.
     */
    const handleSubmit = async () => {
        if (submitLockRef.current || saving || checkingCreate) return;
        if (createdInvoiceIdRef.current) {
            toast.error('This invoice was already created. Open the invoice instead of creating another.');
            navigate(PATHS.SALES.INVOICE_DETAIL(createdInvoiceIdRef.current), { replace: true });
            return;
        }
        submitLockRef.current = true;
        setSaving(true);

        const selectedSeries = seriesList.find((s) => String(s._id) === String(form.seriesId));
        const isEstimate = isEstimateSeriesDoc(selectedSeries);
        // Intentional Estimate from Tax Invoice screen: series metadata + estimateOnly/documentKind (backend verifies series).
        const creatingEstimate = isEstimateForm || isEstimate;

        try {
            const requestId = requestIdRef.current;
            const payload = {
                ...form,
                gstApplicable: isEstimate ? false : gstApplicable,
                gstVerificationSnapshot: gstSnapshot || undefined,
                creationSource: resolveWebCreationSource({ soId: form.soId || soId }),
                creationRoute: creatingEstimate
                    ? (soId ? '/sales/estimates/new?soId' : '/sales/estimates/new')
                    : (soId ? '/sales/invoices/new?soId' : '/sales/invoices/new'),
                documentKind: creatingEstimate ? 'estimate' : 'tax_invoice',
                estimateOnly: creatingEstimate ? true : undefined,
                sourceDocumentType: (form.soId || soId) ? 'SalesOrder' : '',
                sourceDocumentId: form.soId || soId || null,
                sourceDocumentNumber: form.soNumber || '',
                idempotencyKey: idempotencyKeyRef.current,
                requestId,
                // RULE C + FINAL CONFIRMATION: backend requires both flags for SO-linked Tax Invoice create
                explicitInvoiceCreate: true,
                invoiceConfirmation: true,
                confirmationChannel: 'WEB_FINAL_CONFIRMATION',
                items: processedItems.map(i => {
                    const itemGstRate = gstApplicable ? (Number(i.gstRate) || 18) : 0;
                    return {
                        itemId: i.itemId,
                        salesOrderLineId: i.salesOrderLineId || null,
                        itemCode: i.itemCode,
                        itemName: i.itemName,
                        modelNo: i.modelNo,
                        description: i.description,
                        additionalNotes: i.additionalNotes,
                        hsnCode: i.hsnCode,
                        uom: i.uom,
                        qty: Number(i.qty),
                        rate: Number(i.rate),
                        saleType: i.saleType || 'MANUFACTURED_SALE',
                        gstRate: itemGstRate,
                        discountPercent: Number(i.discountPercent) || 0,
                        discountAmount: Number(i.discAmt) || 0,
                        taxableAmount: Number(i.taxable) || 0,
                        cgstRate: isIGST ? 0 : itemGstRate / 2,
                        cgstAmount: gstApplicable ? (Number(i.cgstAmt) || 0) : 0,
                        sgstRate: isIGST ? 0 : itemGstRate / 2,
                        sgstAmount: gstApplicable ? (Number(i.cgstAmt) || 0) : 0,
                        igstRate: isIGST ? itemGstRate : 0,
                        igstAmount: gstApplicable ? (Number(i.igstAmt) || 0) : 0,
                        totalAmount: Number(i.lineTotal) || 0,
                    };
                }),
                totalQty: form.items.reduce((acc, i) => acc + (Number(i.qty) || 0), 0),
                subTotal: totalItemTaxable,
                totalTaxableAmount: totalTaxable,
                totalCgst: isIGST ? 0 : totalGst / 2,
                totalSgst: isIGST ? 0 : totalGst / 2,
                totalIgst: isIGST ? totalGst : 0,
                totalGst: totalGst,
                freightAmount: freight,
                freightGstAmount: freightGst,
                grandTotal: grandTotal,
                roundedTotal: roundedTotal,
                roundOff: Number((roundedTotal - grandTotal).toFixed(2)),
                amountInWords: numberToWords(roundedTotal)
            };
            const postOnce = () => createSalesInvoice(payload, {
                idempotencyKey: idempotencyKeyRef.current,
                requestId: requestIdRef.current,
            });
            let resBody;
            try {
                resBody = await postOnce();
            } catch (firstErr) {
                if (!isUncertainInvoiceCreateFailure(firstErr)) throw firstErr;
                setCheckingCreate(true);
                toast('Checking whether the invoice was created...', { icon: '🔎', duration: 6000 });
                resBody = await postOnce();
            }
            const inv = resBody?.data || resBody;
            if (inv?._id) createdInvoiceIdRef.current = inv._id;
            if (resBody?.soOverInvoice?.overInvoiced) {
                const msg =
                    resBody.warning ||
                    resBody.soOverInvoice.warnings?.[0]?.message ||
                    'Warning: Invoice quantity exceeds Sales Order remaining quantity.';
                toast(msg, { icon: '⚠️', duration: 8000 });
            }
            const createdByName = inv?.createdByName || user?.name || user?.username || '';
            setShowFinalConfirmModal(false);
            toast.success(formatInvoiceCreatedToast(inv?.invoiceNumber || inv?.displayInvoiceNumber, createdByName), { duration: 6000 });

            // E-Way Bill reminder: prompt only for GST tax invoices above the threshold.
            const needsEwb = !isEstimateForm && form.gstApplicable === true && Number(roundedTotal) >= EWAY_BILL_THRESHOLD;
            if (needsEwb) {
                const proceed = window.confirm(
                    `E-Way Bill Required\n\n` +
                    `Invoice Value: ₹${Number(roundedTotal).toLocaleString('en-IN')}\n` +
                    `Threshold: ₹${EWAY_BILL_THRESHOLD.toLocaleString('en-IN')}\n\n` +
                    `This invoice is above the E-Way Bill limit. ` +
                    `Please insert transport details for Part A / Part B.\n\n` +
                    `Click OK to open the E-Way Bill draft now, or Cancel to skip for later.`
                );
                if (proceed) {
                    try {
                        const draftRes = await createEwayBillDraft(inv._id);
                        const draft = draftRes?.data || draftRes;
                        if (draft && draft._id) {
                            navigate(PATHS.EWAY_BILL.DRAFT(draft._id), { replace: true });
                            return;
                        }
                    } catch (err) {
                        toast.error('Could not open E-Way Bill draft. You can create it later from the invoice page.');
                    }
                }
            }
            navigate(PATHS.SALES.INVOICE_DETAIL(inv._id), { replace: true });
        } catch (e) {
            if (isUncertainInvoiceCreateFailure(e)) {
                toast.error(
                    'Could not confirm whether the invoice was created. This request will be reused — check the invoice list before creating another.',
                    { duration: 10000 },
                );
            } else {
                const msg = e.response?.data?.message || 'Create failed';
                toast.error(msg, { duration: 8000 });
                if (e.response?.status === 409) {
                    createdInvoiceIdRef.current = createdInvoiceIdRef.current || e.response?.data?.details?.existingInvoiceId || null;
                }
                if (!createdInvoiceIdRef.current) {
                    idempotencyKeyRef.current = newIdempotencyKey();
                    requestIdRef.current = newRequestId();
                }
            }
        }
        finally {
            submitLockRef.current = false;
            setSaving(false);
            setCheckingCreate(false);
            setShowFinalConfirmModal(false);
        }
    };

    const onUploadSalesScan = async (e) => {
        const file = e.target.files?.[0];
        if (!file) return;
        setUploadingScan(true);
        try {
            const d = await scanEntryApi.upload({ file, moduleType: 'sales_invoice', financialYear: selectedFY });
            toast.success('Scan draft uploaded');
            navigate(PATHS.DOCUMENTS.SCAN_ENTRY_REVIEW(d?._id || d?.id));
        } catch (err) {
            toast.error(err?.response?.data?.message || 'Scan upload failed');
        } finally {
            setUploadingScan(false);
            e.target.value = '';
        }
    };


    return (
        <div style={{ fontFamily: "'Inter',sans-serif", background: '#f8f9fa', minHeight: '100vh', color: '#1e293b' }}>
            <div style={{ background: '#fff', borderBottom: '1px solid #e5e7eb', padding: '14px 28px', boxShadow: '0 1px 3px rgba(0,0,0,0.04)' }}>
                <button onClick={() => navigate(isEstimateForm ? PATHS.SALES.ESTIMATES : PATHS.SALES.INVOICES)} style={{ background: 'none', border: 'none', color: '#9ca3af', fontSize: 13, cursor: 'pointer', padding: 0, marginBottom: 8 }}>← {isEstimateForm ? 'Sales Estimates' : 'Sales Invoices'}</button>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <h1 style={{ margin: 0, fontSize: 20, fontWeight: 800 }}>
                        {isEstimateForm
                            ? '📄 New Sales Estimate'
                            : (form.gstApplicable ? '🧾 New GST Tax Invoice' : '📄 New Estimate / Non-GST Document')}
                    </h1>
                    <div style={{ display: 'flex', gap: 8 }}>
                        {scanEntryEnabled && (
                            <label style={{ padding: '8px 14px', background: '#eff6ff', color: '#1d4ed8', border: '1px solid #93c5fd', borderRadius: 7, cursor: uploadingScan ? 'not-allowed' : 'pointer', fontWeight: 700, fontSize: 13, opacity: uploadingScan ? 0.7 : 1 }}>
                                {uploadingScan ? 'Uploading…' : 'Upload / Import Sales Data / Customer PO'}
                                <input type="file" accept=".pdf,image/*" onChange={onUploadSalesScan} style={{ display: 'none' }} disabled={uploadingScan} />
                            </label>
                        )}
                        <button type="button" onClick={() => { if (window.confirm('Discard changes?')) navigate(-1); }} style={{ padding: '8px 16px', background: '#f1f5f9', border: '1px solid #e2e8f0', borderRadius: 7, cursor: 'pointer', fontWeight: 600, color: '#374151', fontSize: 13 }}>Cancel</button>
                        <button type="button" onClick={handleOpenFinalConfirm} disabled={saving || checkingCreate} style={{ padding: '8px 20px', background: '#0d9488', color: '#fff', border: 'none', borderRadius: 7, cursor: (saving || checkingCreate) ? 'wait' : 'pointer', fontWeight: 700, fontSize: 13 }}>
                            {checkingCreate
                                ? 'Checking whether the invoice was created...'
                                : saving
                                ? 'Creating Invoice...'
                                : isEstimateForm
                                ? '✓ Create Estimate'
                                : (soId ? 'Create Tax Invoice' : '✓ Create Invoice')}
                        </button>
                    </div>
                </div>
            </div>

            <div style={{ padding: '20px 24px', maxWidth: '100%', margin: '0 auto', boxSizing: 'border-box' }}>
                {/* PRIMARY HEADER INFO (TALLY STYLE) */}
                <div style={{ background: '#fff', border: '1px solid #1e293b', borderLeft: '8px solid #0d9488', borderRadius: '8px 12px 12px 8px', padding: '20px', marginBottom: 20, boxShadow: '0 4px 12px rgba(0,0,0,0.05)', display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 20 }}>
                    <Field label="Invoice Series">
                        <div style={{ display: 'flex', gap: 6 }}>
                            <select value={String(form.seriesId || '')} onChange={async e => {
                                const val = e.target.value;
                                const selected = seriesList.find(s => String(s._id) === String(val));
                                const isEstimate = selected?.isEstimate === true || selected?.documentType === 'Estimate';
                                const isGst = isEstimate ? false : (selected ? (selected.gstApplicable !== false) : true);
                                
                                await fetchPreviewNo(val);
                                setForm(p => ({
                                    ...p,
                                    seriesId: val,
                                    gstApplicable: isGst,
                                    items: p.items.map(item => ({
                                        ...item,
                                        gstRate: isGst ? (item.gstRate || 18) : 0
                                    })),
                                    freightGstRate: isGst ? (p.freightGstRate || 18) : 0
                                }));
                                if (isEstimate) toast.success('Estimate series selected. GST automatically disabled.', { icon: 'ℹ️' });
                            }}
                                style={{ ...inp, cursor: 'pointer', fontWeight: 700, fontSize: 14, borderColor: !form.seriesId ? '#fca5a5' : '#1e293b' }}
                            >
                                <option value="">-- Select Series --</option>
                                {seriesList.map(s => <option key={s._id} value={String(s._id)}>{s.seriesName} ({s.prefix})</option>)}
                            </select>
                            <button type="button" onClick={() => setShowAddSeries(true)} style={{ width: 32, height: 35, background: '#f8fafc', border: '1px solid #1e293b', borderRadius: 6, cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center' }} title="Add Series">＋</button>
                        </div>
                        {(() => {
                            const s = seriesList.find(x => x._id === form.seriesId);
                            return (s?.isEstimate === true || s?.documentType === 'Estimate') && (
                                <div style={{ marginTop: 6, fontSize: 10, color: '#f59e0b', fontWeight: 900, textTransform: 'uppercase', letterSpacing: '0.05em' }}>
                                    ⚠️ Non-GST Document (Excluded from Returns)
                                </div>
                            );
                        })()}
                        {previewInvoiceNo && (
                            <div style={{ marginTop: 8, display: 'flex', flexDirection: 'column', gap: 4 }}>
                                <div style={{ fontSize: 18, fontWeight: 900, color: '#0d9488', fontFamily: 'monospace', background: '#f0fdfa', border: '2px solid #0d9488', padding: '6px 14px', borderRadius: 8, display: 'inline-block', boxShadow: '0 2px 4px rgba(13,148,136,0.1)' }}>
                                    NO: {previewInvoiceNo}
                                </div>
                                <span style={{ fontSize: 10, color: '#64748b', fontWeight: 600, marginLeft: 2 }}>System Generated Serial Number</span>
                            </div>
                        )}
                    </Field>
                    
                    <Field label="Invoice Date *">
                        <input type="date" value={form.invoiceDate} onChange={e => setF('invoiceDate', e.target.value)} style={{ ...inp, fontWeight: 700, fontSize: 14, border: '1px solid #1e293b' }} />
                    </Field>

                    <Field label="Customer (Buyer) *">
                        <SearchableSelect
                            options={(() => {
                                const base = allCustomers.map(c => ({
                                    value: customerIdStr(c._id || c.id),
                                    label: `${customerDisplayName(c)}${(c.gstin || c.gstNumber) ? ` (${c.gstin || c.gstNumber})` : ''}`,
                                    meta: `${customerDisplayName(c)} ${c.gstin || c.gstNumber || ''} ${c.mobile || c.phone || ''}`
                                }));
                                // If current selection is not in list (e.g. pagination), add it
                                if (form.customerId && !base.find(b => b.value === String(form.customerId))) {
                                    base.unshift({
                                        value: String(form.customerId),
                                        label: `${form.customerName || 'Customer'} ${form.customerGstin ? `(${form.customerGstin})` : ''}`,
                                        meta: ''
                                    });
                                }
                                return base;
                            })()}
                            value={form.customerId}
                            onChange={handleCustomerSelect}
                            placeholder="Search Customer..."
                            style={{ ...inp, fontWeight: 700, fontSize: 14, border: '1px solid #1e293b' }}
                        />
                        {form.customerGstin && <div style={{ fontSize: 10, color: '#64748b', marginTop: 4, fontWeight: 600 }}>GSTIN: {form.customerGstin}</div>}
                    </Field>
                </div>

                {form.customerId && (
                    <div style={{ marginBottom: 16 }}>
                        <DocumentAddressPanel
                            customerId={form.customerId}
                            billingText={form.billingAddress}
                            billingStateName={form.billingState}
                            shippingText={form.shippingAddress}
                            shippingSnapshot={form.shippingAddressSnapshot}
                            shippingSource={form.shippingAddressSource}
                            billingFromMaster={!soId}
                            onChangeShipping={(snap, source) => setForm(p => ({
                                ...p,
                                shippingAddressSnapshot: snap,
                                shippingAddressSource: source,
                                shippingAddress: snap?.formatted || p.shippingAddress,
                            }))}
                        />
                    </div>
                )}

                <div style={{ display: 'grid', gridTemplateColumns: '2fr 1fr', gap: 16, marginBottom: 16 }}>
                    {/* Secondary Details (Compact) */}
                    <div style={{ background: '#fff', border: '1px solid #e5e7eb', borderRadius: 12, padding: '15px' }}>
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10, borderBottom: '1px solid #f3f4f6', paddingBottom: 8 }}>
                            <span style={{ fontSize: 11, fontWeight: 800, color: '#94a3b8', textTransform: 'uppercase' }}>Shipment & Payment Info</span>
                            {soId && <span style={{ fontSize: 10, background: '#eff6ff', color: '#2563eb', padding: '2px 8px', borderRadius: 4, fontWeight: 700 }}>SO: {form.soNumber}</span>}
                        </div>
                        <Grid cols={3}>
                            <Field label="Payment Type">
                                <select value={form.paymentType} onChange={e => setF('paymentType', e.target.value)} style={{ ...inp, padding: '5px 8px', fontSize: 12 }}>
                                    <option>Credit</option><option>Cash</option>
                                </select>
                            </Field>
                            <Field label="Due Date"><input type="date" value={form.paymentDueDate || ''} onChange={e => setF('paymentDueDate', e.target.value)} style={{ ...inp, padding: '5px 8px', fontSize: 12 }} /></Field>
                            <Field label="Dispatch Thru"><input value={form.dispatchThrough} onChange={e => setF('dispatchThrough', e.target.value)} style={{ ...inp, padding: '5px 8px', fontSize: 12 }} placeholder="Road/Courier" /></Field>
                        </Grid>
                    </div>

                    {/* Address & GST (Compact) */}
                    <div style={{ background: '#fff', border: '1px solid #e5e7eb', borderRadius: 12, padding: '15px' }}>
                         <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10, borderBottom: '1px solid #f3f4f6', paddingBottom: 8 }}>
                            <span style={{ fontSize: 11, fontWeight: 800, color: '#94a3b8', textTransform: 'uppercase' }}>Supply Details</span>
                            <span style={{ fontSize: 10, color: '#64748b', fontWeight: 600 }}>{form.gstType}</span>
                        </div>
                        <Grid cols={2}>
                            <Field label="GSTIN"><input value={form.customerGstin} onChange={e => setF('customerGstin', e.target.value)} style={{ ...inp, padding: '5px 8px', fontSize: 12 }} /></Field>
                            <Field label="State Code"><input value={form.billingStateCode} onChange={e => setF('billingStateCode', e.target.value)} style={{ ...inp, padding: '5px 8px', fontSize: 12 }} /></Field>
                        </Grid>
                    </div>
                </div>

                {/* Items */}
                <Section title="Items">
                    <div className={gridStyles.wrap}>
                        <table className={gridStyles.table}>
                            <thead>
                                <tr>
                                    <th className={`${gridStyles.th} ${gridStyles.colSr}`}>Sr</th>
                                    <th className={`${gridStyles.th} ${gridStyles.colCode}`}>Item Code</th>
                                    <th className={`${gridStyles.th} ${gridStyles.colDesc}`}>Description *</th>
                                    <th className={`${gridStyles.th} ${gridStyles.colNotes}`}>Additional Notes</th>
                                    <th className={`${gridStyles.th} ${gridStyles.colHsn}`}>HSN</th>
                                    <th className={`${gridStyles.th} ${gridStyles.colUom}`}>UOM</th>
                                    <th className={`${gridStyles.th} ${gridStyles.colQty} ${gridStyles.center}`}>Qty *</th>
                                    <th className={`${gridStyles.th} ${gridStyles.colRate} ${gridStyles.num}`}>Rate *</th>
                                    <th className={`${gridStyles.th} ${gridStyles.colAmount} ${gridStyles.num}`}>Amount</th>
                                    <th className={`${gridStyles.th} ${gridStyles.colAction}`} />
                                </tr>
                            </thead>
                            <tbody>
                                {processedItems.map((item, i) => (
                                    <tr key={i}>
                                        <td className={`${gridStyles.td} ${gridStyles.colSr}`} style={{ color: '#94a3b8' }}>{i + 1}</td>
                                        <td className={`${gridStyles.td} ${gridStyles.colCode}`}>
                                            <SearchableSelect
                                                options={(() => {
                                                    const base = allItems.map(it => ({ 
                                                        value: it._id, 
                                                        label: `${it.itemCode} — ${it.itemName || ''}`, 
                                                        meta: `${it.itemCode} ${it.itemName || ''} ${it.description || ''} ${it.hsnCode || ''}` 
                                                    }));
                                                    if (item.itemId && !base.find(b => b.value === item.itemId)) {
                                                        base.unshift({
                                                            value: item.itemId,
                                                            label: `${item.itemCode} — ${item.itemName}`,
                                                            meta: ''
                                                        });
                                                    }
                                                    return base;
                                                })()}
                                                value={item.itemId}
                                                onChange={v => handleItemSelect(v, i)}
                                                onKeyDown={(e) => handleRowKeyDown(e, i, 1)}
                                                data-row={i}
                                                data-col={1}
                                                placeholder="Item Code..."
                                            />
                                        </td>
                                        <td className={`${gridStyles.td} ${gridStyles.colDesc}`}>
                                            <input value={item.description || item.itemName || ''} readOnly className={`${gridStyles.inp} ${gridStyles.readonly}`} placeholder="Description" tabIndex="-1" />
                                        </td>
                                        <td className={`${gridStyles.td} ${gridStyles.colNotes}`}>
                                            <input value={item.additionalNotes} onChange={e => setItem(i, 'additionalNotes', e.target.value)} onKeyDown={(e) => handleRowKeyDown(e, i, 3)} data-row={i} data-col={3} className={gridStyles.inp} placeholder="Additional Notes" autoComplete="off" />
                                        </td>
                                        <td className={`${gridStyles.td} ${gridStyles.colHsn}`}>
                                            <input value={item.hsnCode} onChange={e => setItem(i, 'hsnCode', e.target.value)} onKeyDown={(e) => handleRowKeyDown(e, i, 4)} data-row={i} data-col={4} className={gridStyles.inp} placeholder="HSN" autoComplete="off" />
                                        </td>
                                        <td className={`${gridStyles.td} ${gridStyles.colUom}`}>
                                            <input value={item.uom} onChange={e => setItem(i, 'uom', e.target.value)} onKeyDown={(e) => handleRowKeyDown(e, i, 5)} data-row={i} data-col={5} className={gridStyles.inp} placeholder="UOM" autoComplete="off" />
                                        </td>
                                        <td className={`${gridStyles.td} ${gridStyles.colQty}`}>
                                            <input type="number" min="0" step="any" value={item.qty} onChange={e => {
                                                const v = e.target.value;
                                                const lockRate = Boolean(soId && item.salesOrderLineId);
                                                const prev = priceHints[i];
                                                const matchesPrev = prev && Number(prev.suggestedRate) === Number(item.rate);
                                                setItem(i, 'qty', v);
                                                applyCustomerPriceHint(i, item.itemId, v, { applyRate: !lockRate && matchesPrev });
                                            }} onKeyDown={(e) => handleRowKeyDown(e, i, 6)} data-row={i} data-col={6} className={`no-spin ${gridStyles.tableInpNum}`} style={{ textAlign: 'center', borderColor: !item.qty ? '#fca5a5' : '#e5e7eb' }} autoComplete="off" />
                                        </td>
                                        <td className={`${gridStyles.td} ${gridStyles.colRate}`}>
                                            <input type="number" min="0" step="any" value={item.rate} onChange={e => setItem(i, 'rate', e.target.value)} onKeyDown={(e) => handleRowKeyDown(e, i, 7)} data-row={i} data-col={7} className={`no-spin ${gridStyles.tableInpNum}`} style={{ borderColor: !item.rate ? '#fca5a5' : '#e5e7eb' }} autoComplete="off" />
                                        </td>
                                        <td className={`${gridStyles.td} ${gridStyles.colAmount} ${gridStyles.num} ${gridStyles.money}`}>
                                            ₹{(item.taxable || 0).toLocaleString('en-IN', { minimumFractionDigits: 2 })}
                                        </td>
                                        <td className={`${gridStyles.td} ${gridStyles.colAction}`}>
                                            {form.items.length > 1 && <button type="button" onClick={() => removeItem(i)} style={{ background: 'none', border: 'none', color: '#dc2626', cursor: 'pointer', fontSize: 16 }} aria-label="Remove item">✕</button>}
                                        </td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                    <button type="button" onClick={addItem} className={gridStyles.addBtn}>+ Add Item</button>
                    <CustomerPriceSuggestionPanel hints={priceHints} items={form.items} soLocked={Boolean(soId)} />
                </Section>

                {/* Totals */}
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 16 }}>
                    <Section title="Payment & Remarks">
                        <div style={{ marginTop: 0 }}><label style={lbl}>Payment Terms</label><input value={form.paymentTerms} onChange={e => setF('paymentTerms', e.target.value)} style={inp} placeholder="e.g. Net 30" /></div>
                        
                        <div style={{ marginTop: 12, padding: '10px', background: '#f8fafc', borderRadius: '8px', border: '1px solid #e2e8f0' }}>
                            <label style={{ ...lbl, color: '#0d9488' }}>Sales / Referral Details</label>
                            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8, fontSize: '11px' }}>
                                <div><strong>Source:</strong> {form.referralDetails?.sourceType}</div>
                                <div><strong>Incentive:</strong> {form.referralDetails?.incentiveApplicable ? 'Yes' : 'No'}</div>
                                {form.referralDetails?.incentiveApplicable && (
                                    <div style={{ gridColumn: 'span 2', color: '#16a34a', fontWeight: 600 }}>
                                        {form.referralDetails.incentiveType}: {form.referralDetails.incentiveValue}
                                    </div>
                                )}
                            </div>
                        </div>

                        <div style={{ marginTop: 12 }}><label style={lbl}>Remarks</label><textarea value={form.remarks} onChange={e => setF('remarks', e.target.value)} style={{ ...inp, height: 56, resize: 'vertical' }} /></div>
                    </Section>
                    <Section title="Invoice Summary">
                        <div style={{ display: 'grid', gap: 6 }}>
                            <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 13, color: '#6b7280' }}>
                                <span>Total Item Amount</span>
                                <span style={{ fontWeight: 600 }}>₹{totalItemTaxable.toFixed(2)}</span>
                            </div>
                            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: 13, color: '#6b7280', padding: '4px 0' }}>
                                <span>+ Freight / Shipping</span>
                                <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                                    <input type="number" min="0" value={form.freightAmount} onChange={e => setF('freightAmount', e.target.value)} style={{ ...inp, width: 80, padding: '4px 8px' }} placeholder="Amt" title="Freight Amount" />
                                    <span style={{ fontWeight: 600, color: '#4b5563', minWidth: 60, textAlign: 'right' }}>₹{freight.toFixed(2)}</span>
                                </div>
                            </div>
                            <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 14, color: '#374151', fontWeight: 700, borderTop: '1px dashed #e5e7eb', paddingTop: 8, marginTop: 4 }}>
                                <span>Total Taxable Amount</span>
                                <span>₹{totalTaxable.toFixed(2)}</span>
                            </div>
                            {gstApplicable && (
                                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 13, color: '#2563eb', paddingTop: 4 }}>
                                    <span>+ GST ({form.gstType})</span>
                                    <span>₹{totalGst.toFixed(2)}</span>
                                </div>
                            )}
                            {!gstApplicable && (
                                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 13, color: '#f59e0b', paddingTop: 4, fontWeight: 700 }}>
                                    <span>TAX MODE</span>
                                    <span>WITHOUT GST</span>
                                </div>
                            )}
                            <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 18, color: '#16a34a', fontWeight: 800, padding: '12px 0 0', borderTop: '2px solid #16a34a' }}>
                                <span>Rounded Total</span>
                                <span>₹{roundedTotal.toLocaleString('en-IN')}</span>
                            </div>
                        </div>
                    </Section>
                </div>
            </div>



            <AddSeriesModal

                isOpen={showAddSeries}
                onClose={() => setShowAddSeries(false)}
                onSave={(newSeries) => {
                    // Only keep series eligible for this screen (never Credit Note / Debit / Challan).
                    if (isEstimateForm ? isEstimateSeriesDoc(newSeries) : isInvoiceFormEligibleSeries(newSeries)) {
                        setSeriesList((p) => [newSeries, ...p]);
                        setF('seriesId', newSeries._id);
                    }
                }}
            />
            <GstinStatusWarningModal
                open={Boolean(gstWarning)}
                data={gstWarning}
                busy={gstBusy}
                canApprove={Boolean(hasPermission?.('gst.transaction.override'))}
                onConfirmB2C={() => {
                    gstDecisionRef.current = { confirmedB2c: true };
                    setGstSnapshot((prev) => ({
                        ...(prev || {}),
                        gstTreatmentSnapshot: 'Unregistered',
                        gstr1CategorySnapshot: 'B2C',
                        decisionReason: gstWarning?.resolutionReason || 'User confirmed B2C for this transaction',
                        manualOverride: false,
                        overrideReason: 'User confirmed B2C for this transaction',
                    }));
                    setForm((p) => ({
                        ...p,
                        customerRegistrationType: 'Consumer',
                    }));
                    setGstWarning(null);
                    if (pendingSubmitRef.current) {
                        pendingSubmitRef.current = false;
                        setTimeout(() => setShowFinalConfirmModal(true), 0);
                    }
                }}
                onEnterAnotherGstin={() => {
                    gstDecisionRef.current = null;
                    setGstWarning(null);
                    setForm((p) => ({ ...p, customerGstin: '' }));
                    toast('Enter another GSTIN on the invoice');
                }}
                onRefresh={async () => {
                    await resolveGstForForm({ forceRefresh: true });
                }}
                onContinueWithApproval={() => {
                    const reason = window.prompt('Override reason (required):');
                    if (!reason) return;
                    gstDecisionRef.current = { override: true };
                    setGstSnapshot((prev) => ({
                        ...(prev || {}),
                        gstTreatmentSnapshot: prev?.gstTreatmentSnapshot || 'Registered',
                        gstr1CategorySnapshot: prev?.gstr1CategorySnapshot || 'B2B',
                        manualOverride: true,
                        overrideReason: reason,
                        decisionReason: `Approved override: ${reason}`,
                    }));
                    setGstWarning(null);
                    if (pendingSubmitRef.current) {
                        pendingSubmitRef.current = false;
                        setTimeout(() => setShowFinalConfirmModal(true), 0);
                    }
                }}
                onCancel={() => {
                    pendingSubmitRef.current = false;
                    setGstWarning(null);
                }}
            />
            <FinalTaxInvoiceConfirmModal
                open={showFinalConfirmModal}
                isEstimate={isEstimateForm}
                submitting={saving}
                checkingCreate={checkingCreate}
                summary={(() => {
                    const selSeries = seriesList.find((s) => String(s._id) === String(form.seriesId));
                    const seriesLabel = selSeries
                        ? `${selSeries.seriesName}${selSeries.prefix ? ` (${selSeries.prefix})` : ''}`
                        : '';
                    return {
                        customerName: form.customerName,
                        soNumber: form.soNumber,
                        seriesLabel,
                        taxableAmount: totalTaxable,
                        gstAmount: totalGst,
                        gstApplicable: isEstimateForm ? false : gstApplicable,
                        freightAmount: freight,
                        grandTotal: roundedTotal,
                    };
                })()}
                onCancel={() => {
                    if (!saving && !checkingCreate) setShowFinalConfirmModal(false);
                }}
                onConfirm={handleSubmit}
            />
        </div>
    );
}
