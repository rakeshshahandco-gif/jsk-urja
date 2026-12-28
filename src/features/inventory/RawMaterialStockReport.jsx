import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import api from '../../config/api';
import { BrandedLoader } from '@/components/ui/BrandedLoading';
import { useAuth } from '@/hooks/useAuth';
import { useCompany } from '@/contexts/CompanyContext';
import { useFinancialYear } from '@/contexts/FinancialYearContext';
import { getMyUiPreferences, updateMyUiPreferences } from '@/services/userUiPreferencesApi';

const fmt = (n) => Number(n || 0).toFixed(2);
const fmtVal = (n) => '₹' + Number(n || 0).toLocaleString('en-IN', { minimumFractionDigits: 0 });

const DEFAULT_TIME_ZONE = 'Asia/Kolkata';
const PREF_REPORT_KEY = 'rawMaterialStock';
const prefStorageKey = (userId, companyId) => `jsk_report_columns:${PREF_REPORT_KEY}:${userId}:${companyId}`;

const pad2 = (n) => String(n).padStart(2, '0');
// FY master dates are UTC calendar dates (see backend fyUtils.parseUtcDateOnly).
const utcYmd = (value) => {
    const d = new Date(value);
    if (Number.isNaN(d.getTime())) return '';
    return `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}`;
};
const todayYmd = (timeZone) => {
    try {
        return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
    } catch {
        return new Intl.DateTimeFormat('en-CA', { timeZone: DEFAULT_TIME_ZONE, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
    }
};
const toDmy = (ymd) => (ymd ? ymd.split('-').reverse().join('-') : '');

/** Current FY → FY start..today; previous FY → FY start..FY end; future FY → FY start..FY start. */
const getFyDefaults = (fy, timeZone) => {
    if (!fy?.startDate || !fy?.endDate) return null;
    const fyStart = utcYmd(fy.startDate);
    const fyEnd = utcYmd(fy.endDate);
    if (!fyStart || !fyEnd) return null;
    const today = todayYmd(timeZone);
    const dateTo = today < fyStart ? fyStart : today > fyEnd ? fyEnd : today;
    return { name: fy.name, fyStart, fyEnd, dateFrom: fyStart, dateTo };
};

const validateRange = ({ dateFrom, dateTo }, fy) => {
    if (fy) {
        if (!dateFrom || !dateTo) return 'Select both From and To dates.';
        if (dateFrom > dateTo) return 'From date cannot be after To date.';
        if (dateFrom < fy.fyStart || dateTo > fy.fyEnd) {
            return `Dates must be within FY ${fy.name} (${toDmy(fy.fyStart)} to ${toDmy(fy.fyEnd)}).`;
        }
        return '';
    }
    if (dateFrom && dateTo && dateFrom > dateTo) return 'From date cannot be after To date.';
    return '';
};

const thBase = { padding: '9px 12px', color: '#475569', fontWeight: 600, whiteSpace: 'nowrap', borderBottom: '1px solid #e2e8f0' };
const tdBase = { padding: '7px 12px' };
const SHRINK = { width: '1%', whiteSpace: 'nowrap' };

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
const TOGGLEABLE_KEYS = RAW_COLUMNS.filter((c) => !c.locked).map((c) => c.key);
const DEFAULT_HIDDEN = [];
const sanitizeHidden = (arr) => (Array.isArray(arr) ? [...new Set(arr.filter((k) => TOGGLEABLE_KEYS.includes(k)))] : []);

/**
 * Column visibility per user + company: saved in the user's UI preferences
 * (preferences.reportColumns.rawMaterialStock[companyId]) and mirrored in localStorage;
 * the newer of the two wins on load.
 */
function useColumnPrefs({ enabled, userId, companyId }) {
    const [hidden, setHidden] = useState(DEFAULT_HIDDEN);
    const scopeRef = useRef('');
    const dirtyRef = useRef(false);
    const pendingRef = useRef(null);
    const timerRef = useRef(null);

    const flush = useCallback(() => {
        clearTimeout(timerRef.current);
        const pending = pendingRef.current;
        pendingRef.current = null;
        if (!pending) return;
        updateMyUiPreferences({ reportColumns: { [PREF_REPORT_KEY]: { [pending.companyId]: pending.entry } } })
            .catch((err) => console.warn('[RawMaterialStockReport] Column preference not saved to server (kept on this browser):', err?.message));
    }, []);

    useEffect(() => {
        flush();
        dirtyRef.current = false;
        if (!enabled || !userId || !companyId) {
            scopeRef.current = '';
            setHidden(DEFAULT_HIDDEN);
            return undefined;
        }
        const scope = `${userId}:${companyId}`;
        scopeRef.current = scope;
        let local = null;
        try { local = JSON.parse(localStorage.getItem(prefStorageKey(userId, companyId)) || 'null'); } catch { local = null; }
        setHidden(local ? sanitizeHidden(local.hidden) : DEFAULT_HIDDEN);

        let cancelled = false;
        getMyUiPreferences()
            .then((res) => {
                if (cancelled || dirtyRef.current || scopeRef.current !== scope) return;
                const server = res?.preferences?.reportColumns?.[PREF_REPORT_KEY]?.[companyId];
                if (!server || !Array.isArray(server.hidden)) return;
                if (local?.updatedAt && server.updatedAt && String(local.updatedAt) > String(server.updatedAt)) return;
                setHidden(sanitizeHidden(server.hidden));
                try { localStorage.setItem(prefStorageKey(userId, companyId), JSON.stringify(server)); } catch { /* storage unavailable */ }
            })
            .catch(() => { /* keep local copy */ });
        return () => { cancelled = true; };
    }, [enabled, userId, companyId, flush]);

    useEffect(() => () => flush(), [flush]);

    const save = useCallback((next) => {
        if (!userId || !companyId) return;
        const clean = sanitizeHidden(next);
        dirtyRef.current = true;
        setHidden(clean);
        const entry = { hidden: clean, updatedAt: new Date().toISOString() };
        try { localStorage.setItem(prefStorageKey(userId, companyId), JSON.stringify(entry)); } catch { /* storage unavailable */ }
        pendingRef.current = { companyId, entry };
        clearTimeout(timerRef.current);
        timerRef.current = setTimeout(flush, 400);
    }, [userId, companyId, flush]);

    const toggle = useCallback((key) => {
        if (!TOGGLEABLE_KEYS.includes(key)) return;
        save(hidden.includes(key) ? hidden.filter((k) => k !== key) : [...hidden, key]);
    }, [hidden, save]);

    return {
        hidden,
        toggle,
        showAll: useCallback(() => save([]), [save]),
        resetColumns: useCallback(() => save(DEFAULT_HIDDEN), [save]),
    };
}

const MENU_WIDTH = 240;

function ColumnsMenu({ columns, hidden, onToggle, onShowAll, onReset }) {
    const [open, setOpen] = useState(false);
    const [alignRight, setAlignRight] = useState(false);
    const [maxHeight, setMaxHeight] = useState(520);
    const wrapRef = useRef(null);

    useEffect(() => {
        if (!open) return undefined;
        const onDown = (e) => { if (wrapRef.current && !wrapRef.current.contains(e.target)) setOpen(false); };
        const onKey = (e) => { if (e.key === 'Escape') setOpen(false); };
        document.addEventListener('mousedown', onDown);
        document.addEventListener('keydown', onKey);
        return () => {
            document.removeEventListener('mousedown', onDown);
            document.removeEventListener('keydown', onKey);
        };
    }, [open]);

    const handleOpen = () => {
        const rect = wrapRef.current?.getBoundingClientRect();
        if (rect) {
            setAlignRight(rect.left + MENU_WIDTH > window.innerWidth - 8);
            setMaxHeight(Math.max(240, Math.min(520, window.innerHeight - rect.bottom - 16)));
        }
        setOpen((o) => !o);
    };

    const visibleCount = columns.filter((c) => c.locked || !hidden.includes(c.key)).length;
    const menuBtn = { flex: 1, padding: '5px 8px', fontSize: 12, borderRadius: 6, cursor: 'pointer', border: '1px solid #cbd5e1', background: '#f8fafc', color: '#334155', fontWeight: 600 };

    return (
        <div ref={wrapRef} style={{ position: 'relative' }}>
            <button type="button" aria-haspopup="true" aria-expanded={open} onClick={handleOpen}
                style={{ padding: '6px 12px', background: open ? '#e2e8f0' : '#f1f5f9', color: '#475569', border: '1px solid #cbd5e1', borderRadius: 6, cursor: 'pointer', fontSize: 13, whiteSpace: 'nowrap', height: '100%' }}>
                Columns ({visibleCount}/{columns.length}) ▾
            </button>
            {open && (
                <div role="menu" aria-label="Show or hide columns"
                    style={{ position: 'absolute', top: 'calc(100% + 6px)', [alignRight ? 'right' : 'left']: 0, zIndex: 50, width: MENU_WIDTH, maxHeight, display: 'flex', flexDirection: 'column', background: '#fff', border: '1px solid #e2e8f0', borderRadius: 8, boxShadow: '0 8px 24px rgba(15,23,42,0.14)' }}>
                    <div style={{ overflowY: 'auto', padding: '6px 0' }}>
                        {columns.map((c) => {
                            const checked = c.locked || !hidden.includes(c.key);
                            return (
                                <label key={c.key}
                                    style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '5px 12px', fontSize: 13, cursor: c.locked ? 'not-allowed' : 'pointer', color: c.locked ? '#94a3b8' : '#334155' }}>
                                    <input type="checkbox" checked={checked} disabled={c.locked} onChange={() => onToggle(c.key)} />
                                    <span>{c.menuLabel || c.label}</span>
                                    {c.locked && <span style={{ marginLeft: 'auto', fontSize: 10, color: '#94a3b8' }}>Always</span>}
                                </label>
                            );
                        })}
                    </div>
                    <div style={{ display: 'flex', gap: 6, padding: 8, borderTop: '1px solid #e2e8f0' }}>
                        <button type="button" onClick={onShowAll} style={menuBtn}>Show All Columns</button>
                        <button type="button" onClick={onReset} style={menuBtn}>Reset Columns</button>
                    </div>
                </div>
            )}
        </div>
    );
}

export default function RawMaterialStockReport({ showAgeing = false }) {
    const { user } = useAuth();
    const { selectedCompany } = useCompany();
    const { selectedFYObject, loading: fyLoading } = useFinancialYear();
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

    const { hidden, toggle, showAll, resetColumns } = useColumnPrefs({ enabled: !showAgeing, userId, companyId });
    const visibleColumns = useMemo(() => RAW_COLUMNS.filter((c) => c.locked || !hidden.includes(c.key)), [hidden]);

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
