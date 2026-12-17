import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { X, AlertTriangle, ShieldAlert } from 'lucide-react';
import toast from 'react-hot-toast';
import { getInvoiceSettlement, saveInvoiceSettlement, setupSettlementLedgers } from '@/services/salesApi';
import {
    coerceInstrumentForAccount,
    defaultInstrumentForAccount,
    getInstrumentOptionsForAccount,
    getInstrumentRefMeta,
    validateInstrumentForAccount,
} from '@/features/accounts/utils/cashBankInstrument';
import InvoiceSettlementHistory from './InvoiceSettlementHistory';
import { useFinancialYear } from '@/contexts/FinancialYearContext';

const overlay = { position: 'fixed', inset: 0, background: 'rgba(15,23,42,0.5)', zIndex: 1000, display: 'flex', alignItems: 'flex-start', justifyContent: 'center', padding: 16, overflowY: 'auto' };
const card = { background: '#fff', borderRadius: 14, maxWidth: 760, width: '100%', boxShadow: '0 20px 50px rgba(0,0,0,0.2)', margin: '24px 0' };
const inp = { padding: '9px 12px', border: '1.5px solid #e2e8f0', borderRadius: 8, fontSize: 13, width: '100%', boxSizing: 'border-box', outline: 'none', background: '#fff', color: '#1e293b' };
const lbl = { display: 'block', fontSize: 11, fontWeight: 700, color: '#475569', marginBottom: 5, textTransform: 'uppercase', letterSpacing: 0.3 };
const figRow = { display: 'flex', justifyContent: 'space-between', fontSize: 13, padding: '5px 0', borderBottom: '1px solid #f1f5f9', color: '#334155' };

