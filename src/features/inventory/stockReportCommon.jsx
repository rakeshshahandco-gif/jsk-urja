import React, { useState, useEffect, useCallback, useRef } from 'react';
import toast from 'react-hot-toast';
import apiClient from '@/services/api';
import { getMyUiPreferences, updateMyUiPreferences } from '@/services/userUiPreferencesApi';

/** Shared by the Raw Material, Finished Goods and Stock Movement Ledger reports only. */

export const DEFAULT_TIME_ZONE = 'Asia/Kolkata';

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
export const toDmy = (ymd) => (ymd ? ymd.split('-').reverse().join('-') : '');

/** Current FY → FY start..today; previous FY → FY start..FY end; future FY → FY start..FY start. */
export const getFyDefaults = (fy, timeZone) => {
    if (!fy?.startDate || !fy?.endDate) return null;
    const fyStart = utcYmd(fy.startDate);
    const fyEnd = utcYmd(fy.endDate);
    if (!fyStart || !fyEnd) return null;
    const today = todayYmd(timeZone);
    const dateTo = today < fyStart ? fyStart : today > fyEnd ? fyEnd : today;
    return { name: fy.name, fyStart, fyEnd, dateFrom: fyStart, dateTo };
};

export const validateRange = ({ dateFrom, dateTo }, fy) => {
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

export const SHRINK = { width: '1%', whiteSpace: 'nowrap' };

const prefStorageKey = (reportKey, userId, companyId) => `jsk_report_columns:${reportKey}:${userId}:${companyId}`;

/**
 * Column visibility per report + user + company: saved in the user's UI preferences
 * (preferences.reportColumns[reportKey][companyId]) and mirrored in localStorage;
 * the newer of the two wins on load.
 */
export function useColumnPrefs({ reportKey, columns, enabled, userId, companyId }) {
    const toggleableRef = useRef([]);
    toggleableRef.current = columns.filter((c) => !c.locked).map((c) => c.key);
    const sanitize = useCallback(
        (arr) => (Array.isArray(arr) ? [...new Set(arr.filter((k) => toggleableRef.current.includes(k)))] : []),
        [],
    );

    const [hidden, setHidden] = useState([]);
    const scopeRef = useRef('');
    const dirtyRef = useRef(false);
    const pendingRef = useRef(null);
    const timerRef = useRef(null);

    const flush = useCallback(() => {
        clearTimeout(timerRef.current);
        const pending = pendingRef.current;
        pendingRef.current = null;
        if (!pending) return;
        updateMyUiPreferences({ reportColumns: { [reportKey]: { [pending.companyId]: pending.entry } } })
            .catch((err) => console.warn(`[${reportKey}] Column preference not saved to server (kept on this browser):`, err?.message));
    }, [reportKey]);

    useEffect(() => {
        flush();
        dirtyRef.current = false;
        if (!enabled || !userId || !companyId) {
            scopeRef.current = '';
            setHidden([]);
            return undefined;
        }
        const scope = `${userId}:${companyId}`;
        scopeRef.current = scope;
        let local = null;
        try { local = JSON.parse(localStorage.getItem(prefStorageKey(reportKey, userId, companyId)) || 'null'); } catch { local = null; }
        setHidden(local ? sanitize(local.hidden) : []);

        let cancelled = false;
        getMyUiPreferences()
            .then((res) => {
                if (cancelled || dirtyRef.current || scopeRef.current !== scope) return;
                const server = res?.preferences?.reportColumns?.[reportKey]?.[companyId];
                if (!server || !Array.isArray(server.hidden)) return;
                if (local?.updatedAt && server.updatedAt && String(local.updatedAt) > String(server.updatedAt)) return;
                setHidden(sanitize(server.hidden));
                try { localStorage.setItem(prefStorageKey(reportKey, userId, companyId), JSON.stringify(server)); } catch { /* storage unavailable */ }
            })
            .catch(() => { /* keep local copy */ });
        return () => { cancelled = true; };
    }, [reportKey, enabled, userId, companyId, flush, sanitize]);

    useEffect(() => () => flush(), [flush]);

    const save = useCallback((next) => {
        if (!userId || !companyId) return;
        const clean = sanitize(next);
        dirtyRef.current = true;
        setHidden(clean);
        const entry = { hidden: clean, updatedAt: new Date().toISOString() };
        try { localStorage.setItem(prefStorageKey(reportKey, userId, companyId), JSON.stringify(entry)); } catch { /* storage unavailable */ }
        pendingRef.current = { companyId, entry };
        clearTimeout(timerRef.current);
        timerRef.current = setTimeout(flush, 400);
    }, [reportKey, userId, companyId, flush, sanitize]);

    const toggle = useCallback((key) => {
        if (!toggleableRef.current.includes(key)) return;
        save(hidden.includes(key) ? hidden.filter((k) => k !== key) : [...hidden, key]);
    }, [hidden, save]);

    return {
        hidden,
        toggle,
        showAll: useCallback(() => save([]), [save]),
        resetColumns: useCallback(() => save([]), [save]),
    };
}

const MENU_WIDTH = 240;

export function ColumnsMenu({ columns, hidden, onToggle, onShowAll, onReset }) {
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

const EXPORT_TIMEOUT_MS = 180000;

const fileNameFromDisposition = (header) => {
    const value = String(header || '');
    const star = /filename\*=UTF-8''([^;]+)/i.exec(value);
    if (star) {
        try { return decodeURIComponent(star[1]); } catch { /* fall through */ }
    }
    const plain = /filename="?([^";]+)"?/i.exec(value);
    return plain ? plain[1] : '';
};

