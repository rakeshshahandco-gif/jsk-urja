/**
 * Document address snapshots (Sales Order / Sales Invoice).
 *
 * Rules
 *  - Billing address = Customer Master primary address (never edited on a document).
 *  - Shipping address default = Customer default shipping / Secondary (Factory) address, else Billing.
 *  - Every document stores readable snapshots; historical documents never read the live Customer Master.
 *  - Changing a document shipping address never writes to the Customer Master (this module only READS customers).
 *  - GST / Place of Supply is NOT calculated here. Snapshots are informational for GST; the existing rules
 *    (bill-to state based) stay untouched.
 */

import { ApiError } from './ApiError.js';

const MAX = { address: 500, label: 80, short: 100, pin: 12, phone: 30, gstin: 20 };

export const SHIPPING_SOURCES = ['Billing', 'Secondary', 'Saved', 'OneTime', 'Document', 'Legacy'];

const s = (v, max = MAX.short) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
const sMulti = (v, max = MAX.address) => String(v ?? '').replace(/[ \t]+/g, ' ').replace(/\r/g, '').trim().slice(0, max);

/** Same composition the customer search / Sales Order has always used (address, taluka, city, district - pincode). */
export function formatAddress(a = {}) {
    const parts = [a.address, a.taluka, a.city, a.district].map((x) => String(x ?? '').trim()).filter(Boolean);
    let out = parts.join(', ');
    const pin = String(a.pincode ?? '').trim();
    if (pin) out += out ? ` - ${pin}` : pin;
    return out;
}

const stateCodeFromGstin = (gstin) => {
    const g = String(gstin || '').trim();
    return g.length >= 2 && /^\d{2}/.test(g) ? g.slice(0, 2) : '';
};

/** Billing snapshot straight from Customer Master (primary address). */
export function buildBillingSnapshot(customer) {
    const c = customer || {};
    const gstin = s(c.gstNumber || c.gstin, MAX.gstin);
    const snap = {
        name: s(c.company || c.customerName, 200),
        address: sMulti(c.address),
        taluka: s(c.taluka),
        city: s(c.city),
        district: s(c.district),
        state: s(c.state),
        stateCode: s(c.stateCode || c.billingStateCode || stateCodeFromGstin(gstin), 4),
        pincode: s(c.pincode, MAX.pin),
        gstin,
    };
    snap.formatted = formatAddress(snap);
    return snap;
}

/** Billing snapshot for a document that has no Customer Master link (or a legacy document): kept exactly as stored. */
export function billingSnapshotFromLegacy({ address = '', state = '', stateCode = '', gstin = '', name = '' } = {}) {
    const snap = {
        name: s(name, 200), address: sMulti(address), taluka: '', city: '', district: '',
        state: s(state), stateCode: s(stateCode, 4), pincode: '', gstin: s(gstin, MAX.gstin),
    };
    // legacy documents hold one composed string: keep it verbatim
    snap.formatted = sMulti(address);
    return snap;
}

/** Clean + normalise a shipping snapshot. `formatted` is always recomputed server-side. */
export function sanitizeShippingSnapshot(raw, defaults = {}) {
    if (!raw || typeof raw !== 'object') return null;
    const snap = {
        label: s(raw.label ?? defaults.label ?? '', MAX.label),
        address: sMulti(raw.address),
        taluka: s(raw.taluka),
        city: s(raw.city),
        district: s(raw.district),
        state: s(raw.state),
        stateCode: s(raw.stateCode, 4),
        pincode: s(raw.pincode, MAX.pin),
        contactPerson: s(raw.contactPerson),
        phone: s(raw.phone, MAX.phone),
        gstin: s(raw.gstin, MAX.gstin),
    };
    snap.formatted = formatAddress(snap);
    if (!snap.formatted) return null;
    return snap;
}

const normSource = (v, fallback) => (SHIPPING_SOURCES.includes(v) ? v : fallback);

