import React, { useEffect, useState, useCallback, useRef, useMemo } from 'react';
import { useNavigate, useLocation } from 'react-router-dom';
import { getSalesInvoices, restoreSalesInvoice, getInvoiceSeries } from '@/services/salesApi';
import { deleteSalesInvoice } from '@/services/salesApi';
import { PATHS } from '@/routes/paths';
import { useAuth } from '@/hooks/useAuth';
import { useCompany } from '@/contexts/CompanyContext';
import useDebounce from '@/hooks/useDebounce';
import toast from 'react-hot-toast';
import { Trash2, ScanLine } from 'lucide-react';
import InvoiceScannerModal from '@/components/invoice/InvoiceScannerModal';
import SalesInvoiceCancelDeleteModal from './components/SalesInvoiceCancelDeleteModal';
import ReceiveSettleModal from './components/ReceiveSettleModal';
import { TableSkeleton } from '@/components/ui/BrandedLoading';

function getInvoiceLoadErrorMessage(err) {
    if (!err?.response) {
        if (err?.code === 'ECONNABORTED') {
            return 'Request timed out. Check that the backend is running on port 5000.';
        }
        return err?.message || 'Cannot reach the server. Is the backend running?';
    }
    return err.response?.data?.message || `Failed to load invoices (${err.response.status})`;
}

const PAYMENT_STATUS_OPTIONS = ['Unpaid', 'Partially Paid', 'Paid', 'Cancelled'];

/** Normalize persisted filter: legacy string → array; unknown values dropped. Empty = All. */
function normalizePayFilter(raw) {
    if (Array.isArray(raw)) {
        return PAYMENT_STATUS_OPTIONS.filter((s) => raw.includes(s));
    }
    if (typeof raw === 'string' && raw.trim()) {
        const parts = raw.split(',').map((s) => s.trim());
        return PAYMENT_STATUS_OPTIONS.filter((s) => parts.includes(s));
    }
    return [];
}

function payFilterLabel(selected) {
    if (!selected.length) return 'All Payment Status';
    return selected.join(' + ');
}

function PaymentStatusMultiFilter({ value, onChange }) {
    const [open, setOpen] = useState(false);
    const rootRef = useRef(null);
    const selected = normalizePayFilter(value);

    useEffect(() => {
        if (!open) return undefined;
        const onDoc = (e) => {
            if (rootRef.current && !rootRef.current.contains(e.target)) setOpen(false);
        };
        document.addEventListener('mousedown', onDoc);
        return () => document.removeEventListener('mousedown', onDoc);
    }, [open]);

    const toggle = (status) => {
        const next = selected.includes(status)
            ? selected.filter((s) => s !== status)
            : [...selected, status];
        onChange(next);
    };

    return (
        <div ref={rootRef} style={{ position: 'relative' }}>
            <button
                type="button"
                onClick={() => setOpen((v) => !v)}
                aria-haspopup="listbox"
                aria-expanded={open}
                aria-label="Payment Status"
                title={payFilterLabel(selected)}
                style={{
                    padding: '7px 12px',
                    background: '#fff',
                    border: '1px solid #d1d5db',
                    borderRadius: 7,
                    color: '#374151',
                    fontSize: 13,
                    outline: 'none',
                    cursor: 'pointer',
                    fontWeight: selected.length ? 600 : 400,
                    maxWidth: 280,
                    minWidth: 160,
                    display: 'flex',
                    alignItems: 'center',
                    gap: 8,
                    textAlign: 'left',
                }}
            >
                <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', flex: 1 }}>
                    {payFilterLabel(selected)}
                </span>
                <span style={{ fontSize: 10, color: '#9ca3af' }}>▼</span>
            </button>
            {open && (
                <div
                    role="listbox"
                    aria-multiselectable="true"
                    style={{
                        position: 'absolute',
                        top: 'calc(100% + 4px)',
                        left: 0,
                        zIndex: 40,
                        minWidth: 220,
                        background: '#fff',
                        border: '1px solid #e5e7eb',
                        borderRadius: 8,
                        boxShadow: '0 8px 24px rgba(15,23,42,0.12)',
                        padding: 6,
                    }}
                >
                    <button
                        type="button"
                        onClick={() => { onChange([]); setOpen(false); }}
                        style={{
                            width: '100%',
                            textAlign: 'left',
                            padding: '7px 10px',
                            border: 'none',
                            background: selected.length === 0 ? '#f1f5f9' : 'transparent',
                            borderRadius: 6,
                            cursor: 'pointer',
                            fontSize: 12,
                            fontWeight: 600,
                            color: '#64748b',
                            marginBottom: 2,
                        }}
                    >
                        All Payment Status / Clear
                    </button>
                    {PAYMENT_STATUS_OPTIONS.map((status) => {
                        const checked = selected.includes(status);
                        return (
                            <label
                                key={status}
                                role="option"
                                aria-selected={checked}
                                style={{
                                    display: 'flex',
                                    alignItems: 'center',
                                    gap: 8,
                                    padding: '7px 10px',
                                    borderRadius: 6,
                                    cursor: 'pointer',
                                    fontSize: 13,
                                    color: '#374151',
                                    background: checked ? '#f8fafc' : 'transparent',
                                    fontWeight: checked ? 600 : 400,
                                }}
                            >
                                <input
                                    type="checkbox"
                                    checked={checked}
                                    onChange={() => toggle(status)}
                                    style={{ width: 14, height: 14, accentColor: '#2563eb' }}
                                />
                                {status}
                            </label>
                        );
                    })}
                </div>
            )}
        </div>
    );
}

