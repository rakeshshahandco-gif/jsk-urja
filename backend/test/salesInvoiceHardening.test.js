/**
 * P0 Sales Invoice Creation Hardening — automated test suite (Parts A–K).
 * Covers all 20 required verification scenarios without touching production DB.
 * Run: node --test backend/test/salesInvoiceHardening.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import jwt from 'jsonwebtoken';

import {
    validateGenericSoUpdateStatus,
    resolveRestoredSalesOrderStatus,
    validateSalesInvoiceHardening,
    isValidTaxInvoiceSeries,
} from '../src/utils/salesHardening.util.js';
import { isJwtSessionValid } from '../src/utils/sessionValidity.util.js';
import { extractClientIp, extractUserAgent } from '../src/utils/clientIp.util.js';
import { checkUserPermission } from '../src/utils/permissionUtils.js';
import { PERMISSION_REGISTRY } from '../src/config/permissionRegistry.js';
import { generateToken } from '../src/controllers/auth.controller.js';
import { SalesInvoice } from '../src/models/salesInvoice.model.js';
import { SalesOrder } from '../src/models/salesOrder.model.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const backendSrc = path.join(__dirname, '../src');
const frontendSrc = path.join(__dirname, '../../src');

const readBackend = (rel) => fs.readFileSync(path.join(backendSrc, rel), 'utf8');
const readFrontend = (rel) => fs.readFileSync(path.join(frontendSrc, rel), 'utf8');

const validTaxSeries = {
    _id: '69aefd438288aa7b5fe1822b',
    seriesName: 'JU/SALES',
    isActive: true,
    isEstimate: false,
    documentType: 'Tax Invoice',
    gstApplicable: true,
};

const estimateSeries = {
    _id: '69aefd438288aa7b5fe1822c',
    seriesName: 'ESTIMATE',
    isActive: true,
    isEstimate: true,
    documentType: 'Estimate',
    gstApplicable: false,
};

describe('Part D — Sales Order state machine (Tests 1–3)', () => {
    it('1. Draft SO generic update cannot set Confirmed or any other lifecycle status', () => {
        for (const target of ['Confirmed', 'Partially Invoiced', 'Invoiced', 'Cancelled']) {
            const res = validateGenericSoUpdateStatus('Draft', target);
            assert.equal(res.allowed, false, `Expected Draft -> ${target} to be blocked`);
            assert.match(res.message, /cannot be changed via generic update/i);
        }
        // Keeping Draft or omitting status stays allowed for Save Draft
        assert.equal(validateGenericSoUpdateStatus('Draft', 'Draft').allowed, true);
        assert.equal(validateGenericSoUpdateStatus('Draft', undefined).allowed, true);

        const soCtrl = readBackend('controllers/salesOrder.controller.js');
        const updateStart = soCtrl.indexOf('export const updateSO');
        const updateFn = soCtrl.slice(updateStart, soCtrl.indexOf('export const generateProductionSheet'));
        assert.match(updateFn, /validateGenericSoUpdateStatus/);
        assert.match(updateFn, /delete body\.status/);
        assert.match(updateFn, /'status',\s*'submittedBy',\s*'submittedAt'/);
    });

    it('2. Dedicated submit endpoint changes Draft -> Confirmed and records submittedBy/submittedAt + SO_SUBMIT', () => {
        const routes = readBackend('routes/v1/salesOrder.routes.js');
        assert.match(routes, /router\.post\('\/:id\/submit',\s*checkPermission\('sales\.sales_orders\.submit'\),\s*soCtrl\.submitSO\)/);

        const soCtrl = readBackend('controllers/salesOrder.controller.js');
        const subStart = soCtrl.indexOf('export const submitSO');
        const subEnd = soCtrl.indexOf('export const updateSO');
        const submitFn = soCtrl.slice(subStart, subEnd);
        assert.match(submitFn, /so\.status === 'Confirmed'/); // idempotent repeated submit
        assert.match(submitFn, /so\.status !== 'Draft'/);
        assert.match(submitFn, /so\.status = 'Confirmed'/);
        assert.match(submitFn, /so\.submittedBy = req\.user\.id/);
        assert.match(submitFn, /so\.submittedAt = now/);
        assert.match(submitFn, /SALES_DOC_AUDIT_ACTIONS\.SO_SUBMIT/);

        const salesApi = readFrontend('services/salesApi.js');
        assert.match(salesApi, /export const submitSalesOrder/);
        assert.match(salesApi, /\/sales-orders\/\$\{id\}\/submit/);

        const soForm = readFrontend('features/sales/SalesOrderFormPage.jsx');
        assert.match(soForm, /status:\s*_omitStatus/);
        assert.match(soForm, /await updateSalesOrder\(id,\s*draftUpdatePayload\)/);
        assert.match(soForm, /await submitSalesOrder\(id\)/);
        assert.match(soForm, /soSubmitLockRef\.current/);
    });

    it('3. Submit endpoint never creates an invoice', () => {
        const soCtrl = readBackend('controllers/salesOrder.controller.js');
        const subStart = soCtrl.indexOf('export const submitSO');
        const subEnd = soCtrl.indexOf('export const updateSO');
        const submitFn = soCtrl.slice(subStart, subEnd);
        assert.doesNotMatch(submitFn, /createSalesInvoice/);
        assert.doesNotMatch(submitFn, /SalesInvoice\.create/);
    });
});

describe('Part A, B, J — Sales Invoice confirmation, guards & Estimate workflow (Tests 4–14)', () => {
    it('4. Draft SO invoice creation is blocked in both billing utility and SO conversion endpoint', () => {
        const billingUtil = readBackend('utils/salesOrderBilling.utils.js');
        assert.match(billingUtil, /so\.status === 'Draft'/);
        assert.match(billingUtil, /Linked Sales Order is not submitted/);

        const soCtrl = readBackend('controllers/salesOrder.controller.js');
        assert.match(soCtrl, /if \(soDoc\.status === 'Draft'\)/);

        // Part F: Detail page never shows Create Tax Invoice for Draft or Cancelled
        const detailPage = readFrontend('features/sales/SalesOrderDetailPage.jsx');
        assert.doesNotMatch(detailPage, /so\.status === "Draft"\s*\|\|\s*so\.status === "Confirmed"/);
        assert.match(detailPage, /so\.status === "Confirmed"\s*\|\|\s*so\.status === "Partially Invoiced"/);
    });

    it('5. Invoice without explicitInvoiceCreate is blocked', () => {
        const res = validateSalesInvoiceHardening({
            linkedSoId: '6b1682201688bfb72d7c38f4',
            body: { invoiceConfirmation: true, documentKind: 'tax_invoice' },
            idempotencyKey: 'si-key-1',
            seriesDoc: validTaxSeries,
        });
        assert.equal(res.ok, false);
        assert.equal(res.status, 400);
        assert.equal(res.code, 'MISSING_EXPLICIT_INVOICE_CREATE');
    });

    it('6. Invoice without invoiceConfirmation is blocked', () => {
        const res = validateSalesInvoiceHardening({
            linkedSoId: '6b1682201688bfb72d7c38f4',
            body: { explicitInvoiceCreate: true, documentKind: 'tax_invoice' },
            idempotencyKey: 'si-key-2',
            seriesDoc: validTaxSeries,
        });
        assert.equal(res.ok, false);
        assert.equal(res.status, 400);
        assert.equal(res.code, 'MISSING_INVOICE_CONFIRMATION');
    });

    it('7. Invoice without idempotency key is blocked', () => {
        const res = validateSalesInvoiceHardening({
            linkedSoId: '6b1682201688bfb72d7c38f4',
            body: { explicitInvoiceCreate: true, invoiceConfirmation: true, documentKind: 'tax_invoice' },
            idempotencyKey: '',
            seriesDoc: validTaxSeries,
        });
        assert.equal(res.ok, false);
        assert.equal(res.status, 400);
        assert.equal(res.code, 'MISSING_IDEMPOTENCY_KEY');
    });

    it('8. Valid final confirmation payload passes validation for Tax Invoice creation', () => {
        const res = validateSalesInvoiceHardening({
            linkedSoId: '6b1682201688bfb72d7c38f4',
            body: {
                explicitInvoiceCreate: true,
                invoiceConfirmation: true,
                documentKind: 'tax_invoice',
                creationRoute: '/sales/invoices/new?soId',
            },
            idempotencyKey: 'si-valid-uuid-1234',
            seriesDoc: validTaxSeries,
            isEstimateCreate: false,
        });
        assert.equal(res.ok, true);
        assert.equal(isValidTaxInvoiceSeries(validTaxSeries), true);
        assert.equal(isValidTaxInvoiceSeries(estimateSeries), false);
        assert.equal(isValidTaxInvoiceSeries({ ...validTaxSeries, isActive: false }), false);
        assert.equal(isValidTaxInvoiceSeries({ ...validTaxSeries, documentType: 'Credit Note' }), false);
    });

    it('9. Double click / same idempotency key is guarded in modal, form, and backend replay', () => {
        const modal = readFrontend('features/sales/components/FinalTaxInvoiceConfirmModal.jsx');
        assert.match(modal, /clickLockRef/);
        assert.match(modal, /disabled=\{!confirmed \|\| busy\}/);

        const form = readFrontend('features/sales/SalesInvoiceFormPage.jsx');
        assert.match(form, /submitLockRef\.current \|\| saving \|\| checkingCreate/);
        assert.match(form, /invoiceConfirmation:\s*true/);
        assert.match(form, /confirmationChannel:\s*'WEB_FINAL_CONFIRMATION'/);

        const invCtrl = readBackend('controllers/salesInvoice.controller.js');
        assert.match(invCtrl, /idempotentReplay:\s*true/);
        assert.match(invCtrl, /SI_IDEMPOTENT_REPLAY/);
    });

    it('10. Estimate series cannot create Tax Invoice', () => {
        const res = validateSalesInvoiceHardening({
            linkedSoId: '6b1682201688bfb72d7c38f4',
            body: {
                explicitInvoiceCreate: true,
                invoiceConfirmation: true,
                documentKind: 'tax_invoice',
                creationRoute: '/sales/invoices/new?soId',
            },
            idempotencyKey: 'si-key-est-block',
            seriesDoc: estimateSeries,
            isEstimateCreate: true,
        });
        assert.equal(res.ok, false);
        assert.equal(res.code, 'ESTIMATE_SERIES_FOR_TAX_INVOICE');
    });

    it('11. Intentional Estimate creation still works cleanly', () => {
        const res = validateSalesInvoiceHardening({
            linkedSoId: '6b1682201688bfb72d7c38f4',
            body: {
                explicitInvoiceCreate: true,
                invoiceConfirmation: true,
                documentKind: 'estimate',
                estimateOnly: true,
                creationRoute: '/sales/estimates/new?soId',
            },
            idempotencyKey: 'si-key-est-ok',
            seriesDoc: estimateSeries,
            isEstimateCreate: true,
        });
        assert.equal(res.ok, true);

        const standaloneEst = validateSalesInvoiceHardening({
            linkedSoId: null,
            body: {
                documentKind: 'estimate',
                estimateOnly: true,
                creationRoute: '/sales/estimates/new',
            },
            seriesDoc: estimateSeries,
            isEstimateCreate: true,
        });
        assert.equal(standaloneEst.ok, true);
    });

    it('11b. Claiming to be an Estimate cannot skip confirmation when the series is not an Estimate series', () => {
        const claims = [
            { documentKind: 'estimate' },
            { estimateOnly: true },
            { creationRoute: '/sales/estimates/new' },
        ];
        for (const claim of claims) {
            for (const seriesDoc of [validTaxSeries, null]) {
                const res = validateSalesInvoiceHardening({
                    linkedSoId: '6b1682201688bfb72d7c38f4',
                    body: { explicitInvoiceCreate: true, ...claim },
                    idempotencyKey: 'si-key-bypass',
                    seriesDoc,
                    isEstimateCreate: false,
                    seriesResolved: true,
                });
                assert.equal(res.ok, false, JSON.stringify(claim));
                assert.equal(res.code, 'MISSING_INVOICE_CONFIRMATION');
            }
        }
        const invCtrl = readBackend('controllers/salesInvoice.controller.js');
        assert.match(invCtrl, /seriesResolved: true/);
        assert.ok(invCtrl.indexOf('seriesResolved: true') < invCtrl.indexOf('await getNextNumberFromSeries('), 'guard must run before numbering');
    });

    it('11c. Lists still include historical records whose isDeleted field is missing', () => {
        for (const f of ['controllers/salesInvoice.controller.js', 'controllers/salesOrder.controller.js']) {
            assert.match(readBackend(f), /const filter = \{ isDeleted: \{ \$ne: true \} \};/);
        }
    });

    it('12. Opening SalesInvoiceFormPage performs GETs only and never auto-POSTs', () => {
        const form = readFrontend('features/sales/SalesInvoiceFormPage.jsx');
        // Top-right button must open final confirmation modal, NOT call handleSubmit directly
        assert.match(form, /onClick=\{handleOpenFinalConfirm\}/);
        assert.doesNotMatch(form, /onClick=\{handleSubmit\}/);
        // No <form onSubmit>
        assert.doesNotMatch(form, /<form\b[^>]*onSubmit/i);
        // useEffect blocks do not call createSalesInvoice or handleSubmit
        const effects = form.match(/useEffect\(\(\)\s*=>\s*\{[\s\S]*?\},\s*\[[^\]]*\]\);/g) || [];
        assert.ok(effects.length >= 3);
        for (const eff of effects) {
            assert.doesNotMatch(eff, /createSalesInvoice\(/);
            assert.doesNotMatch(eff, /handleSubmit\(/);
        }
    });

    it('13. Enter key cannot create invoice in FinalTaxInvoiceConfirmModal', () => {
        const modal = readFrontend('features/sales/components/FinalTaxInvoiceConfirmModal.jsx');
        const modalNoComments = modal.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
        assert.match(modal, /if\s*\(e\.key === 'Enter'\)/);
        assert.match(modal, /e\.preventDefault\(\)/);
        assert.match(modal, /e\.stopPropagation\(\)/);
        assert.doesNotMatch(modalNoComments, /\bautoFocus\b/i);
    });

    it('14. Cancel button gets default focus; Cancel/Escape/backdrop never confirm', () => {
        const modal = readFrontend('features/sales/components/FinalTaxInvoiceConfirmModal.jsx');
        assert.match(modal, /cancelBtnRef\.current\?\.focus\(\)/);
        assert.match(modal, /ref=\{cancelBtnRef\}/);
        assert.match(modal, /e\.key === 'Escape'/);
        assert.match(modal, /handleBackdropClick/);
        assert.match(modal, /CONFIRM CREATE TAX INVOICE/);
        assert.match(modal, /I confirm that I want to create this Tax Invoice\./);
    });
});

describe('Part C — Historical backward compatibility & forensic schema (Test 15)', () => {
    it('15. Historical SalesInvoice & SalesOrder documents without new fields remain valid', () => {
        const legacyInv = new SalesInvoice({
            invoiceNumber: '25-26/0001',
            customerName: 'Legacy Buyer Pvt Ltd',
            items: [{ itemName: 'Driver', qty: 1, rate: 500 }],
        });
        assert.equal(legacyInv.validateSync(), undefined);
        assert.equal(legacyInv.confirmedBy, null);
        assert.equal(legacyInv.confirmedAt, null);
        assert.equal(legacyInv.confirmationChannel, '');
        assert.equal(legacyInv.explicitInvoiceCreate, null);
        assert.equal(legacyInv.invoiceConfirmation, null);

        const legacySo = new SalesOrder({
            soNumber: '25-26/0001',
            customerName: 'Legacy Buyer Pvt Ltd',
            items: [{ itemName: 'Driver', qty: 1, rate: 500 }],
        });
        assert.equal(legacySo.validateSync(), undefined);
        assert.equal(legacySo.submittedBy, null);
        assert.equal(legacySo.submittedAt, null);
        assert.equal(legacySo.statusBeforeCancel, '');
    });
});

describe('Part H — Session security / password reset invalidation (Tests 16–17)', () => {
    const secret = process.env.JWT_SECRET || 'secret123';

    it('16. Password reset / session invalidation rejects old JWT token', () => {
        const oldToken = generateToken('u1', 'staff', 0);
        const decodedOld = jwt.verify(oldToken, secret);

        // Before reset: valid
        assert.equal(isJwtSessionValid(decodedOld, { tokenVersion: 0, passwordChangedAt: null }), true);

        // Legacy token without tv claim still works before reset (backward-compatible rollout)
        const legacyToken = jwt.sign({ id: 'u1', roleName: 'staff' }, secret, { expiresIn: '30d' });
        const decodedLegacy = jwt.verify(legacyToken, secret);
        assert.equal(isJwtSessionValid(decodedLegacy, { tokenVersion: 0, passwordChangedAt: null }), true);

        // After admin invalidates session or password changes (tokenVersion incremented to 1): BOTH rejected
        assert.equal(isJwtSessionValid(decodedOld, { tokenVersion: 1, passwordChangedAt: new Date() }), false);
        assert.equal(isJwtSessionValid(decodedLegacy, { tokenVersion: 1, passwordChangedAt: null }), false);

        // passwordChangedAt strictly after token iat also rejects even if tv somehow matched
        const futureChangedAt = new Date(Date.now() + 60_000);
        assert.equal(isJwtSessionValid(decodedOld, { tokenVersion: 0, passwordChangedAt: futureChangedAt }), false);

        const authMw = readBackend('middlewares/auth.middleware.js');
        assert.match(authMw, /isJwtSessionValid\(decoded,\s*req\.user\)/);
    });

    it('17. New login after password reset issues valid token with incremented tokenVersion', () => {
        const resetTime = new Date(Date.now() - 2000);
        const freshToken = generateToken('u1', 'staff', 1);
        const decodedFresh = jwt.verify(freshToken, secret);
        assert.equal(decodedFresh.tv, 1);
        assert.equal(isJwtSessionValid(decodedFresh, { tokenVersion: 1, passwordChangedAt: resetTime }), true);
    });
});

describe('Part G — Permission separation (Tests 18–19)', () => {
    it('18. Submit permission (sales.sales_orders.submit) is registered and enforced separately from edit', () => {
        const salesMod = PERMISSION_REGISTRY.find((m) => m.id === 'sales');
        const soSub = salesMod?.submodules.find((s) => s.id === 'sales_orders');
        assert.ok(soSub?.actions.some((a) => a.id === 'submit'), 'sales_orders.submit must exist in PERMISSION_REGISTRY');

        const staffEditOnly = {
            roleName: 'staff',
            role: { permissions: { sales: { sales_orders: { add: true, edit: true, submit: false } } } },
            additionalPermissions: {},
        };
        assert.equal(checkUserPermission(staffEditOnly, 'sales.sales_orders.edit'), true);
        assert.equal(checkUserPermission(staffEditOnly, 'sales.sales_orders.submit'), false);

        const staffWithSubmit = {
            roleName: 'staff',
            role: { permissions: { sales: { sales_orders: { add: true, edit: true, submit: true } } } },
            additionalPermissions: {},
        };
        assert.equal(checkUserPermission(staffWithSubmit, 'sales.sales_orders.submit'), true);

        // Existing admin remains functional even before Role doc is re-synced
        const legacyAdmin = {
            roleName: 'admin',
            role: { permissions: { sales: { sales_orders: { add: true, edit: true } } } },
            additionalPermissions: {},
        };
        assert.equal(checkUserPermission(legacyAdmin, 'sales.sales_orders.submit'), true);
    });

    it('19. Invoice-create permission (sales.sales_invoices.add) is enforced separately from SO submit', () => {
        const staffSoOnly = {
            roleName: 'staff',
            role: {
                permissions: {
                    sales: {
                        sales_orders: { add: true, edit: true, submit: true },
                        sales_invoices: { view: true, add: false, delete: false },
                    },
                },
            },
            additionalPermissions: {},
        };
        assert.equal(checkUserPermission(staffSoOnly, 'sales.sales_orders.submit'), true);
        assert.equal(checkUserPermission(staffSoOnly, 'sales.sales_invoices.add'), false);
        assert.equal(checkUserPermission(staffSoOnly, 'sales.sales_invoices.delete'), false);

        const invCtrl = readBackend('controllers/salesInvoice.controller.js');
        assert.match(invCtrl, /const createPerm = isEstimateCreate \? 'sales\.internal_sales\.add' : 'sales\.sales_invoices\.add'/);
        assert.match(invCtrl, /if \(!checkUserPermission\(req\.user, createPerm\)\)/);
    });
});

describe('Part E & I — Restore status correction & Real client IP (Test 20 + IP)', () => {
    it('20. Restoring a cancelled Draft SO returns Draft; cancelled Confirmed SO returns Confirmed', () => {
        assert.equal(resolveRestoredSalesOrderStatus({ statusBeforeCancel: 'Draft' }), 'Draft');
        assert.equal(resolveRestoredSalesOrderStatus({ statusBeforeCancel: 'Confirmed' }), 'Confirmed');
        // Legacy cancelled Draft without statusBeforeCancel or submittedAt -> Draft (never blindly Confirmed!)
        assert.equal(resolveRestoredSalesOrderStatus({ status: 'Cancelled' }), 'Draft');
        // Legacy cancelled SO that had been submitted -> Confirmed
        assert.equal(resolveRestoredSalesOrderStatus({ status: 'Cancelled', submittedAt: new Date() }), 'Confirmed');
        assert.equal(resolveRestoredSalesOrderStatus({ status: 'Cancelled' }, { auditPriorStatus: 'Confirmed' }), 'Confirmed');
        assert.equal(resolveRestoredSalesOrderStatus({ status: 'Cancelled' }, { auditPriorStatus: 'Draft' }), 'Draft');
    });

    it('Real client IP extraction resolves Render proxy chain & strips IPv6 prefix', () => {
        const appSrc = readBackend('app.js');
        assert.match(appSrc, /app\.set\('trust proxy',\s*1\)/);

        assert.equal(
            extractClientIp({ ip: '127.0.0.1', headers: { 'x-forwarded-for': '103.24.55.12, 10.0.0.1' } }),
            '103.24.55.12',
        );
        assert.equal(extractClientIp({ ip: '::ffff:49.36.12.88', headers: {} }), '49.36.12.88');
        assert.equal(extractUserAgent({ headers: { 'user-agent': 'Chrome/158' } }), 'Chrome/158');
    });
});