/**
 * All shipping choices a customer offers: Billing, Secondary/Factory, legacy shipping fields, saved addresses.
 * (One-Time is a UI-only option.)
 */
export function buildShippingOptions(customer) {
    const c = customer || {};
    const billing = buildBillingSnapshot(c);
    const options = [];

    const savedList = Array.isArray(c.shippingAddresses) ? c.shippingAddresses : [];
    for (const sa of savedList) {
        const snap = sanitizeShippingSnapshot({ ...sa, label: sa.label || 'Saved Shipping Address' });
        if (!snap) continue;
        options.push({
            key: `saved:${String(sa._id || options.length)}`,
            label: snap.label || 'Saved Shipping Address',
            source: 'Saved',
            isDefault: sa.isDefaultShipping === true,
            snapshot: snap,
        });
    }

    // legacy scalar shipping fields on the Customer model (unused by the UI today; honoured if present)
    if (String(c.shippingAddress || '').trim()) {
        const snap = sanitizeShippingSnapshot({
            label: 'Shipping Address', address: c.shippingAddress, city: c.shippingCity,
            state: c.shippingState, stateCode: c.shippingStateCode,
        });
        if (snap) options.push({ key: 'legacy-shipping', label: snap.label, source: 'Saved', isDefault: false, snapshot: snap });
    }

    // Factory / Secondary address (free text on the Customer Master)
    if (String(c.additionalAddress || '').trim()) {
        const snap = sanitizeShippingSnapshot({ label: 'Secondary / Factory Address', address: c.additionalAddress });
        if (snap) options.push({ key: 'secondary', label: snap.label, source: 'Secondary', isDefault: false, snapshot: snap });
    }

    // Billing address is always available
    const billShip = sanitizeShippingSnapshot({
        label: 'Billing Address', address: billing.address, taluka: billing.taluka, city: billing.city,
        district: billing.district, state: billing.state, stateCode: billing.stateCode, pincode: billing.pincode,
    });
    options.push({
        key: 'billing', label: 'Billing Address', source: 'Billing', isDefault: false,
        snapshot: billShip || { label: 'Billing Address', address: '', taluka: '', city: '', district: '', state: billing.state, stateCode: billing.stateCode, pincode: '', contactPerson: '', phone: '', gstin: '', formatted: '' },
    });
    return options;
}

/** Default priority: customer default shipping -> legacy shipping -> Secondary/Factory -> Billing. */
export function pickDefaultShipping(options) {
    const list = options || [];
    return list.find((o) => o.isDefault && o.source === 'Saved')
        || list.find((o) => o.key === 'legacy-shipping')
        || list.find((o) => o.key === 'secondary')
        || list.find((o) => o.key === 'billing')
        || null;
}

export function buildCustomerAddressBundle(customer) {
    const billing = buildBillingSnapshot(customer);
    const shippingOptions = buildShippingOptions(customer);
    const def = pickDefaultShipping(shippingOptions);
    return { billing, shippingOptions, defaultShippingKey: def?.key || 'billing', defaultShipping: def };
}

/**
 * The Customer Master Secondary / Factory address is free text with no state. When a client explicitly
 * submits it as the document Ship To, the user must have confirmed a Shipping State + State Code
 * (needed for correct E-way Bill state). Nothing is inferred from the free text.
 */
export function assertShippingStateConfirmed(snapshot, source) {
    if (source === 'Secondary' && snapshot && (!snapshot.state || !snapshot.stateCode)) {
        throw new ApiError(400, 'Shipping State is required when the Secondary / Factory address is used as Ship To. Select the Shipping State and try again.');
    }
}

// ---- printed State line: state NAME + state CODE are one pair from ONE source (never mixed) -------------------
const tr = (v) => String(v ?? '').trim();
const statePairOf = (state, code) => ({ state: tr(state), code: tr(code) });
const hasPair = (p) => !!(p.state || p.code);

