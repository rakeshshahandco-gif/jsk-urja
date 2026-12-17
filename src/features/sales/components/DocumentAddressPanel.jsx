import React, { useEffect, useMemo, useState } from 'react';
import toast from 'react-hot-toast';
import { getCustomerAddressBundle } from '@/services/salesApi';
import { INDIAN_STATES, STATE_GST_CODES } from '@/utils/constants';

const box = { background: '#fff', border: '1px solid #e2e8f0', borderRadius: 10, padding: '10px 12px', minWidth: 0 };
const head = { fontSize: 11, fontWeight: 800, color: '#475569', textTransform: 'uppercase', letterSpacing: 0.4, marginBottom: 4 };
const txt = { fontSize: 13, color: '#1e293b', whiteSpace: 'pre-wrap', lineHeight: 1.4, minHeight: 36, wordBreak: 'break-word' };
const sub = { fontSize: 11, color: '#64748b', marginTop: 4 };
const btn = { padding: '4px 10px', borderRadius: 6, border: '1px solid #cbd5e1', background: '#f8fafc', color: '#334155', fontSize: 12, fontWeight: 600, cursor: 'pointer' };
const inp = { padding: '6px 8px', border: '1.5px solid #e2e8f0', borderRadius: 6, fontSize: 12, width: '100%', boxSizing: 'border-box' };
const lab = { display: 'block', fontSize: 10, fontWeight: 700, color: '#64748b', textTransform: 'uppercase', marginBottom: 2 };

/** Same composition the server uses (address, taluka, city, district - pincode). */
export const formatAddressClient = (a = {}) => {
    const parts = [a.address, a.taluka, a.city, a.district].map((x) => String(x ?? '').trim()).filter(Boolean);
    let out = parts.join(', ');
    const pin = String(a.pincode ?? '').trim();
    if (pin) out += out ? ` - ${pin}` : pin;
    return out;
};

/**
 * Customer Master defaults for a newly selected customer (READ-ONLY lookup).
 * Returns the fields to merge into the Sales Order / Sales Invoice form, or null if the lookup fails.
 */
export async function loadCustomerAddressDefaults(customerId) {
    if (!customerId) return null;
    try {
        const bundle = await getCustomerAddressBundle(customerId);
        const def = bundle?.defaultShipping;
        return {
            billingAddress: bundle?.billing?.formatted || '',
            shippingAddress: def?.snapshot?.formatted || bundle?.billing?.formatted || '',
            shippingAddressSnapshot: def?.snapshot || null,
            shippingAddressSource: def?.source || 'Billing',
        };
    } catch (e) {
        console.warn('[address defaults]', e?.message);
        return null;
    }
}

/**
 * The Secondary / Factory address is free text with no state. It must not be saved on a document until the
 * user selects the Shipping State (state + GST state code are stored in the document snapshot only).
 */
export const shippingStateRequired = (source, snapshot) =>
    source === 'Secondary' && !!snapshot && (!String(snapshot.state || '').trim() || !String(snapshot.stateCode || '').trim());

export const SHIPPING_STATE_MESSAGE = 'Select the Shipping State for the Secondary / Factory address before saving.';

const sameState = (a, b) => String(a || '').trim().toLowerCase() === String(b || '').trim().toLowerCase();

/**
 * Bill To / Ship To block for Sales Order and Sales Invoice forms.
 * Changing Ship To only changes THIS document - Customer Master is never written.
 */