const PAY_COLORS = {
    'Unpaid': { color: '#d97706', bg: '#fffbeb', border: '#fcd34d' },
    'Partially Paid': { color: '#2563eb', bg: '#eff6ff', border: '#93c5fd' },
    'Paid': { color: '#16a34a', bg: '#f0fdf4', border: '#86efac' },
    'Cancelled': { color: '#6b7280', bg: '#f9fafb', border: '#e2e8f0' },
};
const STATUS_COLORS = {
    'Confirmed': { color: '#2563eb', bg: '#eff6ff', border: '#93c5fd' },
    'Cancelled': { color: '#dc2626', bg: '#fef2f2', border: '#fca5a5' },
    'Draft': { color: '#d97706', bg: '#fffbeb', border: '#fcd34d' },
};

import { useFilterPersistence } from '@/hooks/useFilterPersistence';

const th = { padding: '10px 14px', textAlign: 'left', color: '#6b7280', fontWeight: 600, borderBottom: '2px solid #e5e7eb', whiteSpace: 'nowrap', fontSize: 12, textTransform: 'uppercase', letterSpacing: '0.03em', background: '#f9fafb' };
const td = { padding: '11px 14px', fontSize: 13, borderBottom: '1px solid #f3f4f6', color: '#374151' };

function isEstimateSeries(s) {
    return s?.isEstimate === true || s?.documentType === 'Estimate';
}

/** Series that belong to other modules — never offer in Sales Invoice / Estimate list Series dropdown. */
function isSeparateModuleSeries(s) {
    const dt = String(s?.documentType || '');
    return dt === 'Credit Note' || dt === 'Debit Note' || dt === 'Delivery Challan';
}

function isTaxInvoiceSeries(s) {
    return !isEstimateSeries(s) && !isSeparateModuleSeries(s);
}