export function billToStatePair(inv = {}) {
    const snap = statePairOf(inv.billingAddressSnapshot?.state, inv.billingAddressSnapshot?.stateCode);
    if (hasPair(snap)) return snap;
    return statePairOf(inv.billingState, inv.billingStateCode);
}

export function shipToStatePair(inv = {}) {
    const snap = statePairOf(inv.shippingAddressSnapshot?.state, inv.shippingAddressSnapshot?.stateCode);
    if (hasPair(snap)) return snap;
    const scalar = statePairOf(inv.shippingState, inv.shippingStateCode);
    if (hasPair(scalar)) return scalar;
    return billToStatePair(inv);
}

/** "Gujarat (24)", "Gujarat" (never empty parentheses) or "" */
export function formatStatePair({ state = '', code = '' } = {}) {
    if (state && code) return `${state} (${code})`;
    return state || code || '';
}

const shippingFromLegacyString = (str, source = 'Legacy') => {
    const snap = sanitizeShippingSnapshot({ label: 'Shipping Address', address: str });
    return snap ? { snapshot: snap, source } : null;
};

const shippingEqualsString = (snap, str) => !!snap && snap.formatted === String(str || '').trim();

/**
 * Sales Order create / update.
 * @param {object} p
 * @param {object} p.body        request body (untrusted)
 * @param {object|null} p.customer  Customer Master document (read only)
 * @param {object|null} p.existing  existing Sales Order (update only)
 * @returns {{billingAddressSnapshot, shippingAddressSnapshot, shippingAddressSource, billingAddress, shippingAddress}|null}
 *          null => nothing address-related to change
 */
export function resolveSalesOrderAddresses({ body = {}, customer = null, existing = null }) {
    const bodyShip = sanitizeShippingSnapshot(body.shippingAddressSnapshot);
    const customerChanged = !!existing && body.customerId && String(body.customerId) !== String(existing.customerId || '');
    const isCreate = !existing;

    // --- billing ---
    let billing;
    if (isCreate || customerChanged) {
        billing = customer
            ? buildBillingSnapshot(customer)
            : billingSnapshotFromLegacy({ address: body.billingAddress, state: body.customerState, stateCode: body.customerStateCode, gstin: body.customerGstin, name: body.customerName });
    } else {
        billing = existing.billingAddressSnapshot
            || billingSnapshotFromLegacy({
                address: existing.billingAddress, state: existing.customerState, stateCode: existing.customerStateCode,
                gstin: existing.customerGstin, name: existing.customerName,
            });
        // customer-less (manual) order: its billing text may still be edited by the user
        if (!existing.customerId && typeof body.billingAddress === 'string' && body.billingAddress.trim() !== existing.billingAddress) {
            billing = billingSnapshotFromLegacy({ address: body.billingAddress, state: existing.customerState, stateCode: existing.customerStateCode, gstin: existing.customerGstin, name: existing.customerName });
        }
    }

    // --- shipping ---
    let ship = null; // { snapshot, source }
    if (bodyShip) {
        ship = { snapshot: bodyShip, source: normSource(body.shippingAddressSource, 'Document') };
        assertShippingStateConfirmed(ship.snapshot, ship.source);
    } else if (isCreate || customerChanged) {
        const def = customer ? pickDefaultShipping(buildShippingOptions(customer)) : null;
        if (def) ship = { snapshot: def.snapshot, source: def.source };
        else if (body.shippingAddress) ship = shippingFromLegacyString(body.shippingAddress);
    } else {
        // update, same customer: keep stored snapshot unless an API client changed the plain string
        const keep = existing.shippingAddressSnapshot;
        const bodyStr = typeof body.shippingAddress === 'string' ? body.shippingAddress.trim() : null;
        if (keep && (bodyStr === null || shippingEqualsString(keep, bodyStr) || bodyStr === String(existing.shippingAddress || '').trim())) {
            ship = { snapshot: keep, source: existing.shippingAddressSource || 'Document' };
        } else if (bodyStr) {
            ship = shippingFromLegacyString(bodyStr, 'OneTime');
        } else if (keep) {
            ship = { snapshot: keep, source: existing.shippingAddressSource || 'Document' };
        } else {
            ship = existing.shippingAddress ? shippingFromLegacyString(existing.shippingAddress) : null;
        }
    }
    if (!ship) {
        // no usable shipping -> falls back to billing
        const b = sanitizeShippingSnapshot({
            label: 'Billing Address', address: billing.address, taluka: billing.taluka, city: billing.city,
            district: billing.district, state: billing.state, stateCode: billing.stateCode, pincode: billing.pincode,
        }) || sanitizeShippingSnapshot({ label: 'Billing Address', address: billing.formatted });
        ship = b ? { snapshot: b, source: 'Billing' } : { snapshot: null, source: 'Billing' };
    }

    return {
        billingAddressSnapshot: billing,
        shippingAddressSnapshot: ship.snapshot,
        shippingAddressSource: ship.source,
        billingAddress: billing.formatted || '',
        shippingAddress: ship.snapshot?.formatted || billing.formatted || '',
    };
}

