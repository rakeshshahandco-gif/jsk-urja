import React from 'react';

const th = { padding: '7px 10px', textAlign: 'left', color: '#6b7280', fontWeight: 700, borderBottom: '2px solid #e5e7eb', fontSize: 10, textTransform: 'uppercase', background: '#f9fafb', whiteSpace: 'nowrap' };
const td = { padding: '7px 10px', fontSize: 12, borderBottom: '1px solid #f3f4f6', color: '#374151' };

const TYPE_STYLE = {
    'Receipt': { color: '#15803d', bg: '#f0fdf4' },
    'Discount Allowed': { color: '#b45309', bg: '#fffbeb' },
    'Short Payment / Write-off': { color: '#b91c1c', bg: '#fef2f2' },
    'Credit Note Adjustment': { color: '#1d4ed8', bg: '#eff6ff' },
};

const fmtDate = (d) => (d ? new Date(d).toLocaleDateString('en-GB', { day: '2-digit', month: '2-digit', year: 'numeric' }) : '—');
const fmtMoney = (n) => `₹${(Number(n) || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/**
 * Read-only settlement history for one Sales Invoice:
 * Date | Voucher No. | Type | Amount | Mode | Reference | User.
 * Reversed (cancelled) vouchers stay visible, struck through and marked — history is never overwritten.
 */
export default function InvoiceSettlementHistory({ rows = [], title = 'Settlement History', compact = false }) {
    return (
        <div className="no-print" data-testid="invoice-settlement-history" style={{ marginTop: compact ? 0 : 16, padding: compact ? 0 : 14, background: compact ? 'transparent' : '#f8fafc', borderRadius: 10, border: compact ? 'none' : '1px solid #e2e8f0' }}>
            <div style={{ fontWeight: 800, fontSize: 12, color: '#475569', marginBottom: 8, textTransform: 'uppercase' }}>{title}</div>
            {rows.length === 0 ? (
                <div style={{ fontSize: 12, color: '#94a3b8', padding: '6px 0' }}>No receipts or settlements recorded yet.</div>
            ) : (
                <div style={{ overflowX: 'auto' }}>
                    <table style={{ width: '100%', borderCollapse: 'collapse' }}>
                        <thead>
                            <tr>
                                {['Date', 'Voucher No.', 'Type', 'Amount', 'Mode', 'Reference', 'User'].map((h) => <th key={h} style={th}>{h}</th>)}
                            </tr>
                        </thead>
                        <tbody>
                            {rows.map((r) => {
                                const st = TYPE_STYLE[r.type] || TYPE_STYLE.Receipt;
                                const strike = r.reversed ? { textDecoration: 'line-through', opacity: 0.6 } : {};
                                return (
                                    <tr key={r.id}>
                                        <td style={{ ...td, ...strike }}>
                                            {fmtDate(r.date)}
                                            {r.settledOn && r.date && fmtDate(r.settledOn) !== fmtDate(r.date) && (
                                                <div style={{ fontSize: 10, color: '#94a3b8' }} title="Date this receipt was allocated to the invoice">allocated {fmtDate(r.settledOn)}</div>
                                            )}
                                        </td>
                                        <td style={{ ...td, ...strike, fontWeight: 600 }}>{r.voucherNo || '—'}</td>
                                        <td style={td}>
                                            <span style={{ padding: '2px 8px', borderRadius: 10, fontSize: 11, fontWeight: 700, background: st.bg, color: st.color }}>{r.type}</span>
                                            {r.reversed && <span style={{ marginLeft: 6, fontSize: 10, fontWeight: 700, color: '#6b7280' }}>REVERSED</span>}
                                            {r.legacy && <span style={{ marginLeft: 6, fontSize: 10, fontWeight: 700, color: '#92400e' }} title={r.remarks}>LEGACY</span>}
                                        </td>
                                        <td style={{ ...td, ...strike, fontWeight: 700, textAlign: 'right' }}>{fmtMoney(r.amount)}</td>
                                        <td style={{ ...td, ...strike }}>{r.mode || '—'}</td>
                                        <td style={{ ...td, ...strike }}>{r.reference || '—'}</td>
                                        <td style={{ ...td, ...strike }}>{r.user || '—'}</td>
                                    </tr>
                                );
                            })}
                        </tbody>
                    </table>
                </div>
            )}
        </div>
    );
}
