import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import api from '../../config/api';
import { BrandedLoader } from '@/components/ui/BrandedLoading';
import { useAuth } from '@/hooks/useAuth';
import { useCompany } from '@/contexts/CompanyContext';
import { useFinancialYear } from '@/contexts/FinancialYearContext';
import {
    DEFAULT_TIME_ZONE,
    SHRINK,
    toDmy,
    getFyDefaults,
    validateRange,
    useColumnPrefs,
    ColumnsMenu,
    useStockReportExport,
    ExportToolbar,
} from './stockReportCommon';

const fmt = (n) => Number(n || 0).toFixed(2);
const fmtVal = (n) => '₹' + Number(n || 0).toLocaleString('en-IN', { minimumFractionDigits: 0 });

const thBase = { padding: '9px 12px', color: '#475569', fontWeight: 600, whiteSpace: 'nowrap', borderBottom: '1px solid #e2e8f0' };
const tdBase = { padding: '7px 12px' };

const RAW_COLUMNS = [
    { key: 'sr', label: '#', menuLabel: '# (Sr. No.)', thAlign: 'center', style: { ...SHRINK, textAlign: 'center', color: '#94a3b8' }, render: (r, i) => i + 1 },
    { key: 'itemCode', label: 'Item Code', locked: true, style: { fontFamily: 'monospace', fontWeight: 600, color: '#3b82f6', minWidth: 90, overflowWrap: 'anywhere' }, render: (r) => r.itemCode },
    { key: 'itemName', label: 'Item Name', locked: true, style: { fontWeight: 500, minWidth: 160, overflowWrap: 'anywhere' }, render: (r) => r.itemName },
    {
        key: 'itemType', label: 'Type', style: SHRINK,
        render: (r) => <span style={{ fontSize: 10, background: '#f1f5f9', padding: '2px 6px', borderRadius: 4, color: '#64748b', fontWeight: 600 }}>{r.itemType || '—'}</span>,
    },
    { key: 'uom', label: 'UOM', style: { ...SHRINK, color: '#64748b' }, render: (r) => r.uom },
    { key: 'openingQty', label: 'Opening', style: { ...SHRINK, textAlign: 'right' }, render: (r) => fmt(r.openingQty) },
    { key: 'purchaseQty', label: 'Purchase (GRN)', style: { ...SHRINK, textAlign: 'right', color: '#10b981', fontWeight: 600 }, render: (r) => `+${fmt(r.purchaseQty)}` },
    { key: 'consumedQty', label: 'Consumed', style: { ...SHRINK, textAlign: 'right', color: '#f59e0b' }, render: (r) => `-${fmt(r.consumedQty)}` },
    { key: 'returnedQty', label: 'Returned', style: { ...SHRINK, textAlign: 'right', color: '#10b981' }, render: (r) => `+${fmt(r.returnedQty)}` },
    { key: 'replacementQty', label: 'Replacement', style: { ...SHRINK, textAlign: 'right', color: '#f59e0b' }, render: (r) => `-${fmt(r.replacementQty)}` },
    { key: 'rejectionQty', label: 'Rejection', style: { ...SHRINK, textAlign: 'right', color: '#ef4444' }, render: (r) => `-${fmt(r.rejectionQty)}` },
    { key: 'closingQty', label: 'Closing', style: { ...SHRINK, textAlign: 'right', fontWeight: 700 }, render: (r) => fmt(r.closingQty) },
    {
        key: 'currentStock', label: 'Current Stock', style: { ...SHRINK, textAlign: 'right', fontWeight: 600 },
        cellStyle: (r) => ({ color: r.belowReorder ? '#ef4444' : '#1e293b' }), render: (r) => fmt(r.currentStock),
    },
    { key: 'stockValue', label: 'Value (₹)', style: { ...SHRINK, textAlign: 'right' }, render: (r) => `₹${Number(r.stockValue || 0).toLocaleString('en-IN')}` },
    {
        key: 'status', label: 'Status', style: { ...SHRINK, textAlign: 'center' },
        render: (r) => (
            <span style={{ padding: '2px 8px', borderRadius: 20, fontSize: 11, fontWeight: 600, background: r.belowReorder ? '#fee2e2' : '#dcfce7', color: r.belowReorder ? '#dc2626' : '#16a34a' }}>
                {r.belowReorder ? 'Low Stock' : 'OK'}
            </span>
        ),
    },
];