export default function DocumentAddressPanel({
    customerId,
    billingText,
    billingStateName = '',
    shippingText,
    shippingSnapshot,
    shippingSource,
    onChangeShipping,
    locked = false,
    billingFromMaster = true,
}) {
    const [bundle, setBundle] = useState(null);
    const [editing, setEditing] = useState(false);
    const [draft, setDraft] = useState({});
    const [draftSource, setDraftSource] = useState('Document');

    useEffect(() => {
        let alive = true;
        setBundle(null);
        if (!customerId) return undefined;
        getCustomerAddressBundle(customerId)
            .then((b) => { if (alive) setBundle(b); })
            .catch(() => { if (alive) setBundle(null); });
        return () => { alive = false; };
    }, [customerId]);

    const options = bundle?.shippingOptions || [];
    const currentText = shippingSnapshot?.formatted || shippingText || billingText || '';
    const currentLabel = shippingSnapshot?.label
        || ({ Billing: 'Billing Address', Secondary: 'Secondary / Factory Address', OneTime: 'One-Time Address' }[shippingSource] || '');
    const currentKey = useMemo(() => {
        const hit = options.find((o) => o.snapshot?.formatted && o.snapshot.formatted === shippingSnapshot?.formatted && o.source === shippingSource)
            || options.find((o) => o.snapshot?.formatted && o.snapshot.formatted === shippingSnapshot?.formatted);
        return hit?.key || (shippingSource === 'OneTime' || shippingSource === 'Document' ? 'custom' : '');
    }, [options, shippingSnapshot, shippingSource]);

    const shipState = shippingSnapshot?.state || '';
    const stateDiffers = !!(shipState && billingStateName && !sameState(shipState, billingStateName));

    const startEdit = (base, source) => {
        setDraft({
            label: base?.label || '', address: base?.address || '', taluka: base?.taluka || '', city: base?.city || '',
            district: base?.district || '', state: base?.state || '', stateCode: base?.stateCode || '',
            pincode: base?.pincode || '', contactPerson: base?.contactPerson || '', phone: base?.phone || '',
        });
        setDraftSource(source);
        setEditing(true);
    };

    const handleSelect = (key) => {
        if (key === 'onetime') { startEdit({ label: 'One-Time Address' }, 'OneTime'); return; }
        const opt = options.find((o) => o.key === key);
        if (!opt) return;
        setEditing(false);
        onChangeShipping?.(opt.snapshot, opt.source);
    };

    const applyDraft = () => {
        const snap = { ...draft };
        snap.formatted = formatAddressClient(snap);
        if (!snap.formatted) { toast.error('Enter a shipping address'); return; }
        onChangeShipping?.(snap, draftSource);
        setEditing(false);
    };

    const setD = (k, v) => setDraft((p) => ({ ...p, [k]: v }));

    return (
        <div data-testid="document-address-panel" style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
            <div style={box}>
                <div style={head}>Bill To</div>
                <div style={txt} data-testid="bill-to-text">{billingText || '—'}</div>
                <div style={sub}>Source: {billingFromMaster ? 'Customer Master' : 'Document snapshot'}</div>
            </div>
            <div style={box}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                    <div style={head}>Ship To{currentLabel ? <span style={{ marginLeft: 6, fontWeight: 600, color: '#0f766e', textTransform: 'none' }}>· {currentLabel}</span> : null}</div>
                    {!locked && (
                        <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                            <select
                                aria-label="Select shipping address"
                                data-testid="ship-to-select"
                                value={currentKey}
                                onChange={(e) => handleSelect(e.target.value)}
                                style={{ ...btn, maxWidth: 190 }}
                            >
                                <option value="" disabled>Select Address…</option>
                                {options.map((o) => <option key={o.key} value={o.key}>{o.label}</option>)}
                                <option value="onetime">One-Time Address…</option>
                                {currentKey === 'custom' && <option value="custom" disabled>Edited for this document</option>}
                            </select>
                            <button type="button" style={btn} data-testid="ship-to-edit" onClick={() => startEdit(shippingSnapshot || { address: currentText }, 'Document')}>
                                Edit for This Document
                            </button>
                        </div>
                    )}
                </div>
                <div style={txt} data-testid="ship-to-text">{currentText || '—'}</div>
                {(shippingSnapshot?.contactPerson || shippingSnapshot?.phone) && (
                    <div style={sub}>{[shippingSnapshot.contactPerson, shippingSnapshot.phone].filter(Boolean).join(' · ')}</div>
                )}
                {!locked && <div style={sub}>Changing this shipping address will not update Customer Master.</div>}
                {shippingStateRequired(shippingSource, shippingSnapshot) && (
                    <div data-testid="ship-state-required" style={{ marginTop: 6, padding: 8, border: '1px solid #f59e0b', borderRadius: 8, background: '#fffbeb' }}>
                        <label style={{ ...lab, color: '#92400e' }}>Shipping State * (required for this Secondary / Factory address)</label>
                        {locked ? null : (
                            <select
                                data-testid="ship-state-select"
                                value={shippingSnapshot?.state || ''}
                                onChange={(e) => {
                                    const st = e.target.value;
                                    if (!st) return;
                                    onChangeShipping?.({ ...shippingSnapshot, state: st, stateCode: STATE_GST_CODES[st] || '' }, 'Secondary');
                                }}
                                style={{ ...inp, background: '#fff' }}
                            >
                                <option value="">Select state…</option>
                                {INDIAN_STATES.map((st) => <option key={st} value={st}>{st}{STATE_GST_CODES[st] ? ` (${STATE_GST_CODES[st]})` : ''}</option>)}
                            </select>
                        )}
                        <div style={{ ...sub, color: '#92400e' }}>Saved on this document only. Customer Master is not changed.</div>
                    </div>
                )}
                {stateDiffers && (
                    <div data-testid="ship-state-note" style={{ ...sub, color: '#b45309' }}>
                        Bill To and Ship To are in different states. GST treatment remains based on the current Place of Supply rule. Please verify the transaction type before final invoice creation.
                    </div>
                )}
                {editing && !locked && (
                    <div data-testid="ship-to-editor" style={{ marginTop: 8, padding: 10, border: '1px dashed #94a3b8', borderRadius: 8, background: '#f8fafc' }}>
                        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
                            <div style={{ gridColumn: 'span 2' }}><label style={lab}>Address Name / Label</label><input style={inp} value={draft.label} onChange={(e) => setD('label', e.target.value)} /></div>
                            <div style={{ gridColumn: 'span 2' }}><label style={lab}>Address *</label><textarea style={{ ...inp, height: 54, resize: 'vertical' }} value={draft.address} onChange={(e) => setD('address', e.target.value)} /></div>
                            <div><label style={lab}>City</label><input style={inp} value={draft.city} onChange={(e) => setD('city', e.target.value)} /></div>
                            <div><label style={lab}>District</label><input style={inp} value={draft.district} onChange={(e) => setD('district', e.target.value)} /></div>
                            <div><label style={lab}>State</label><input style={inp} value={draft.state} onChange={(e) => setD('state', e.target.value)} /></div>
                            <div><label style={lab}>State Code</label><input style={inp} value={draft.stateCode} onChange={(e) => setD('stateCode', e.target.value)} /></div>
                            <div><label style={lab}>PIN</label><input style={inp} value={draft.pincode} onChange={(e) => setD('pincode', e.target.value)} /></div>
                            <div><label style={lab}>Contact Person</label><input style={inp} value={draft.contactPerson} onChange={(e) => setD('contactPerson', e.target.value)} /></div>
                            <div><label style={lab}>Phone</label><input style={inp} value={draft.phone} onChange={(e) => setD('phone', e.target.value)} /></div>
                        </div>
                        <div style={{ display: 'flex', gap: 8, marginTop: 8, justifyContent: 'flex-end' }}>
                            <button type="button" style={btn} onClick={() => setEditing(false)}>Cancel</button>
                            <button type="button" data-testid="ship-to-apply" style={{ ...btn, background: '#0f766e', color: '#fff', borderColor: '#0f766e' }} onClick={applyDraft}>Use for This Document</button>
                        </div>
                    </div>
                )}
            </div>
        </div>
    );
}