/**
 * Sales Invoice create. Inherits the Sales Order snapshots when linked, else Customer Master defaults.
 * @param {object} p
 * @param {object} p.body
 * @param {object|null} p.customer  Customer Master (read only)
 * @param {object|null} p.so        linked Sales Order (read only)
 */
export function resolveInvoiceAddresses({ body = {}, customer = null, so = null }) {
    let billing;
    if (so) {
        billing = so.billingAddressSnapshot
            || billingSnapshotFromLegacy({
                address: so.billingAddress, state: so.customerState, stateCode: so.customerStateCode,
                gstin: so.customerGstin, name: so.customerName,
            });
    } else if (customer) {
        billing = buildBillingSnapshot(customer);
    } else {
        billing = billingSnapshotFromLegacy({ address: body.billingAddress, state: body.billingState, stateCode: body.billingStateCode, gstin: body.customerGstin, name: body.customerName });
    }

    const bodyShip = sanitizeShippingSnapshot(body.shippingAddressSnapshot);
    let ship = null;
    if (bodyShip) {
        ship = { snapshot: bodyShip, source: normSource(body.shippingAddressSource, 'Document') };
        assertShippingStateConfirmed(ship.snapshot, ship.source);
    } else if (so) {
        if (so.shippingAddressSnapshot) ship = { snapshot: so.shippingAddressSnapshot, source: so.shippingAddressSource || 'Document' };
        else if (so.shippingAddress) ship = shippingFromLegacyString(so.shippingAddress);
    } else if (customer) {
        const def = pickDefaultShipping(buildShippingOptions(customer));
        if (def) ship = { snapshot: def.snapshot, source: def.source };
    } else if (body.shippingAddress) {
        ship = shippingFromLegacyString(body.shippingAddress);
    }
    if (!ship) {
        const b = sanitizeShippingSnapshot({
            label: 'Billing Address', address: billing.address, taluka: billing.taluka, city: billing.city,
            district: billing.district, state: billing.state, stateCode: billing.stateCode, pincode: billing.pincode,
        }) || sanitizeShippingSnapshot({ label: 'Billing Address', address: billing.formatted });
        ship = { snapshot: b, source: 'Billing' };
    }

    const snap = ship.snapshot;
    return {
        billingAddressSnapshot: billing,
        shippingAddressSnapshot: snap,
        shippingAddressSource: ship.source,
        billingAddress: billing.formatted || String(body.billingAddress || '').trim(),
        shippingAddress: snap?.formatted || billing.formatted || '',
        // scalar mirrors already used by print / e-way bill / PDF
        shippingCity: snap?.city || '',
        shippingState: snap?.state || '',
        shippingStateCode: snap?.stateCode || '',
        shippingPostalCode: snap?.pincode || '',
        shippingPhone: snap?.phone || '',
        shippingGstin: snap?.gstin || '',
    };
}