export default function RawMaterialStockReport({ showAgeing = false }) {
    const { user } = useAuth();
    const { selectedCompany } = useCompany();
    const { selectedFY, selectedFYObject, loading: fyLoading } = useFinancialYear();
    const userId = user?._id || user?.id || '';
    const companyId = selectedCompany?._id || '';
    const timeZone = selectedCompany?.timezone || DEFAULT_TIME_ZONE;

    const [rows, setRows] = useState([]);
    const [loading, setLoading] = useState(false);
    const [dates, setDates] = useState({ dateFrom: '', dateTo: '' });
    const [applied, setApplied] = useState(showAgeing ? { dateFrom: '', dateTo: '' } : null);
    const [search, setSearch] = useState('');
    const [reloadKey, setReloadKey] = useState(0);
    const [dateError, setDateError] = useState('');
    const [summary, setSummary] = useState({ totalValue: 0, belowReorder: 0, totalItems: 0 });
    const requestSeq = useRef(0);

    const fyRange = useMemo(
        () => (showAgeing ? null : getFyDefaults(selectedFYObject, timeZone)),
        [showAgeing, selectedFYObject, timeZone],
    );
    const fyPending = !showAgeing && fyLoading && !!companyId;

    const { hidden, toggle, showAll, resetColumns } = useColumnPrefs({ reportKey: 'rawMaterialStock', columns: RAW_COLUMNS, enabled: !showAgeing, userId, companyId });
    const visibleColumns = useMemo(() => RAW_COLUMNS.filter((c) => c.locked || !hidden.includes(c.key)), [hidden]);
    const exporter = useStockReportExport();

    useEffect(() => {
        if (showAgeing || fyPending) return;
        const d = fyRange ? { dateFrom: fyRange.dateFrom, dateTo: fyRange.dateTo } : { dateFrom: '', dateTo: '' };
        setDates(d);
        setApplied(d);
        setDateError('');
    }, [showAgeing, fyPending, fyRange, companyId]);

    const fetchReport = useCallback(async () => {
        if (!applied) return;
        const seq = ++requestSeq.current;
        setLoading(true);
        try {
            const params = {};
            if (applied.dateFrom) params.dateFrom = applied.dateFrom;
            if (applied.dateTo) params.dateTo = applied.dateTo;
            if (search) params.search = search;
            const res = await api.get('/stock/raw-material-report', params);
            if (seq !== requestSeq.current) return;
            const data = res.data || [];
            setRows(data);
            setSummary({
                totalItems: data.length,
                totalValue: data.reduce((s, r) => s + (r.stockValue || 0), 0),
                belowReorder: data.filter(r => r.belowReorder).length,
            });
        } catch (e) {
            console.error(e);
        } finally {
            if (seq === requestSeq.current) setLoading(false);
        }
    }, [applied, search]);

    useEffect(() => { fetchReport(); }, [fetchReport, reloadKey]);

    const handleDateChange = (field, value) => {
        setDates((p) => ({ ...p, [field]: value }));
        if (showAgeing) setApplied((p) => ({ ...(p || {}), [field]: value }));
        else setDateError('');
    };

    const handleSearch = () => {
        if (!showAgeing) {
            const err = validateRange(dates, fyRange);
            if (err) { setDateError(err); return; }
            setDateError('');
            setApplied({ ...dates });
        }
        setReloadKey((k) => k + 1);
    };

    const handleReset = () => {
        const d = !showAgeing && fyRange ? { dateFrom: fyRange.dateFrom, dateTo: fyRange.dateTo } : { dateFrom: '', dateTo: '' };
        setDates(d);
        setApplied(d);
        setSearch('');
        setDateError('');
        setReloadKey((k) => k + 1);
    };

    const handleExport = (format) => {
        if (!applied) return;
        exporter.run(format, {
            report: 'raw',
            dateFrom: applied.dateFrom || undefined,
            dateTo: applied.dateTo || undefined,
            search: search || undefined,
            columns: visibleColumns.map((c) => c.key).join(','),
            fyLabel: fyRange?.name || selectedFY || undefined,
        });
    };

    const dateInputStyle = { padding: '6px 10px', border: `1px solid ${dateError ? '#f87171' : '#cbd5e1'}`, borderRadius: 6, fontSize: 13 };
    const fyBounds = fyRange ? { min: fyRange.fyStart, max: fyRange.fyEnd } : {};
    const fyTitle = fyRange ? `FY ${fyRange.name}: ${toDmy(fyRange.fyStart)} to ${toDmy(fyRange.fyEnd)}` : undefined;

    return (
        <div style={{ padding: 24, fontFamily: 'Inter, sans-serif' }}>
            <h2 style={{ margin: '0 0 4px', fontSize: 22, fontWeight: 700, color: '#1e293b' }}>{showAgeing ? 'Stock Ageing Analysis' : 'Raw Material Stock Report'}</h2>
            <p style={{ margin: '0 0 18px', color: '#64748b', fontSize: 13 }}>{showAgeing ? 'Analysis of stock based on how long it has been in the warehouse' : 'Opening + Purchase − Consumed − Replacement − Rejection = Closing'}</p>

            {/* Summary Cards */}
            <div style={{ display: 'flex', gap: 14, marginBottom: 18, flexWrap: 'wrap' }}>
                {[
                    { label: 'Total Items', value: summary.totalItems, color: '#3b82f6' },
                    { label: 'Total Stock Value', value: fmtVal(summary.totalValue), color: '#10b981' },
                    { label: 'Below Reorder Level', value: summary.belowReorder, color: '#ef4444' },
                ].map(c => (
                    <div key={c.label} style={{ background: '#fff', border: `1px solid #e2e8f0`, borderRadius: 10, padding: '14px 20px', minWidth: 160, boxShadow: '0 1px 3px rgba(0,0,0,0.06)' }}>
                        <div style={{ fontSize: 11, color: '#94a3b8', marginBottom: 4, textTransform: 'uppercase', letterSpacing: '0.05em' }}>{c.label}</div>
                        <div style={{ fontSize: 22, fontWeight: 700, color: c.color }}>{c.value}</div>
                    </div>
                ))}
            </div>

            {/* Filters */}
            <div style={{ display: 'flex', gap: 10, marginBottom: 16, flexWrap: 'wrap', background: '#f8fafc', padding: '12px 16px', borderRadius: 8, border: '1px solid #e2e8f0' }}>
                <input type="date" aria-label="From date" title={fyTitle} value={dates.dateFrom} {...fyBounds} onChange={e => handleDateChange('dateFrom', e.target.value)}
                    style={dateInputStyle} />
                <span style={{ alignSelf: 'center', color: '#94a3b8' }}>to</span>
                <input type="date" aria-label="To date" title={fyTitle} value={dates.dateTo} {...fyBounds} onChange={e => handleDateChange('dateTo', e.target.value)}
                    style={dateInputStyle} />
                <input placeholder="Search item..." value={search} onChange={e => setSearch(e.target.value)}
                    style={{ padding: '6px 10px', border: '1px solid #cbd5e1', borderRadius: 6, fontSize: 13, minWidth: 180 }} />
                <button onClick={handleSearch} style={{ padding: '6px 16px', background: '#3b82f6', color: '#fff', border: 'none', borderRadius: 6, cursor: 'pointer', fontSize: 13, fontWeight: 600 }}>Search</button>
                <button onClick={handleReset}
                    style={{ padding: '6px 12px', background: '#f1f5f9', color: '#475569', border: '1px solid #cbd5e1', borderRadius: 6, cursor: 'pointer', fontSize: 13 }}>Reset</button>
                {!showAgeing && (
                    <ColumnsMenu columns={RAW_COLUMNS} hidden={hidden} onToggle={toggle} onShowAll={showAll} onReset={resetColumns} />
                )}
                {!showAgeing && (
                    <ExportToolbar busy={exporter.busy} disabled={!applied || loading || fyPending} onExport={handleExport} />
                )}
                {dateError && (
                    <div role="alert" style={{ flexBasis: '100%', color: '#dc2626', fontSize: 12 }}>{dateError}</div>
                )}
            </div>

            {/* Table */}
            {loading || fyPending ? (
                <BrandedLoader size={100} />
            ) : showAgeing ? (
                <div style={{ overflowX: 'auto', borderRadius: 10, border: '1px solid #e2e8f0', boxShadow: '0 1px 4px rgba(0,0,0,0.06)' }}>
                    <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
                        <thead>
                            <tr style={{ background: '#f1f5f9' }}>
                                {['#', 'Item Code', 'Item Name', 'UOM', 'Current Stock', 'Value (₹)', '0-30 Days', '31-60 Days', '61-90 Days', '> 90 Days', 'Last Inward'].map(h => (
                                    <th key={h} style={{ padding: '9px 12px', textAlign: h === '#' ? 'center' : 'left', color: '#475569', fontWeight: 600, whiteSpace: 'nowrap', borderBottom: '1px solid #e2e8f0' }}>{h}</th>
                                ))}
                            </tr>
                        </thead>
                        <tbody>
                            {rows.length === 0 ? (
                                <tr><td colSpan={14} style={{ textAlign: 'center', padding: 32, color: '#94a3b8' }}>No items found</td></tr>
                            ) : rows.map((r, i) => (
                                <tr key={r.itemId} style={{ background: i % 2 === 0 ? '#fff' : '#f8fafc', borderBottom: '1px solid #e2e8f0' }}>
                                    <td style={{ padding: '7px 12px', textAlign: 'center', color: '#94a3b8' }}>{i + 1}</td>
                                    <td style={{ padding: '7px 12px', fontFamily: 'monospace', fontWeight: 600, color: '#3b82f6' }}>{r.itemCode}</td>
                                    <td style={{ padding: '7px 12px', fontWeight: 500 }}>{r.itemName}</td>
                                    <td style={{ padding: '7px 12px', color: '#64748b' }}>{r.uom}</td>
                                    <td style={{ padding: '7px 12px', textAlign: 'right', fontWeight: 600, color: '#1e293b' }}>{fmt(r.currentStock)}</td>
                                    <td style={{ padding: '7px 12px', textAlign: 'right' }}>₹{Number(r.stockValue || 0).toLocaleString('en-IN')}</td>
                                    <td style={{ padding: '7px 12px', textAlign: 'right' }}>{fmt(r.ageing?.bucket1 || 0)}</td>
                                    <td style={{ padding: '7px 12px', textAlign: 'right' }}>{fmt(r.ageing?.bucket2 || 0)}</td>
                                    <td style={{ padding: '7px 12px', textAlign: 'right' }}>{fmt(r.ageing?.bucket3 || 0)}</td>
                                    <td style={{ padding: '7px 12px', textAlign: 'right', color: (r.ageing?.bucket4 > 0) ? '#ef4444' : 'inherit', fontWeight: (r.ageing?.bucket4 > 0) ? 600 : 400 }}>{fmt(r.ageing?.bucket4 || 0)}</td>
                                    <td style={{ padding: '7px 12px' }}>{r.lastInwardDate ? new Date(r.lastInwardDate).toLocaleDateString() : '—'}</td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
            ) : (
                <div style={{ overflowX: 'auto', borderRadius: 10, border: '1px solid #e2e8f0', boxShadow: '0 1px 4px rgba(0,0,0,0.06)' }}>
                    <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
                        <thead>
                            <tr style={{ background: '#f1f5f9' }}>
                                {visibleColumns.map(c => (
                                    <th key={c.key} style={{ ...thBase, textAlign: c.thAlign || 'left', width: c.style?.width }}>{c.label}</th>
                                ))}
                            </tr>
                        </thead>
                        <tbody>
                            {rows.length === 0 ? (
                                <tr><td colSpan={visibleColumns.length} style={{ textAlign: 'center', padding: 32, color: '#94a3b8' }}>No items found</td></tr>
                            ) : rows.map((r, i) => (
                                <tr key={r.itemId} style={{ background: i % 2 === 0 ? '#fff' : '#f8fafc', borderBottom: '1px solid #e2e8f0' }}>
                                    {visibleColumns.map(c => (
                                        <td key={c.key} style={{ ...tdBase, ...c.style, ...(c.cellStyle ? c.cellStyle(r) : null) }}>{c.render(r, i)}</td>
                                    ))}
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
            )}
        </div>
    );
}