const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const money = (n) => `₹${(Number(n) || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const num = (v) => (v === '' || v === null || v === undefined ? 0 : Number(v));
const todayLocal = () => {
    const d = new Date();
    const p = (x) => String(x).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
};
const newRequestId = () => (typeof crypto !== 'undefined' && crypto.randomUUID
    ? crypto.randomUUID()
    : `${Date.now()}-${Math.random().toString(36).slice(2, 12)}`);

// Indian FY bounds from a name like "2026-2027" / "2026-27" (same April–March rule as the backend getFYFromDate).
const fyBoundsFromName = (name) => {
    const m = /^(\d{4})-(\d{2}|\d{4})$/.exec(String(name || '').trim());
    if (!m) return { min: undefined, max: undefined };
    const y = Number(m[1]);
    return { min: `${y}-04-01`, max: `${y + 1}-03-31` };
};

const EMPTY_FORM = {
    amountReceived: '', discountAllowed: '', shortPayment: '',
    date: '', cashBankAccountId: '', instrumentType: '', reference: '', remarks: '',
};

/**
 * Receive / Settle — simple front door into the existing Receipt Voucher engine.
 * Opening this dialog only READS the invoice settlement summary; nothing is posted until SAVE SETTLEMENT.
 */
export default function ReceiveSettleModal({ open, invoiceId, onClose, onSaved }) {
    const [summary, setSummary] = useState(null);
    const [loading, setLoading] = useState(false);
    const [loadError, setLoadError] = useState('');
    const [form, setForm] = useState(EMPTY_FORM);
    const [submitting, setSubmitting] = useState(false);
    const [saveError, setSaveError] = useState(null);
    const [settingUp, setSettingUp] = useState(false);
    const requestIdRef = useRef(newRequestId());
    const submitLock = useRef(false);
    const { selectedFY } = useFinancialYear();
    const fyBounds = useMemo(() => fyBoundsFromName(selectedFY), [selectedFY]);

    const load = useCallback(async () => {
        if (!invoiceId) return;
        setLoading(true);
        setLoadError('');
        try {
            const data = await getInvoiceSettlement(invoiceId);
            setSummary(data);
            setForm((prev) => {
                const accounts = data.cashBankAccounts || [];
                const acc = accounts.find((a) => String(a._id) === String(prev.cashBankAccountId)) || accounts[0];
                return {
                    ...prev,
                    date: prev.date || todayLocal(),
                    cashBankAccountId: prev.cashBankAccountId || (acc ? String(acc._id) : ''),
                    instrumentType: prev.instrumentType || (acc ? defaultInstrumentForAccount(acc) : ''),
                };
            });
        } catch (err) {
            setLoadError(err?.response?.data?.message || err?.message || 'Failed to load settlement details');
        } finally {
            setLoading(false);
        }
    }, [invoiceId]);

    useEffect(() => {
        if (!open) return;
        requestIdRef.current = newRequestId(); // one id per dialog session = duplicate-save protection
        submitLock.current = false;
        setForm({ ...EMPTY_FORM, date: todayLocal() });
        setSaveError(null);
        setSummary(null);
        load();
    }, [open, invoiceId, load]);

    const figures = summary?.figures;
    const perms = useMemo(() => summary?.permissions || {}, [summary]);
    const ledgers = summary?.ledgers;
    const outstanding = figures?.outstanding || 0;
    const bank = Math.max(0, num(form.amountReceived));
    const disc = Math.max(0, num(form.discountAllowed));
    const wo = Math.max(0, num(form.shortPayment));
    const settleTotal = r2(bank + disc + wo);
    const balanceAfter = r2(outstanding - settleTotal);
    const selectedAcc = (summary?.cashBankAccounts || []).find((a) => String(a._id) === String(form.cashBankAccountId));
    const refMeta = getInstrumentRefMeta(form.instrumentType);

    const setField = (name, value) => setForm((p) => ({ ...p, [name]: value }));
    const onAccountChange = (id) => {
        const acc = (summary?.cashBankAccounts || []).find((a) => String(a._id) === String(id));
        setForm((p) => ({ ...p, cashBankAccountId: id, instrumentType: coerceInstrumentForAccount(acc, p.instrumentType) || defaultInstrumentForAccount(acc) }));
    };

    const missingLedgerMsgs = useMemo(() => {
        const out = [];
        if (disc > 0 && ledgers && !ledgers.discountAllowed?.configured) {
            out.push(`Discount Allowed ledger is not configured (expected "${ledgers.discountAllowed?.expectedName}" under ${ledgers.discountAllowed?.expectedGroup}).`);
        }
        if (wo > 0 && ledgers && !ledgers.shortPaymentWriteOff?.configured) {
            out.push(`Short Payment / Write-off ledger is not configured (expected "${ledgers.shortPaymentWriteOff?.expectedName}" under ${ledgers.shortPaymentWriteOff?.expectedGroup}).`);
        }
        return out;
    }, [disc, wo, ledgers]);

    const validation = useMemo(() => {
        if (!summary) return 'Loading…';
        if (!summary.eligibility?.canSettle) return summary.eligibility?.reason || 'This invoice cannot be settled';
        if ([form.amountReceived, form.discountAllowed, form.shortPayment].some((v) => v !== '' && (!Number.isFinite(Number(v)) || Number(v) < 0))) {
            return 'Amounts cannot be negative';
        }
        if (settleTotal <= 0.009) return 'Enter Amount Received, Discount or Short Payment';
        if (settleTotal > outstanding + 0.005) return `Total settlement exceeds outstanding (${money(outstanding)})`;
        if (bank > 0 && !perms.canReceive) return 'You do not have permission to receive payments';
        if (disc > 0 && !perms.canDiscount) return 'You do not have permission to allow discount (sales.sales_invoices.settle_discount)';
        if (wo > 0 && !perms.canWriteoff) return 'You do not have permission to write off (sales.sales_invoices.writeoff)';
        if (missingLedgerMsgs.length) return missingLedgerMsgs[0];
        if (!form.date) return 'Select the receipt date';
        // Receipt date may be before / on / after the invoice date (advance receipts) — but must stay inside the selected FY.
        if (fyBounds.min && (form.date < fyBounds.min || form.date > fyBounds.max)) {
            return `Receipt date must be within the selected financial year ${selectedFY} (${fyBounds.min} to ${fyBounds.max})`;
        }
        if (bank > 0) {
            if (!selectedAcc) return 'Select the Bank / Cash account';
            if (!selectedAcc.ledgerLinked) return 'Selected Bank / Cash account is not linked to an accounting ledger';
            const err = validateInstrumentForAccount(selectedAcc, form.instrumentType, form.reference, 'receipt');
            if (err) return err;
        }
        return '';
    }, [summary, form, settleTotal, outstanding, bank, disc, wo, perms, missingLedgerMsgs, selectedAcc, fyBounds, selectedFY]);

    const handleSetupLedgers = async () => {
        if (!window.confirm('Create the missing Discount Allowed / Short Payment write-off ledgers under Indirect Expenses?\n\nOnly ledgers that do not already exist are created (no duplicates).')) return;
        setSettingUp(true);
        try {
            const res = await setupSettlementLedgers();
            toast.success(res.created?.length ? `Created ${res.created.length} ledger(s)` : 'Ledgers already configured');
            await load();
        } catch (err) {
            toast.error(err?.response?.data?.message || 'Could not configure ledgers');
        } finally {
            setSettingUp(false);
        }
    };

    const handleSave = async () => {
        if (submitLock.current || submitting) return; // double-click guard
        if (validation) { toast.error(validation); return; }
        submitLock.current = true;
        setSubmitting(true);
        setSaveError(null);
        try {
            const result = await saveInvoiceSettlement(invoiceId, {
                requestId: requestIdRef.current,
                amountReceived: bank,
                discountAllowed: disc,
                shortPayment: wo,
                date: form.date,
                financialYear: selectedFY || undefined,
                cashBankAccountId: bank > 0 ? form.cashBankAccountId : undefined,
                instrumentType: bank > 0 ? form.instrumentType : undefined,
                reference: form.reference.trim(),
                remarks: form.remarks.trim(),
            });
            toast.success(`${result.replayed ? 'Already saved' : 'Settlement saved'} — ${result.voucherNo}. Invoice is now ${result.summary?.invoice?.paymentStatus || result.paymentStatus}.`);
            if (result.auditWarning) toast(result.auditWarning, { icon: '⚠️' });
            onSaved?.(result);
            onClose?.();
        } catch (err) {
            const data = err?.response?.data || {};
            setSaveError({ message: data.message || err?.message || 'Settlement failed', details: data.details, code: data.errorCode });
            submitLock.current = false; // allow a corrected retry (same requestId — safe, nothing was posted)
        } finally {
            setSubmitting(false);
        }
    };

    if (!open) return null;

    const invoice = summary?.invoice;
    const canSettle = !!summary?.eligibility?.canSettle;

    return (
        <div style={overlay} data-testid="receive-settle-modal" onMouseDown={(e) => { if (e.target === e.currentTarget && !submitting) onClose?.(); }}>
            <div style={card}>
                <div style={{ padding: '16px 22px', borderBottom: '1px solid #e2e8f0', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <div>
                        <div style={{ fontSize: 17, fontWeight: 800, color: '#0f172a' }}>Receive / Settle</div>
                        <div style={{ fontSize: 12, color: '#64748b' }}>Posts a Receipt Voucher through the standard accounting engine. Nothing is saved until you click SAVE SETTLEMENT.</div>
                    </div>
                    <button type="button" onClick={() => !submitting && onClose?.()} aria-label="Close" style={{ border: 'none', background: 'transparent', cursor: 'pointer', color: '#64748b' }}><X size={20} /></button>
                </div>

                <div style={{ padding: 22 }}>
                    {loading && <div style={{ padding: 30, textAlign: 'center', color: '#64748b' }}>Loading settlement details…</div>}
                    {!loading && loadError && <div style={{ padding: 14, background: '#fef2f2', color: '#b91c1c', borderRadius: 8, fontSize: 13 }}>{loadError}</div>}

                    {!loading && summary && (
                        <>
                            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 18 }}>
                                <div>
                                    <div style={figRow}><span style={{ color: '#64748b' }}>Invoice No.</span><strong>{invoice.invoiceNumber}</strong></div>
                                    <div style={figRow}><span style={{ color: '#64748b' }}>Customer</span><strong style={{ textAlign: 'right' }}>{invoice.customerName}</strong></div>
                                    <div style={figRow}><span style={{ color: '#64748b' }}>Invoice Total</span><strong>{money(figures.invoiceTotal)}</strong></div>
                                    <div style={figRow}><span style={{ color: '#64748b' }}>Already Received</span><strong>{money(figures.alreadyReceived)}</strong></div>
                                    <div style={figRow} title={`Discount ${money(figures.breakup.discount)} · Write-off ${money(figures.breakup.writeoff)} · Credit Note ${money(figures.breakup.creditNote)}`}>
                                        <span style={{ color: '#64748b' }}>Previous Adjustments</span><strong>{money(figures.previousAdjustments)}</strong>
                                    </div>
                                    <div style={{ ...figRow, borderBottom: 'none', fontSize: 15 }}><span style={{ fontWeight: 700 }}>Current Outstanding</span><strong style={{ color: '#b45309' }}>{money(outstanding)}</strong></div>
                                </div>

                                <div style={{ background: '#f8fafc', border: '1px solid #e2e8f0', borderRadius: 10, padding: 12 }}>
                                    <div style={{ fontSize: 11, fontWeight: 800, color: '#475569', textTransform: 'uppercase', marginBottom: 6 }}>Accounting preview</div>
                                    {bank > 0 && <div style={figRow}><span>Dr {selectedAcc?.accountName || 'Bank / Cash'}</span><span>{money(bank)}</span></div>}
                                    {disc > 0 && <div style={figRow}><span>Dr Discount Allowed</span><span>{money(disc)}</span></div>}
                                    {wo > 0 && <div style={figRow}><span>Dr Short Payment / Write-off</span><span>{money(wo)}</span></div>}
                                    {settleTotal > 0 && <div style={figRow}><span>Cr {invoice.customerName}</span><span>{money(settleTotal)}</span></div>}
                                    {settleTotal <= 0 && <div style={{ fontSize: 12, color: '#94a3b8' }}>Enter an amount to preview the entry.</div>}
                                    <div style={{ ...figRow, borderBottom: 'none', fontWeight: 800 }}>
                                        <span>Balance After Settlement</span>
                                        <span style={{ color: balanceAfter < -0.005 ? '#dc2626' : balanceAfter <= 0.009 ? '#16a34a' : '#b45309' }}>{money(Math.abs(balanceAfter) < 0.005 ? 0 : balanceAfter)}</span>
                                    </div>
                                    <div style={{ fontSize: 11, color: '#64748b' }}>
                                        Status after save: <strong>{balanceAfter <= 0.009 && settleTotal > 0 ? 'Paid' : settleTotal > 0 ? 'Partially Paid' : invoice.paymentStatus}</strong> (set automatically)
                                    </div>
                                </div>
                            </div>

                            {!canSettle && (
                                <div style={{ marginTop: 14, padding: 12, background: '#fef2f2', color: '#b91c1c', borderRadius: 8, fontSize: 13, display: 'flex', gap: 8, alignItems: 'center' }}>
                                    <ShieldAlert size={16} /> {summary.eligibility.reason}
                                </div>
                            )}

                            {canSettle && (
                                <div style={{ marginTop: 18, display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 14 }}>
                                    <div>
                                        <label style={lbl}>Amount Received (₹)</label>
                                        <input type="number" min="0" step="0.01" inputMode="decimal" style={inp} value={form.amountReceived}
                                            disabled={!perms.canReceive} data-testid="settle-amount"
                                            onChange={(e) => setField('amountReceived', e.target.value)} placeholder="0.00" />
                                    </div>
                                    <div>
                                        <label style={lbl}>Discount Allowed (₹)</label>
                                        <input type="number" min="0" step="0.01" inputMode="decimal" style={{ ...inp, background: perms.canDiscount ? '#fff' : '#f1f5f9' }} value={form.discountAllowed}
                                            disabled={!perms.canDiscount} data-testid="settle-discount"
                                            title={perms.canDiscount ? '' : 'Requires sales.sales_invoices.settle_discount'}
                                            onChange={(e) => setField('discountAllowed', e.target.value)} placeholder="0.00" />
                                    </div>
                                    <div>
                                        <label style={lbl}>Short Payment / Write-off (₹)</label>
                                        <input type="number" min="0" step="0.01" inputMode="decimal" style={{ ...inp, background: perms.canWriteoff ? '#fff' : '#f1f5f9' }} value={form.shortPayment}
                                            disabled={!perms.canWriteoff} data-testid="settle-writeoff"
                                            title={perms.canWriteoff ? '' : 'Requires sales.sales_invoices.writeoff'}
                                            onChange={(e) => setField('shortPayment', e.target.value)} placeholder="0.00" />
                                    </div>

                                    <div>
                                        <label style={lbl}>Receipt Date</label>
                                        <input type="date" style={inp} value={form.date} min={fyBounds.min} max={fyBounds.max} onChange={(e) => setField('date', e.target.value)} />
                                        {form.date && invoice.invoiceDate && form.date < String(invoice.invoiceDate).slice(0, 10) && (
                                            <div data-testid="advance-receipt-note" style={{ marginTop: 4, fontSize: 11, color: '#1d4ed8' }}>
                                                Advance receipt date — payment was received before this invoice date.
                                            </div>
                                        )}
                                    </div>
                                    <div>
                                        <label style={lbl}>Bank / Cash Account {bank > 0 ? '*' : ''}</label>
                                        <select style={inp} value={form.cashBankAccountId} disabled={bank <= 0} onChange={(e) => onAccountChange(e.target.value)}>
                                            <option value="">— select —</option>
                                            {(summary.cashBankAccounts || []).map((a) => (
                                                <option key={a._id} value={a._id}>{a.accountName} ({a.accountType}){a.ledgerLinked ? '' : ' — NOT LINKED'}</option>
                                            ))}
                                        </select>
                                    </div>
                                    <div>
                                        <label style={lbl}>Payment Mode {bank > 0 ? '*' : ''}</label>
                                        <select style={inp} value={form.instrumentType} disabled={bank <= 0} onChange={(e) => setField('instrumentType', e.target.value)}>
                                            {!form.instrumentType && <option value="">— select —</option>}
                                            {getInstrumentOptionsForAccount(selectedAcc).map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
                                        </select>
                                    </div>

                                    <div style={{ gridColumn: 'span 1' }}>
                                        <label style={lbl}>{refMeta.label}{refMeta.required && bank > 0 ? ' *' : ''}</label>
                                        <input style={inp} value={form.reference} disabled={bank <= 0 && !form.reference} placeholder={refMeta.placeholder} onChange={(e) => setField('reference', e.target.value)} />
                                    </div>
                                    <div style={{ gridColumn: 'span 2' }}>
                                        <label style={lbl}>Remarks</label>
                                        <input style={inp} value={form.remarks} placeholder="Optional — e.g. customer short-paid, agreed with sales head" maxLength={300} onChange={(e) => setField('remarks', e.target.value)} />
                                    </div>
                                </div>
                            )}

                            {canSettle && missingLedgerMsgs.length > 0 && (
                                <div style={{ marginTop: 14, padding: 12, background: '#fffbeb', border: '1px solid #fcd34d', borderRadius: 8, fontSize: 13, color: '#92400e' }}>
                                    <div style={{ display: 'flex', gap: 8, alignItems: 'center', fontWeight: 700 }}><AlertTriangle size={16} /> Ledger setup required — nothing will be posted</div>
                                    {missingLedgerMsgs.map((m) => <div key={m} style={{ marginTop: 4 }}>{m}</div>)}
                                    <div style={{ marginTop: 6 }}>
                                        {perms.canConfigureLedgers
                                            ? <button type="button" disabled={settingUp} onClick={handleSetupLedgers} style={{ padding: '6px 12px', borderRadius: 6, border: '1px solid #d97706', background: '#fff', color: '#92400e', fontWeight: 700, cursor: 'pointer', fontSize: 12 }}>{settingUp ? 'Creating…' : 'Create missing settlement ledgers (Admin)'}</button>
                                            : <span>Ask an Admin to create it in <strong>Accounts → Ledger Master</strong> (group: Indirect Expenses).</span>}
                                    </div>
                                </div>
                            )}

                            {saveError && (
                                <div role="alert" style={{ marginTop: 14, padding: 12, background: '#fef2f2', border: '1px solid #fca5a5', borderRadius: 8, fontSize: 13, color: '#b91c1c' }}>
                                    <strong>Not saved:</strong> {saveError.message}
                                    {saveError.details?.configPath && <div style={{ marginTop: 4 }}>Configuration: <code>{saveError.details.configPath}</code> — create ledger &quot;{saveError.details.expectedName}&quot; under {saveError.details.expectedGroup}.</div>}
                                </div>
                            )}

                            <InvoiceSettlementHistory rows={summary.history} title="Payment & Settlement History" />
                        </>
                    )}
                </div>

                <div style={{ padding: '14px 22px', borderTop: '1px solid #e2e8f0', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12 }}>
                    <div style={{ fontSize: 12, color: validation && summary ? '#b45309' : '#16a34a', minHeight: 16 }}>
                        {summary && canSettle ? (validation || 'Ready to save') : ''}
                    </div>
                    <div style={{ display: 'flex', gap: 10 }}>
                        <button type="button" onClick={() => onClose?.()} disabled={submitting}
                            style={{ padding: '10px 18px', borderRadius: 8, border: '1px solid #cbd5e1', background: '#fff', color: '#334155', fontWeight: 700, cursor: 'pointer' }}>Cancel</button>
                        <button type="button" onClick={handleSave} disabled={submitting || !!validation || !canSettle} data-testid="save-settlement"
                            style={{ padding: '10px 22px', borderRadius: 8, border: 'none', background: submitting || validation || !canSettle ? '#94a3b8' : '#0d9488', color: '#fff', fontWeight: 800, cursor: submitting || validation ? 'not-allowed' : 'pointer', letterSpacing: 0.4 }}>
                            {submitting ? 'SAVING…' : 'SAVE SETTLEMENT'}
                        </button>
                    </div>
                </div>
            </div>
        </div>
    );
}