export default function SalesInvoiceListPage({ listMode = 'invoice' }) {
    const isEstimateList = listMode === 'estimate';
    const navigate = useNavigate();
    const location = useLocation();
    const { hasRole, hasPermission } = useAuth();
    const isAdmin = hasRole('admin') || hasRole('superadmin');
    const canDeleteInvoice = isAdmin || hasPermission('sales.sales_invoices.delete');
    const canDeleteEstimate = isAdmin || hasPermission('sales.internal_sales.delete');
    // Receive / Settle: server re-checks every permission (receive / discount / write-off are separate)
    const canReceiveSettle = isAdmin
        || hasPermission('sales.sales_invoices.receive_payment')
        || hasPermission('sales.sales_invoices.settle_discount')
        || hasPermission('sales.sales_invoices.writeoff')
        || hasPermission('voucher_entry.receipt_entry.add');
    const { selectedCompany, loading: companyLoading } = useCompany();
    const [settleInvoiceId, setSettleInvoiceId] = useState(null);
    const [invoices, setInvoices] = useState([]);
    const [loading, setLoading] = useState(true);
    const [loadError, setLoadError] = useState(null);
    const [seriesOptions, setSeriesOptions] = useState([]);
    const loadSeqRef = useRef(0);
    const lastToastRef = useRef('');
    const [showScanner, setShowScanner] = useState(false);
    const [deleteTarget, setDeleteTarget] = useState(null);
    const [deleteSubmitting, setDeleteSubmitting] = useState(false);

    // Persistent Filter State
    const { filters, setFilter, resetFilters } = useFilterPersistence(
        isEstimateList ? 'sales-estimates' : 'sales-invoices',
        {
        search: '',
        payFilter: [],
        seriesFilter: '',
        // Listing-only: All | tax_invoice | estimate (create form series protection unchanged)
        documentTypeFilter: 'all',
        viewMode: 'all'
    });
    
    const { search, payFilter: rawPayFilter, seriesFilter, viewMode, documentTypeFilter: rawDocType } = filters;
    const payFilter = useMemo(() => normalizePayFilter(rawPayFilter), [rawPayFilter]);
    const documentTypeFilter = isEstimateList
        ? 'estimate'
        : (rawDocType === 'tax_invoice' || rawDocType === 'estimate' ? rawDocType : 'all');
    const showingEstimates = isEstimateList || documentTypeFilter === 'estimate';
    const debouncedSearch = useDebounce(search, 350);

    // Stale persisted series IDs (e.g. from a previous DB restore) are not in seriesOptions.
    // HTML <select> then visually shows "All Series" while React state still holds the old id,
    // so the API kept receiving series=<staleId> and returned total=0.
    const effectiveSeriesFilter = useMemo(() => {
        const raw = seriesFilter == null ? '' : String(seriesFilter).trim();
        if (!raw) return '';
        if (!seriesOptions.some((s) => String(s._id) === raw)) return '';
        return raw;
    }, [seriesFilter, seriesOptions]);

    const load = useCallback(() => {
        if (companyLoading) return;

        if (!selectedCompany?._id) {
            const msg = 'Please select a company using the switcher in the header.';
            setInvoices([]);
            setLoadError(msg);
            setLoading(false);
            if (lastToastRef.current !== msg) {
                lastToastRef.current = msg;
                toast.error(msg);
            }
            return;
        }

        const seq = ++loadSeqRef.current;
        setLoading(true);
        setLoadError(null);

        const useEstimateOnly = isEstimateList || documentTypeFilter === 'estimate';
        const useExcludeEstimates = !isEstimateList && documentTypeFilter === 'tax_invoice';

        getSalesInvoices({
            search: debouncedSearch,
            // Empty = All; multi-select sent as comma-separated OR match on the server
            paymentStatus: payFilter.length ? payFilter.join(',') : undefined,
            // All Series / invalid-stale series → omit param entirely (never send leftover id)
            series: effectiveSeriesFilter || undefined,
            view: viewMode,
            estimateOnly: useEstimateOnly ? 'true' : undefined,
            excludeEstimates: useExcludeEstimates ? 'true' : undefined,
            // Keep Credit Note / Debit Note / Delivery Challan on their dedicated modules
            excludeNoteDocs: isEstimateList ? undefined : 'true',
            limit: 100,
        })
            .then((data) => {
                if (seq !== loadSeqRef.current) return;
                setInvoices(data.invoices || []);
                setLoadError(null);
                lastToastRef.current = '';
            })
            .catch((err) => {
                if (seq !== loadSeqRef.current) return;
                const msg = getInvoiceLoadErrorMessage(err);
                setInvoices([]);
                setLoadError(msg);
                if (lastToastRef.current !== msg) {
                    lastToastRef.current = msg;
                    toast.error(msg);
                }
            })
            .finally(() => {
                if (seq !== loadSeqRef.current) return;
                setLoading(false);
            });
    }, [debouncedSearch, payFilter, effectiveSeriesFilter, viewMode, selectedCompany?._id, companyLoading, isEstimateList, documentTypeFilter]);

    useEffect(() => {
        getInvoiceSeries()
            .then((data) => {
                const list = data || [];
                if (isEstimateList || documentTypeFilter === 'estimate') {
                    setSeriesOptions(list.filter(isEstimateSeries));
                } else if (documentTypeFilter === 'tax_invoice') {
                    setSeriesOptions(list.filter(isTaxInvoiceSeries));
                } else {
                    // All: Tax Invoice + Estimate (never Credit Note / Debit Note / Challan)
                    setSeriesOptions(list.filter((s) => !isSeparateModuleSeries(s)));
                }
            })
            .catch(() => { });
    }, [isEstimateList, documentTypeFilter]);

    // Persistently clear stale seriesFilter once options are known (keeps dropdown + localStorage honest)
    useEffect(() => {
        if (!seriesFilter) return;
        if (seriesOptions.length === 0) return;
        const raw = String(seriesFilter).trim();
        if (!seriesOptions.some((s) => String(s._id) === raw)) {
            setFilter('seriesFilter', '');
        }
    }, [seriesFilter, seriesOptions, setFilter]);

    useEffect(() => {
        if (companyLoading) {
            setLoading(true);
            return;
        }
        load();
    }, [load, companyLoading]);

    // After Receive Payment save — force fresh list (paid / outstanding / status)
    useEffect(() => {
        if (!location.state?.refreshInvoices || companyLoading) return;
        load();
        navigate(location.pathname, { replace: true, state: {} });
    }, [location.state?.refreshInvoices, location.pathname, companyLoading, load, navigate]);

    const fmt = (d) => d ? new Date(d).toLocaleDateString('en-IN') : '—';

    const rowIsEstimate = (inv) => isEstimateSeries(inv?.seriesId);
    const canDeleteRow = (inv) => (rowIsEstimate(inv) ? canDeleteEstimate : canDeleteInvoice);

    const rowOutstanding = (inv) => Math.max(0, Math.round(((Number(inv?.roundedTotal || inv?.grandTotal) || 0) - (Number(inv?.paidAmount) || 0)) * 100) / 100);
    // Active Tax Invoices with a balance only — never Estimate / Credit-Debit Note / deleted / cancelled / paid.
    const canSettleRow = (inv) => canReceiveSettle
        && !showingEstimates
        && !rowIsEstimate(inv)
        && !inv?.isDeleted
        && inv?.status !== 'Cancelled'
        && inv?.paymentStatus !== 'Cancelled'
        && inv?.paymentStatus !== 'Paid'
        && !/estimate|credit|debit/i.test(String(inv?.documentType || ''))
        && rowOutstanding(inv) > 0.009;

    const handleSettlementSaved = (result) => {
        const s = result?.summary;
        if (s?.invoice?._id) {
            // refresh just that row: payment badge + outstanding update without reloading the whole list
            setInvoices((prev) => prev.map((row) => (String(row._id) === String(s.invoice._id)
                ? { ...row, paymentStatus: s.invoice.paymentStatus, paidAmount: s.figures.paidAmount }
                : row)));
        }
        if (payFilter.length) load(); // a status filter may now exclude/include the row
    };

    const handleDelete = (e, inv) => {
        e.stopPropagation();
        const asEstimate = rowIsEstimate(inv) || showingEstimates;
        if (!canDeleteRow(inv)) {
            return toast.error(
                asEstimate
                    ? 'You do not have permission to delete estimates (sales.internal_sales.delete).'
                    : 'You do not have permission to delete invoices',
            );
        }
        if (inv.paidAmount > 0) return toast.error('Delete Blocked: Payments exist.');
        if (asEstimate) {
            setDeleteTarget(inv);
            return;
        }
        const msg = `STRICT DELETE RULE (Rule 3):\n\nOnly the LATEST invoice can be DELETED to reuse its number.\n\nEnter reason for deletion:`;
        const reason = window.prompt(msg);
        if (!reason || !reason.trim()) return;

        deleteSalesInvoice(inv._id, { reason })
            .then(() => { toast.success('Invoice deleted and number freed.'); load(); })
            .catch((err) => toast.error(err.response?.data?.message || 'Delete failed'));
    };

    const handleDocumentTypeChange = (value) => {
        setFilter('documentTypeFilter', value);
        setFilter('seriesFilter', '');
    };

    const handleEstimateDeleteConfirm = async (payload) => {
        if (!deleteTarget?._id) return;
        setDeleteSubmitting(true);
        try {
            const res = await deleteSalesInvoice(deleteTarget._id, payload);
            toast.success(res.message || 'Estimate deleted successfully. Later Estimate numbers remain unchanged.');
            setDeleteTarget(null);
            load();
        } catch (err) {
            toast.error(err.response?.data?.message || 'Delete failed');
        } finally {
            setDeleteSubmitting(false);
        }
    };

    const handleRestore = (e, inv) => {
        e.stopPropagation();
        restoreSalesInvoice(inv._id)
            .then(() => { toast.success('Invoice restored.'); load(); })
            .catch(e => toast.error(e.response?.data?.message || 'Restore failed'));
    };

    return (
        <div style={{ padding: '24px 28px', fontFamily: "'Inter', sans-serif", background: '#f8f9fa', minHeight: '100vh', color: '#1e293b' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 20, flexWrap: 'wrap', gap: 12 }}>
                <div>
                    <h1 style={{ margin: 0, fontSize: 22, fontWeight: 800, color: '#1e293b' }}>
                        {isEstimateList ? '📄 Sales Estimates' : '🧾 Sales Invoices'}
                    </h1>
                    <p style={{ margin: '4px 0 0', color: '#9ca3af', fontSize: 13 }}>
                        {isEstimateList
                            ? 'Non-GST estimates — excluded from GSTR-1 / GSTR-3B'
                            : 'Validated financial records with complete audit trails'}
                    </p>
                </div>
                <div style={{ display: 'flex', gap: 10 }}>
                    {!isEstimateList && (hasRole('admin') || hasRole('superadmin')) && (
                        <button onClick={() => navigate(PATHS.SALES.INVOICE_CLEANUP)}
                            style={{ 
                                padding: '9px 18px', borderRadius: 8, background: '#fef2f2', color: '#dc2626', 
                                border: '1px solid #fca5a5', cursor: 'pointer', fontWeight: 700, fontSize: 13, 
                                display: 'flex', alignItems: 'center', gap: 6 
                            }}>
                            <Trash2 size={14} /> Cleanup Drafts
                        </button>
                    )}
                    {!isEstimateList && (
                        <button onClick={() => setShowScanner(true)}
                            style={{ padding: '9px 18px', borderRadius: 8, background: '#fff', color: '#1e3a5f', border: '1px solid #cbd5e1', cursor: 'pointer', fontWeight: 700, fontSize: 13, display: 'flex', alignItems: 'center', gap: 6 }}>
                            <ScanLine size={16} /> Scan Invoice
                        </button>
                    )}
                    <button onClick={() => navigate(isEstimateList ? PATHS.SALES.NEW_ESTIMATE : PATHS.SALES.NEW_INVOICE)}
                        style={{ padding: '9px 18px', borderRadius: 8, background: isEstimateList ? '#7c3aed' : '#0d9488', color: '#fff', border: 'none', cursor: 'pointer', fontWeight: 700, fontSize: 13, boxShadow: isEstimateList ? '0 2px 8px rgba(124,58,237,0.3)' : '0 2px 8px rgba(13,148,136,0.3)' }}>
                        {isEstimateList ? '+ New Estimate' : '+ New Invoice'}
                    </button>
                </div>
            </div>
            <InvoiceScannerModal open={showScanner} onClose={() => setShowScanner(false)} />

            {/* Visibility Filters */}
            {/* Visibility Filters */}
            <div style={{ display: 'flex', gap: 4, marginBottom: 16, background: '#e2e8f0', padding: 4, borderRadius: 10, width: 'fit-content' }}>
                <button onClick={() => setFilter('viewMode', 'all')}
                    style={{ padding: '6px 20px', borderRadius: 8, border: 'none', cursor: 'pointer', fontSize: 13, fontWeight: 700, background: viewMode === 'all' ? '#fff' : 'transparent', color: viewMode === 'all' ? '#0f172a' : '#64748b', transition: 'all 0.2s', boxShadow: viewMode === 'all' ? '0 1px 3px rgba(0,0,0,0.1)' : 'none' }}>
                    {isEstimateList ? 'All Estimates' : 'All Invoices'}
                </button>
                <button onClick={() => setFilter('viewMode', 'active')}
                    style={{ padding: '6px 20px', borderRadius: 8, border: 'none', cursor: 'pointer', fontSize: 13, fontWeight: 700, background: viewMode === 'active' ? '#fff' : 'transparent', color: viewMode === 'active' ? '#0f172a' : '#64748b', transition: 'all 0.2s', boxShadow: viewMode === 'active' ? '0 1px 3px rgba(0,0,0,0.1)' : 'none' }}>
                    Only Active
                </button>
                <button onClick={() => setFilter('viewMode', 'archived')}
                    style={{ padding: '6px 20px', borderRadius: 8, border: 'none', cursor: 'pointer', fontSize: 13, fontWeight: 700, background: viewMode === 'archived' ? '#fff' : 'transparent', color: viewMode === 'archived' ? '#dc2626' : '#64748b', transition: 'all 0.2s', boxShadow: viewMode === 'archived' ? '0 1px 3px rgba(0,0,0,0.1)' : 'none' }}>
                    Deleted
                </button>
            </div>

            <div style={{ display: 'flex', gap: 10, marginBottom: 14, alignItems: 'center', flexWrap: 'wrap', background: '#fff', border: '1px solid #e5e7eb', borderRadius: 10, padding: '10px 14px', boxShadow: '0 1px 3px rgba(0,0,0,0.05)' }}>
                <input placeholder="Search invoice / customer..." value={search} onChange={e => setFilter('search', e.target.value)}
                    style={{ padding: '7px 12px', background: '#fff', border: '1px solid #d1d5db', borderRadius: 7, color: '#374151', fontSize: 13, outline: 'none', width: 260 }} />
                {!isEstimateList && (
                    <select
                        value={documentTypeFilter}
                        onChange={(e) => handleDocumentTypeChange(e.target.value)}
                        aria-label="Document Type"
                        title="Listing filter only — does not change Tax Invoice create series"
                        style={{ padding: '7px 12px', background: '#fff', border: '1px solid #d1d5db', borderRadius: 7, color: '#374151', fontSize: 13, outline: 'none', cursor: 'pointer', fontWeight: 600 }}
                    >
                        <option value="all">Document Type: All</option>
                        <option value="tax_invoice">Document Type: Tax Invoice</option>
                        <option value="estimate">Document Type: Estimate</option>
                    </select>
                )}
                <select value={effectiveSeriesFilter} onChange={e => setFilter('seriesFilter', e.target.value)}
                    style={{ padding: '7px 12px', background: '#fff', border: '1px solid #d1d5db', borderRadius: 7, color: '#374151', fontSize: 13, outline: 'none', cursor: 'pointer' }}>
                    <option value="">All Series</option>
                    {seriesOptions.map(s => <option key={s._id} value={s._id}>{s.seriesName}</option>)}
                </select>
                <PaymentStatusMultiFilter
                    value={payFilter}
                    onChange={(next) => setFilter('payFilter', normalizePayFilter(next))}
                />

                <button onClick={resetFilters}
                    style={{ 
                        padding: '7px 14px', borderRadius: 7, background: '#f1f5f9', color: '#64748b', 
                        border: '1px solid #e2e8f0', cursor: 'pointer', fontSize: 12, fontWeight: 600,
                        marginLeft: 'auto'
                    }}>
                    Reset Filters
                </button>
            </div>

            {loadError && !loading && (
                <div
                    role="alert"
                    style={{
                        marginBottom: 12,
                        padding: '10px 14px',
                        borderRadius: 8,
                        background: '#fef2f2',
                        border: '1px solid #fca5a5',
                        color: '#b91c1c',
                        fontSize: 13,
                        fontWeight: 600,
                    }}
                >
                    {loadError}
                </div>
            )}

            <div style={{ background: '#fff', borderRadius: 12, overflow: 'hidden', border: '1px solid #e5e7eb', boxShadow: '0 1px 4px rgba(0,0,0,0.06)' }}>
                {loading ? (
                    <TableSkeleton rows={10} cols={9} />
                ) : (
                    <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
                        <thead>
                            <tr>
                                {['Invoice No', 'Series', 'Date', 'Customer', 'SO Ref', 'Grand Total', 'Status', 'Payment', 'Actions'].map(h => (
                                    <th key={h} style={h === 'Invoice No' ? { ...th, width: '120px' } : th}>{h}</th>
                                ))}
                            </tr>
                        </thead>
                        <tbody>
                            {invoices.length === 0 ? (
                                <tr>
                                    <td colSpan={9} style={{ padding: 40, textAlign: 'center', color: loadError ? '#b91c1c' : '#9ca3af' }}>
                                        {loadError || `No ${viewMode === 'archived' ? 'archived' : ''} ${showingEstimates ? 'estimates' : 'invoices'} found.`}
                                    </td>
                                </tr>
                            ) : invoices
                            .filter(inv => {
                                if (!effectiveSeriesFilter) return true;
                                const selectedSrs = seriesOptions.find(s => String(s._id) === effectiveSeriesFilter);
                                if (!selectedSrs) return true;
                                
                                // Match by ID
                                if (String(inv.seriesId?._id || inv.seriesId || '') === effectiveSeriesFilter) return true;
                                
                                // Match by deduced series (Fallback for older records)
                                const deducedSeries = inv.invoiceNumber?.includes('/') ? 'JU/SALES' : 'ESTIMATE';
                                return selectedSrs.seriesName === deducedSeries;
                            })
                            .map((inv) => {
                            const pc = PAY_COLORS[inv.paymentStatus] || PAY_COLORS['Unpaid'];
                            const isDeleted = inv.isDeleted;
                            const isCancelled = inv.status === 'Cancelled';
                            return (
                                <tr key={inv._id} style={{ cursor: 'pointer', opacity: isDeleted || isCancelled ? 0.85 : 1, background: isCancelled ? '#f8fafc' : isDeleted ? '#fcfcfc' : 'transparent' }}
                                    onClick={() => navigate(PATHS.SALES.INVOICE_DETAIL(inv._id))}
                                    onMouseEnter={e => e.currentTarget.style.background = isDeleted ? '#fcfcfc' : '#f8f9fa'}
                                    onMouseLeave={e => e.currentTarget.style.background = isDeleted ? '#fcfcfc' : 'transparent'}>
                                    <td style={{ ...td, color: isDeleted ? '#94a3b8' : '#2563eb', fontWeight: 700, textDecoration: isDeleted ? 'line-through' : 'none' }}>
                                        {inv.displayInvoiceNumber || inv.invoiceNumber}
                                    </td>
                                    <td style={{ ...td, fontWeight: 600, color: '#475569' }}>
                                        {inv.seriesId?.seriesName || (inv.invoiceNumber?.includes('/') ? 'JU/SALES' : 'ESTIMATE')}
                                    </td>
                                    <td style={td}>{fmt(inv.invoiceDate)}</td>
                                    <td style={{ ...td, fontWeight: 500, color: '#1e293b' }}>{inv.customerName}</td>
                                    <td style={{ ...td, color: '#64748b' }}>{inv.soNumber || '—'}</td>
                                    <td style={{ ...td, color: isCancelled ? '#94a3b8' : '#16a34a', fontWeight: 700 }}>
                                        {isCancelled ? '₹0.00' : `₹${(inv.roundedTotal || inv.grandTotal || 0).toLocaleString('en-IN')}`}
                                    </td>
                                    <td style={td}>
                                        {(() => {
                                            const sc = STATUS_COLORS[inv.status] || STATUS_COLORS['Confirmed'];
                                            return <span style={{ padding: '2px 10px', borderRadius: 12, fontSize: 11, fontWeight: 700, background: sc.bg, color: sc.color, border: `1px solid ${sc.border}` }}>{inv.status}</span>
                                        })()}
                                    </td>
                                    <td style={td}>
                                        <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                                            <span style={{ padding: '2px 10px', borderRadius: 12, fontSize: 11, fontWeight: 700, background: pc.bg, color: pc.color, border: `1px solid ${pc.border}`, width: 'fit-content' }}>
                                                {inv.paymentStatus}
                                            </span>
                                            {inv.paymentStatus === 'Partially Paid' && !isDeleted && !isCancelled && rowOutstanding(inv) > 0.009 && (
                                                <span style={{ fontSize: 10, fontWeight: 700, color: '#2563eb' }}>
                                                    Outstanding ₹{rowOutstanding(inv).toLocaleString('en-IN')}
                                                </span>
                                            )}
                                            {isDeleted && (
                                                <span style={{ fontSize: 10, fontWeight: 800, color: '#dc2626', background: '#fef2f2', padding: '1px 8px', borderRadius: 4, border: '1px solid #fca5a5', width: 'fit-content' }}>
                                                    🗑 DELETED
                                                </span>
                                            )}
                                        </div>
                                    </td>
                                    <td style={td} onClick={e => e.stopPropagation()}>
                                        <div style={{ display: 'flex', gap: 6 }}>
                                            {!isDeleted ? (
                                                <>
                                                    <button onClick={() => navigate(PATHS.SALES.INVOICE_DETAIL(inv._id))}
                                                        style={{ padding: '5px 10px', background: '#f1f5f9', color: '#374151', border: '1px solid #e2e8f0', borderRadius: 6, cursor: 'pointer', fontSize: 12, fontWeight: 600 }}>
                                                        View
                                                    </button>
                                                    {canSettleRow(inv) && (
                                                        <button onClick={() => setSettleInvoiceId(inv._id)}
                                                            data-testid="receive-settle-btn"
                                                            title={`Receive payment / settle outstanding ₹${rowOutstanding(inv).toLocaleString('en-IN')}`}
                                                            style={{ padding: '5px 10px', background: '#f0fdfa', color: '#0f766e', border: '1px solid #5eead4', borderRadius: 6, cursor: 'pointer', fontSize: 12, fontWeight: 700, whiteSpace: 'nowrap' }}>
                                                            Receive / Settle
                                                        </button>
                                                    )}
                                                    {canDeleteRow(inv) && inv.status !== 'Cancelled' && (
                                                        <button onClick={(e) => handleDelete(e, inv)}
                                                            title={rowIsEstimate(inv) || showingEstimates ? 'Delete Estimate' : 'Delete Invoice (Latest Only)'}
                                                            style={{ padding: '5px 10px', background: '#fef2f2', color: '#dc2626', border: '1px solid #fca5a5', borderRadius: 6, cursor: 'pointer', fontSize: 13 }}>
                                                            🗑
                                                        </button>
                                                    )}
                                                </>
                                            ) : (
                                                <button onClick={(e) => handleRestore(e, inv)}
                                                    style={{ padding: '5px 12px', background: '#f0fdf4', color: '#16a34a', border: '1px solid #86efac', borderRadius: 6, cursor: 'pointer', fontSize: 12, fontWeight: 700 }}>
                                                    ♻ Restore
                                                </button>
                                            )}
                                        </div>
                                    </td>
                                </tr>
                            );
                        })}
                    </tbody>
                </table>
                )}
            </div>

            <ReceiveSettleModal
                open={!!settleInvoiceId}
                invoiceId={settleInvoiceId}
                onClose={() => setSettleInvoiceId(null)}
                onSaved={handleSettlementSaved}
            />

            <SalesInvoiceCancelDeleteModal
                open={!!deleteTarget}
                mode="delete"
                documentKind="estimate"
                invoiceNumber={deleteTarget?.displayInvoiceNumber || deleteTarget?.invoiceNumber}
                salesInvoiceId={deleteTarget?._id}
                estimateDate={deleteTarget?.invoiceDate ? fmt(deleteTarget.invoiceDate) : '—'}
                customerName={deleteTarget?.customerName || '—'}
                amount={deleteTarget?.roundedTotal ?? deleteTarget?.grandTotal}
                soId={deleteTarget?.soId}
                soNumber={deleteTarget?.soNumber}
                onClose={() => !deleteSubmitting && setDeleteTarget(null)}
                onConfirm={handleEstimateDeleteConfirm}
                submitting={deleteSubmitting}
            />
        </div>
    );
}
