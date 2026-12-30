/**
 * Pure P0 hardening helpers for Sales Order state machine, Sales Invoice
 * explicit confirmation, and restore lifecycle resolution.
 */

export const SO_LIFECYCLE_STATUSES = Object.freeze([
    'Draft',
    'Confirmed',
    'Partially Invoiced',
    'Invoiced',
    'Cancelled',
    'Closed',
    'Completed',
    'Dispatched',
]);

const NON_TAX_INVOICE_SERIES_TYPES = new Set([
    'Estimate',
    'Credit Note',
    'Debit Note',
    'Delivery Challan',
]);

/**
 * Generic PUT /api/v1/sales-orders/:id must NEVER change lifecycle status.
 * Returns { allowed: true } when status is omitted or identical to currentStatus,
 * otherwise returns { allowed: false, message }.
 */
export function validateGenericSoUpdateStatus(currentStatus = 'Draft', requestedStatus) {
    if (requestedStatus === undefined || requestedStatus === null || requestedStatus === '') {
        return { allowed: true };
    }
    const cur = String(currentStatus || 'Draft').trim();
    const req = String(requestedStatus).trim();
    if (req === cur) {
        return { allowed: true };
    }
    return {
        allowed: false,
        message: `Sales Order lifecycle status cannot be changed via generic update (${cur} -> ${req}). Use the dedicated submit or cancel endpoint.`,
    };
}

/**
 * Determine which lifecycle status a Cancelled Sales Order must return to on restore.
 * Never blindly promotes a cancelled Draft SO to Confirmed.
 */
export function resolveRestoredSalesOrderStatus(so = {}, { auditPriorStatus = '' } = {}) {
    const stored = String(so?.statusBeforeCancel || '').trim();
    if (stored === 'Draft' || stored === 'Confirmed') {
        return stored;
    }
    const fromAudit = String(auditPriorStatus || '').trim();
    if (fromAudit === 'Draft' || fromAudit === 'Confirmed') {
        return fromAudit;
    }
    if (so?.submittedAt || so?.submittedBy) {
        return 'Confirmed';
    }
    // Historical cancelled Draft SOs (cancelSO only ever allowed Draft -> Cancelled)
    return 'Draft';
}

export function isValidTaxInvoiceSeries(seriesDoc) {
    if (!seriesDoc || seriesDoc.isActive === false) return false;
    if (seriesDoc.isEstimate === true) return false;
    const docType = String(seriesDoc.documentType || '').trim();
    if (docType && NON_TAX_INVOICE_SERIES_TYPES.has(docType)) return false;
    return true;
}

/**
 * Validate SO-linked Tax Invoice explicit intent, confirmation, idempotency, and series.
 * Preserves intentional Estimate workflow when documentKind==='estimate' / estimateOnly===true.
 */
export function validateSalesInvoiceHardening({
    linkedSoId = null,
    body = {},
    headers = {},
    idempotencyKey = null,
    seriesDoc = null,
    isEstimateCreate = false,
    seriesResolved = false,
} = {}) {
    const route = String(body.creationRoute || '');
    const claimsEstimate =
        body.estimateOnly === true
        || body.documentKind === 'estimate'
        || /\/estimates\b/i.test(route);
    // Client flags alone cannot skip Tax Invoice confirmation: once the series is known,
    // the Estimate path applies only if that series really is an Estimate series.
    const intentionalEstimate = claimsEstimate && (!seriesResolved || isEstimateCreate);

    if (linkedSoId && !intentionalEstimate) {
        const hasExplicitCreate =
            body.explicitInvoiceCreate === true
            || String(headers['x-invoice-create-intent'] || '') === '1';
        if (!hasExplicitCreate) {
            return {
                ok: false,
                status: 400,
                code: 'MISSING_EXPLICIT_INVOICE_CREATE',
                message: 'Tax Invoice from Sales Order requires explicitInvoiceCreate=true.',
            };
        }

        if (body.invoiceConfirmation !== true) {
            return {
                ok: false,
                status: 400,
                code: 'MISSING_INVOICE_CONFIRMATION',
                message: 'Tax Invoice creation requires final user confirmation (invoiceConfirmation=true).',
            };
        }

        if (!idempotencyKey || !String(idempotencyKey).trim()) {
            return {
                ok: false,
                status: 400,
                code: 'MISSING_IDEMPOTENCY_KEY',
                message: 'Idempotency-Key is required when creating a Tax Invoice from a Sales Order.',
            };
        }
    }

    if (linkedSoId && intentionalEstimate) {
        // Intentional Estimate from SO still requires explicit create + idempotency key
        const hasExplicitCreate =
            body.explicitInvoiceCreate === true
            || String(headers['x-invoice-create-intent'] || '') === '1';
        if (!hasExplicitCreate) {
            return {
                ok: false,
                status: 400,
                code: 'MISSING_EXPLICIT_INVOICE_CREATE',
                message: 'Estimate creation from Sales Order requires explicitInvoiceCreate=true.',
            };
        }
        if (!idempotencyKey || !String(idempotencyKey).trim()) {
            return {
                ok: false,
                status: 400,
                code: 'MISSING_IDEMPOTENCY_KEY',
                message: 'Idempotency-Key is required when creating a document from a Sales Order.',
            };
        }
    }

    if (seriesDoc) {
        if (isEstimateCreate) {
            const claimsTaxInvoice =
                body.documentKind === 'tax_invoice'
                || /\/invoices\b/i.test(route)
                || (Boolean(linkedSoId) && !intentionalEstimate);
            if (claimsTaxInvoice && !intentionalEstimate) {
                return {
                    ok: false,
                    status: 400,
                    code: 'ESTIMATE_SERIES_FOR_TAX_INVOICE',
                    message: 'Estimate series cannot be used for Tax Invoice creation. Please select a valid Tax Invoice series.',
                };
            }
        } else if ((linkedSoId || body.documentKind === 'tax_invoice') && !intentionalEstimate) {
            if (!isValidTaxInvoiceSeries(seriesDoc)) {
                return {
                    ok: false,
                    status: 400,
                    code: 'INVALID_TAX_INVOICE_SERIES',
                    message: 'Selected series is not a valid active Tax Invoice series.',
                };
            }
        }
    }

    return { ok: true };
}