const describeExportError = async (error, label) => {
    const data = error?.response?.data;
    if (data instanceof Blob) {
        try {
            const parsed = JSON.parse(await data.text());
            if (parsed?.message) return parsed.message;
        } catch { /* not JSON */ }
    }
    if (error?.code === 'ECONNABORTED') return `${label} took too long. Please narrow the period or try again.`;
    if (!error?.response) return `${label} failed: the server could not be reached.`;
    return `${label} failed (HTTP ${error.response.status}).`;
};

const printPdfBlob = (blob) => {
    const url = window.URL.createObjectURL(blob);
    const frame = document.createElement('iframe');
    frame.setAttribute('aria-hidden', 'true');
    frame.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0;visibility:hidden';
    frame.onload = () => {
        try {
            frame.contentWindow.focus();
            frame.contentWindow.print();
        } catch {
            window.open(url, '_blank', 'noopener');
        }
    };
    frame.src = url;
    document.body.appendChild(frame);
    setTimeout(() => { frame.remove(); window.URL.revokeObjectURL(url); }, 10 * 60 * 1000);
};

const downloadBlob = (blob, fileName) => {
    const url = window.URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = fileName;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => window.URL.revokeObjectURL(url), 60000);
};

const FORMAT_LABEL = { pdf: 'PDF', print: 'Print', xlsx: 'Excel export' };

/** PDF / Print / Excel via GET /stock/report-export using the report's applied filters and visible columns. */
export function useStockReportExport() {
    const [busy, setBusy] = useState(null);
    const busyRef = useRef(false);

    const run = useCallback(async (format, params) => {
        if (busyRef.current) return;
        busyRef.current = true;
        setBusy(format);
        const label = FORMAT_LABEL[format] || 'Export';
        try {
            const res = await apiClient.get('/stock/report-export', {
                params: { ...params, format: format === 'print' ? 'pdf' : format },
                responseType: 'blob',
                timeout: EXPORT_TIMEOUT_MS,
            });
            const blob = res.data;
            if (blob.type && blob.type.includes('application/json')) {
                let message = `${label} failed.`;
                try { message = JSON.parse(await blob.text()).message || message; } catch { /* keep generic */ }
                toast.error(message);
                return;
            }
            const fileName = fileNameFromDisposition(res.headers?.['content-disposition']) || `stock-report.${format === 'xlsx' ? 'xlsx' : 'pdf'}`;
            if (format === 'print') {
                printPdfBlob(new Blob([blob], { type: 'application/pdf' }));
            } else {
                downloadBlob(blob, fileName);
                toast.success(`${format === 'xlsx' ? 'Excel' : 'PDF'} downloaded`);
            }
        } catch (error) {
            toast.error(await describeExportError(error, label));
        } finally {
            busyRef.current = false;
            setBusy(null);
        }
    }, []);

    return { busy, run };
}

export function ExportToolbar({ busy, disabled, onExport }) {
    const btn = (format, text, title) => {
        const isBusy = busy === format;
        const off = disabled || !!busy;
        return (
            <button type="button" key={format} title={title} disabled={off} onClick={() => onExport(format)}
                style={{ padding: '6px 11px', background: '#fff', color: off && !isBusy ? '#94a3b8' : '#334155', border: '1px solid #cbd5e1', borderRadius: 6, cursor: off ? 'not-allowed' : 'pointer', fontSize: 13, fontWeight: 600, whiteSpace: 'nowrap', opacity: off && !isBusy ? 0.7 : 1 }}>
                {isBusy ? `${text}…` : text}
            </button>
        );
    };
    return (
        <div role="group" aria-label="Export" style={{ display: 'flex', gap: 6 }}>
            {btn('pdf', 'PDF', 'Download PDF of the applied filters and visible columns')}
            {btn('print', 'Print', 'Print the applied filters and visible columns')}
            {btn('xlsx', 'Excel', 'Download Excel (XLSX) of the applied filters and visible columns')}
        </div>
    );
}
