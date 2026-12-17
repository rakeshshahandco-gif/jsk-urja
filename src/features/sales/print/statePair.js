/**
 * State name + GST state code are ONE pair on printed documents: both values always come from the same source.
 * (Mirror of billToStatePair / shipToStatePair / formatStatePair in backend/src/utils/documentAddress.util.js.)
 */
const t = (v) => String(v ?? '').trim();
const pairOf = (state, code) => ({ state: t(state), code: t(code) });
const has = (p) => !!(p.state || p.code);

export function billToStatePair(inv = {}) {
    const snap = pairOf(inv.billingAddressSnapshot?.state, inv.billingAddressSnapshot?.stateCode);
    if (has(snap)) return snap;
    return pairOf(inv.billingState, inv.billingStateCode);
}

export function shipToStatePair(inv = {}) {
    const snap = pairOf(inv.shippingAddressSnapshot?.state, inv.shippingAddressSnapshot?.stateCode);
    if (has(snap)) return snap;
    const scalar = pairOf(inv.shippingState, inv.shippingStateCode);
    if (has(scalar)) return scalar;
    return billToStatePair(inv);
}

/** "Gujarat (24)", "Gujarat" (no empty parentheses) or "" */
export function formatStatePair({ state = '', code = '' } = {}) {
    if (state && code) return `${state} (${code})`;
    return state || code || '';
}
