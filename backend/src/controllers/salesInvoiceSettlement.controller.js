import httpStatus from 'http-status';
import { asyncHandler } from '../utils/asyncHandler.js';
import { ApiResponse } from '../utils/ApiResponse.js';
import {
    buildInvoiceSettlementSummary,
    postInvoiceSettlement,
    getSettlementLedgerStatus,
    setupSettlementLedgers,
    getSettlementPermissions,
} from '../services/salesInvoiceSettlement.service.js';

/** GET /sales-invoices/:id/settlement — read-only summary + history (nothing is posted). */
export const getInvoiceSettlement = asyncHandler(async (req, res) => {
    const data = await buildInvoiceSettlementSummary(req.params.id, { user: req.user });
    res.json(new ApiResponse(httpStatus.OK, data, 'Settlement summary'));
});

/** POST /sales-invoices/:id/settlement — validate, then post through the existing Receipt Voucher engine. */
export const postInvoiceSettlementHandler = asyncHandler(async (req, res) => {
    const data = await postInvoiceSettlement({
        invoiceId: req.params.id,
        body: req.body || {},
        user: req.user,
        companyId: req.companyId,
        headers: req.headers,
        ip: req.ip,
    });
    const status = data.replayed ? httpStatus.OK : httpStatus.CREATED;
    res.status(status).json(new ApiResponse(
        status,
        data,
        data.replayed ? 'Settlement already recorded (duplicate request ignored)' : 'Settlement saved',
    ));
});

/** GET /sales-invoices/settlement-config/ledgers — which settlement ledgers exist (read-only). */
export const getSettlementLedgers = asyncHandler(async (req, res) => {
    const status = await getSettlementLedgerStatus();
    res.json(new ApiResponse(httpStatus.OK, { ...status, permissions: getSettlementPermissions(req.user) }, 'Settlement ledgers'));
});

/** POST /sales-invoices/settlement-config/ledgers/setup — admin only, creates ONLY missing ledgers. */
export const setupSettlementLedgersHandler = asyncHandler(async (req, res) => {
    const result = await setupSettlementLedgers({ user: req.user, kinds: req.body?.kinds });
    res.status(httpStatus.OK).json(new ApiResponse(httpStatus.OK, result, 'Settlement ledgers checked'));
});
