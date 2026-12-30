import mongoose from 'mongoose';
import { SalesInvoice } from '../models/salesInvoice.model.js';
import { SalesOrder } from '../models/salesOrder.model.js';
import { StockLedger } from '../models/stockLedger.model.js';
import { rollbackStockLedger, recalculateStockLedger } from '../utils/stockUtils.js';
import { Item } from '../models/item.model.js';
import Customer from '../models/customer.model.js';
import { resolveInvoiceAddresses } from '../utils/documentAddress.util.js';
import Distributor from '../models/distributor.model.js';
import { AccountLedger } from '../models/accountLedger.model.js';
import { ApiError } from '../utils/ApiError.js';
import { ApiResponse } from '../utils/ApiResponse.js';
import { asyncHandler } from '../utils/asyncHandler.js';
import { postSalesInvoiceToLedger, reverseInvoiceLedgerImpact } from '../utils/ledgerDispatcher.js';
import httpStatus from 'http-status';
import { getFYFromDate } from '../utils/fyUtils.js';
import { getNextNumberFromSeries, formatInvoiceNumber, getLatestSequenceNumber, recomputeSeriesState, extractSequenceNumber } from '../utils/numberingUtils.js';
import { InvoiceSeries } from '../models/invoiceSeries.model.js';
import { AuditLog } from '../models/auditLog.model.js';
import { Voucher } from '../models/voucher.model.js';
import { LedgerEntry } from '../models/ledgerEntry.model.js';
import { enrichSalesItemsWithGp } from '../services/productCostEngine.service.js';
import { logCostingAudit } from '../services/costingAudit.service.js';
import { ensureInvoicePublicToken } from '../services/invoiceBarcode.service.js';
import {
    getCompanyFeatureSettings,
    shouldDeductStockOnSales,
    shouldPostSalesLedger,
} from '../services/companyFeatureSettings.service.js';
import { EwayBill } from '../models/ewayBill.model.js';
import { checkUserPermission } from '../utils/permissionUtils.js';
import {
    recalculateSalesOrderBillingFromInvoices,
    prepareSalesOrderForInvoiceCreation,
    resolveSalesOrderId,
    getSalesOrderBillingSnapshot,
    evaluateInvoiceItemsAgainstRemaining,
    shouldBlockInvoiceForRemainingQty,
} from '../utils/salesOrderBilling.utils.js';
import { buildSalesInvoiceCreationAuditFields } from '../utils/salesInvoiceCreationAudit.util.js';
import { SI_DUPLICATE_ATTEMPT_AUDIT } from '../constants/salesInvoiceCreation.constants.js';
import {
    recordFromRequest,
    recordSoBillingRecalcIfChanged,
    markInvoiceCreateInFlight,
    clearInvoiceCreateInFlight,
    SALES_DOC_AUDIT_ACTIONS,
} from '../services/salesDocumentAudit.service.js';
import { attachRequestId, snapshotSalesOrderBillingLink } from '../utils/salesDocumentAudit.util.js';
import { validateSalesInvoiceHardening } from '../utils/salesHardening.util.js';
import { extractClientIp, extractUserAgent } from '../utils/clientIp.util.js';
import logger from '../utils/logger.js';
import { isGstr1PeriodFiled } from '../services/gstr1InvoiceCorrection.service.js';
import { Gstr3bAdjustment } from '../models/gstr3bAdjustment.model.js';
import { assertDateNotLocked } from '../services/accounting/periodLock.service.js';

/** True only when linked Invoice Series is verified as Estimate (never trust UI/listMode). */
export function isVerifiedEstimateSeries(seriesDoc) {
    if (!seriesDoc) return false;
    return seriesDoc.isEstimate === true || seriesDoc.documentType === 'Estimate';
}

/**
 * Admin/superadmin by role, or explicit User Rights permission.
 * @param {'cancel'|'delete'} action
 * @param {{ isEstimate?: boolean }} [opts] — delete of Estimate requires sales.internal_sales.delete
 */
export function assertSalesInvoiceAdminAction(user, action, opts = {}) {
    const roleName = (user?.role?.name || user?.roleName || '').toLowerCase();
    if (roleName === 'superadmin' || roleName === 'admin') return;
    let permissionKey;
    if (action === 'cancel') {
        permissionKey = 'sales.sales_invoices.cancel';
    } else if (opts.isEstimate) {
        permissionKey = 'sales.internal_sales.delete';
    } else {
        permissionKey = 'sales.sales_invoices.delete';
    }
    if (!checkUserPermission(user, permissionKey)) {
        throw new ApiError(
            httpStatus.FORBIDDEN,
            `Permission denied: ${permissionKey} required`
        );
    }
}

export const createSalesInvoice = asyncHandler(async (req, res) => {
    const session = await mongoose.startSession();
    session.startTransaction();
    try {
        const body = req.body;
        const linkedSoId = resolveSalesOrderId(body);
        const creationAudit = buildSalesInvoiceCreationAuditFields({
            req,
            body,
            linkedSoId,
            soNumber: body.soNumber || '',
        });
        const idemKey = creationAudit.idempotencyKey;
        req.salesRequestId = creationAudit.requestId;
        attachRequestId(res, creationAudit.requestId);

        // RULE C + D + FINAL CONFIRMATION: SO-linked Tax Invoice requires explicit create intent,
        // final confirmation flag, and idempotency key. Intentional Estimate flow remains preserved.
        const intentCheck = validateSalesInvoiceHardening({
            linkedSoId,
            body,
            headers: req.headers || {},
            idempotencyKey: idemKey,
        });
        if (!intentCheck.ok) {
            throw new ApiError(intentCheck.status || httpStatus.BAD_REQUEST, intentCheck.message);
        }

        const soBillingBefore = linkedSoId
            ? snapshotSalesOrderBillingLink(await SalesOrder.findById(linkedSoId).select('status invoiceId soNumber').lean())
            : null;
        if (linkedSoId) {
            const inflight = markInvoiceCreateInFlight(linkedSoId, creationAudit.requestId);
            if (inflight.concurrent) {
                await recordFromRequest(req, body, {
                    action: SALES_DOC_AUDIT_ACTIONS.SI_DUPLICATE_ATTEMPT,
                    sourceModule: 'salesInvoice',
                    creationSource: creationAudit.creationSource,
                    salesOrderId: linkedSoId,
                    salesOrderNumber: body.soNumber || '',
                    idempotencyKey: idemKey || '',
                    details: {
                        concurrentInFlight: true,
                        otherRequestId: inflight.otherRequestId,
                    },
                });
            }
        }

        if (idemKey) {
            const existingByKey = await SalesInvoice.findOne({
                idempotencyKey: idemKey,
                isDeleted: { $ne: true },
            }).session(session).lean();
            if (existingByKey && existingByKey.status !== 'Cancelled') {
                await session.abortTransaction();
                await recordFromRequest(req, body, {
                    action: SALES_DOC_AUDIT_ACTIONS.SI_IDEMPOTENT_REPLAY,
                    sourceModule: 'salesInvoice',
                    creationSource: creationAudit.creationSource,
                    salesInvoiceId: existingByKey._id,
                    invoiceNumber: existingByKey.displayInvoiceNumber || existingByKey.invoiceNumber,
                    salesOrderId: existingByKey.soId || linkedSoId || null,
                    salesOrderNumber: existingByKey.soNumber || body.soNumber || '',
                    idempotencyKey: idemKey,
                    details: { replay: true, existingInvoiceId: String(existingByKey._id) },
                });
                return res.status(httpStatus.OK).json({
                    success: true,
                    data: existingByKey,
                    idempotentReplay: true,
                    requestId: creationAudit.requestId,
                });
            }
            const prior = await AuditLog.findOne({
                action: 'CREATE',
                module: 'SalesInvoice',
                'details.idempotencyKey': idemKey,
            }).lean();
            if (prior?.resourceId) {
                const existingInv = await SalesInvoice.findById(prior.resourceId).lean();
                if (existingInv && existingInv.isDeleted !== true && existingInv.status !== 'Cancelled') {
                    await session.abortTransaction();
                    await recordFromRequest(req, body, {
                        action: SALES_DOC_AUDIT_ACTIONS.SI_IDEMPOTENT_REPLAY,
                        sourceModule: 'salesInvoice',
                        creationSource: creationAudit.creationSource,
                        salesInvoiceId: existingInv._id,
                        invoiceNumber: existingInv.displayInvoiceNumber || existingInv.invoiceNumber,
                        salesOrderId: existingInv.soId || linkedSoId || null,
                        salesOrderNumber: existingInv.soNumber || body.soNumber || '',
                        idempotencyKey: idemKey,
                        details: { replay: true, existingInvoiceId: String(existingInv._id), via: 'auditLog' },
                    });
                    return res.status(httpStatus.OK).json({
                        success: true,
                        data: existingInv,
                        idempotentReplay: true,
                        requestId: creationAudit.requestId,
                    });
                }
            }
        }

        let soOverInvoice = null;
        if (linkedSoId) {
            let soPrepared;
            try {
                soPrepared = await prepareSalesOrderForInvoiceCreation(linkedSoId, session);
            } catch (prepErr) {
                const msg = String(prepErr?.message || '');
                if (/not submitted|Draft/i.test(msg)) {
                    await recordFromRequest(req, body, {
                        action: SALES_DOC_AUDIT_ACTIONS.SI_CREATE_BLOCKED_DRAFT_SO,
                        sourceModule: 'salesInvoice',
                        creationSource: creationAudit.creationSource,
                        salesOrderId: linkedSoId,
                        salesOrderNumber: body.soNumber || '',
                        idempotencyKey: idemKey || '',
                        details: { blocked: true, reason: msg },
                    });
                }
                throw prepErr;
            }
            const billingSnap = await getSalesOrderBillingSnapshot(soPrepared, session);
            soOverInvoice = evaluateInvoiceItemsAgainstRemaining(soPrepared, body.items, billingSnap);
            const qtyBlock = shouldBlockInvoiceForRemainingQty(soPrepared, body.items, billingSnap);
            if (qtyBlock.blocked) {
                await AuditLog.create({
                    user: req.user?.id || req.user?._id,
                    action: 'OTHER',
                    module: 'SalesInvoice',
                    resourceId: linkedSoId,
                    description: SI_DUPLICATE_ATTEMPT_AUDIT,
                    details: {
                        code: SI_DUPLICATE_ATTEMPT_AUDIT,
                        soId: linkedSoId,
                        soNumber: soPrepared.soNumber || body.soNumber || null,
                        requestedQty: qtyBlock.requestedQty,
                        remainingQty: qtyBlock.remainingQty,
                        blockCode: qtyBlock.code,
                        idempotencyKey: idemKey || null,
                        requestId: creationAudit.requestId,
                        creationSource: creationAudit.creationSource,
                    },
                    ipAddress: req.ip,
                    userAgent: req.headers?.['user-agent'],
                });
                await recordFromRequest(req, body, {
                    action: SALES_DOC_AUDIT_ACTIONS.SI_DUPLICATE_ATTEMPT,
                    sourceModule: 'salesInvoice',
                    creationSource: creationAudit.creationSource,
                    salesOrderId: linkedSoId,
                    salesOrderNumber: soPrepared.soNumber || body.soNumber || '',
                    idempotencyKey: idemKey || '',
                    details: {
                        blockCode: qtyBlock.code,
                        requestedQty: qtyBlock.requestedQty,
                        remainingQty: qtyBlock.remainingQty,
                    },
                });
                const blockErr = new ApiError(httpStatus.CONFLICT, qtyBlock.message);
                blockErr.code = qtyBlock.code;
                blockErr.details = {
                    code: qtyBlock.code,
                    soId: linkedSoId,
                    soNumber: soPrepared.soNumber || body.soNumber || null,
                    requestedQty: qtyBlock.requestedQty,
                    remainingQty: qtyBlock.remainingQty,
                    warnings: qtyBlock.warnings,
                    requestId: creationAudit.requestId,
                };
                throw blockErr;
            }
            if (!creationAudit.sourceDocumentNumber) {
                creationAudit.sourceDocumentNumber = soPrepared.soNumber || '';
            }
        }

        // Financial Year Tagging
        const fy = body.financialYear || getFYFromDate(body.invoiceDate || new Date());
        
        let invoiceNumber = body.invoiceNumber;
        let sequenceNumber = body.sequenceNumber || 0;
        let displayInvoiceNumber = body.displayInvoiceNumber || '';
        let seriesDoc = null;

        if (body.seriesId) {
            seriesDoc = await InvoiceSeries.findById(body.seriesId).session(session);
            if (!seriesDoc) throw new ApiError(httpStatus.NOT_FOUND, 'Invoice series not found');
        }

        const isEstimateCreate = isVerifiedEstimateSeries(seriesDoc);

        // --- STRICT RULE: Estimate series cannot have GST & cannot be used for Tax Invoice creation ---
        if (isEstimateCreate) {
            if (body.gstApplicable === true) {
                throw new ApiError(httpStatus.BAD_REQUEST, 'Estimate document is a non-GST document and cannot be included in GSTR-1 or GSTR-3B.');
            }
            const intentionalEstimate =
                body.estimateOnly === true ||
                String(body.documentKind || '').toLowerCase() === 'estimate' ||
                String(body.creationRoute || creationAudit.creationRoute || '').toLowerCase().includes('/estimates');
            if (!intentionalEstimate) {
                throw new ApiError(
                    httpStatus.BAD_REQUEST,
                    'Estimate series cannot be used for Tax Invoice creation. Please select a valid Tax Invoice series.'
                );
            }
        }

        // HARD GUARD: Validate series & Tax Invoice hardening before allocating invoice number.
        const seriesCheck = validateSalesInvoiceHardening({
            linkedSoId,
            body: { ...body, creationRoute: body.creationRoute || creationAudit.creationRoute },
            headers: req.headers || {},
            idempotencyKey: idemKey,
            seriesDoc,
            isEstimateCreate,
            seriesResolved: true,
        });
        if (!seriesCheck.ok) {
            throw new ApiError(seriesCheck.status || httpStatus.BAD_REQUEST, seriesCheck.message);
        }

        const createPerm = isEstimateCreate ? 'sales.internal_sales.add' : 'sales.sales_invoices.add';
        if (!checkUserPermission(req.user, createPerm)) {
            throw new ApiError(httpStatus.FORBIDDEN, `Permission denied: ${createPerm} required`);
        }

        if (!invoiceNumber && body.seriesId && seriesDoc) {
            const numbering = await getNextNumberFromSeries(SalesInvoice, body.seriesId, fy, session);
            if (numbering) {
                sequenceNumber = numbering.sequenceNumber;
                displayInvoiceNumber = numbering.displayInvoiceNumber;
                invoiceNumber = displayInvoiceNumber; // Sync for module compatibility
            }
        }
        
        if (!invoiceNumber) {
            invoiceNumber = `SI-${Date.now()}`;
            displayInvoiceNumber = invoiceNumber;
        }
        
        const confirmedAt = new Date();
        const confirmationChannel = String(
            body.confirmationChannel || (body.invoiceConfirmation === true ? 'WEB_FINAL_CONFIRMATION' : '')
        ).trim().slice(0, 80);
        const resolvedDocumentKind = String(
            body.documentKind || (isEstimateCreate ? 'estimate' : 'tax_invoice')
        ).trim();

        const invData = {
            ...body,
            soId: linkedSoId || body.soId || null,
            invoiceNumber,
            displayInvoiceNumber,
            sequenceNumber,
            financialYear: fy,
            createdBy: req.user.id,
            createdByName: creationAudit.createdByName,
            creationSource: creationAudit.creationSource,
            creationRoute: creationAudit.creationRoute,
            sourceDocumentType: creationAudit.sourceDocumentType,
            sourceDocumentId: creationAudit.sourceDocumentId,
            sourceDocumentNumber: creationAudit.sourceDocumentNumber,
            idempotencyKey: idemKey || undefined,
            requestId: creationAudit.requestId,
            createdFromUserAgent: creationAudit.createdFromUserAgent,
            createdFromIp: creationAudit.createdFromIp,
            confirmedBy: req.user.id,
            confirmedAt,
            confirmationChannel,
            documentKind: resolvedDocumentKind,
            explicitInvoiceCreate: body.explicitInvoiceCreate === true,
            invoiceConfirmation: body.invoiceConfirmation === true,
            clientIp: creationAudit.clientIp,
            userAgent: creationAudit.userAgent,
            status: body.status || 'Confirmed',
            paymentStatus: 'Unpaid',
            numberLocked: body.status === 'Confirmed', // Auto-lock if confirmed
            gstApplicable:
                seriesDoc && (
                    seriesDoc.isEstimate === true
                    || seriesDoc.documentType === 'Estimate'
                    || seriesDoc.gstApplicable === false
                )
                    ? false
                    : body.gstApplicable !== false,
        };

        // Map Referral Details if present
        if (body.referralDetails) {
            invData.salespersonId = body.referralDetails.salespersonId || null;
            invData.distributorId = body.referralDetails.distributorId || null;
            invData.referralSource = body.referralDetails.sourceType || '';
            invData.incentiveApplicable = body.referralDetails.incentiveApplicable || false;
            invData.incentiveType = body.referralDetails.incentiveType || '';
            invData.incentiveValue = body.referralDetails.incentiveValue || 0;
            
            // Calculate incentive amount
            if (invData.incentiveApplicable && invData.incentiveType === 'Percentage of sales') {
                const taxable = Number(body.totalTaxableAmount) || 0;
                invData.incentiveAmount = Number(((taxable * invData.incentiveValue) / 100).toFixed(2));
            } else if (invData.incentiveApplicable && invData.incentiveType === 'Fixed amount per document') {
                invData.incentiveAmount = Number(invData.incentiveValue) || 0;
            }
        }

        // Bill To / Ship To document snapshots: inherit from the linked Sales Order, else Customer Master defaults.
        // Customer Master and Sales Order are only READ here. GST fields (billingState*, placeOfSupply, gstType) are untouched.
        {
            const addrSoId = linkedSoId || body.soId || null;
            const addrSo = addrSoId && mongoose.isValidObjectId(addrSoId)
                ? await SalesOrder.findById(addrSoId).lean().session(session)
                : null;
            const addrCustomerId = body.customerId || addrSo?.customerId || null;
            const addrCustomer = addrCustomerId && mongoose.isValidObjectId(addrCustomerId)
                ? await Customer.findById(addrCustomerId).lean().session(session)
                : null;
            Object.assign(invData, resolveInvoiceAddresses({ body, customer: addrCustomer, so: addrSo }));
        }

        // --- PHASE 2: GSTR-1 COMPLIANCE INJECTION ---
        // 1. Snapshot Item UQC/HSN for Table 12
        if (invData.items && invData.items.length > 0) {
            let totalCessAmount = 0;
            for (let i = 0; i < invData.items.length; i++) {
                const itm = invData.items[i];
                if (itm.itemId) {
                    const masterItem = await Item.findById(itm.itemId).session(session);
                    if (masterItem) {
                        itm.uqc = itm.uqc || masterItem.uqc || masterItem.uom || 'NOS-NUMBERS';
                        itm.hsnCode = itm.hsnCode || masterItem.hsnCode || '';
                        itm.cessRate = masterItem.cessRate || 0;
                        if(itm.cessRate > 0 && itm.taxableAmount > 0) {
                            itm.cessAmount = Number(((itm.taxableAmount * itm.cessRate) / 100).toFixed(2));
                            totalCessAmount += itm.cessAmount;
                            itm.totalAmount = Number((itm.totalAmount + itm.cessAmount).toFixed(2));
                        }
                    }
                }
            }
            if (totalCessAmount > 0) {
                invData.totalCessAmount = Number(totalCessAmount.toFixed(2));
                invData.grandTotal = Number((invData.grandTotal + totalCessAmount).toFixed(2));
                invData.roundedTotal = Math.round(invData.grandTotal);
            }
        }

        // 2. Map B2CL vs B2CS vs B2B — snapshot registration type from customer master
        const missingRegType = !invData.customerRegistrationType 
            || invData.customerRegistrationType === 'undefined'
            || invData.customerRegistrationType === 'null'
            || invData.customerRegistrationType.trim() === '';
            
        const missingPos = !invData.placeOfSupply || invData.placeOfSupply.trim() === '';

        if ((missingRegType || missingPos) && invData.customerId) {
            const customerMaster = await Customer.findById(invData.customerId).session(session);
            if (customerMaster) {
                if (missingRegType) {
                    invData.customerRegistrationType = customerMaster.gstRegistrationType || 'Consumer';
                    invData.exportCountry = customerMaster.exportCountry || '';
                }
                
                if (missingPos) {
                    if (customerMaster.defaultPlaceOfSupply && customerMaster.defaultPlaceOfSupply.trim()) {
                        invData.placeOfSupply = customerMaster.defaultPlaceOfSupply.trim();
                    } else if (customerMaster.gstNumber && customerMaster.gstNumber.trim().length >= 2) {
                        const code = customerMaster.gstNumber.substring(0, 2);
                        const stateMap = {
                            '01': 'Jammu and Kashmir', '02': 'Himachal Pradesh', '03': 'Punjab', '04': 'Chandigarh', '05': 'Uttarakhand', '06': 'Haryana',
                            '07': 'Delhi', '08': 'Rajasthan', '09': 'Uttar Pradesh', '10': 'Bihar', '11': 'Sikkim', '12': 'Arunachal Pradesh',
                            '13': 'Nagaland', '14': 'Manipur', '15': 'Mizoram', '16': 'Tripura', '17': 'Meghalaya', '18': 'Assam',
                            '19': 'West Bengal', '20': 'Jharkhand', '21': 'Odisha', '22': 'Chhattisgarh', '23': 'Madhya Pradesh', '24': 'Gujarat',
                            '25': 'Daman and Diu', '26': 'Dadra and Nagar Haveli and Daman and Diu', '27': 'Maharashtra', '29': 'Karnataka', '30': 'Goa',
                            '31': 'Lakshadweep', '32': 'Kerala', '33': 'Tamil Nadu', '34': 'Puducherry', '35': 'Andaman and Nicobar Islands',
                            '36': 'Telangana', '37': 'Andhra Pradesh', '38': 'Ladakh', '97': 'Other Territory'
                        };
                        const stateName = stateMap[code] || customerMaster.state || '';
                        invData.placeOfSupply = stateName ? `${code}-${stateName}` : code;
                    } else if (customerMaster.billingStateCode && customerMaster.state) {
                        invData.placeOfSupply = `${customerMaster.billingStateCode}-${customerMaster.state}`;
                    }
                }
            }
        }
        if (!invData.soId) {
            delete invData.soId;
        }

        // --- PHASE 1.5: FORCE DATA CONSISTENCY ---
        // 1. Ensure invoiceDate is a Date object
        if (invData.invoiceDate) {
            invData.invoiceDate = new Date(invData.invoiceDate);
        } else {
            invData.invoiceDate = new Date();
        }

        // 2. Recalculate Totals (Prevent 0 taxable amount bugs)
        if (invData.items && invData.items.length > 0) {
            const gstOn = invData.gstApplicable !== false;
            const isIGST = invData.gstType === 'IGST';
            let calcTotalTaxable = 0;
            let calcTotalQty = 0;
            let calcTotalCgst = 0;
            let calcTotalSgst = 0;
            let calcTotalIgst = 0;

            invData.items = invData.items.map(itm => {
                const qty = Number(itm.qty) || 0;
                const rate = Number(itm.rate) || 0;
                const discAmount = Number(itm.discountAmount) || 0;

                const taxable = (qty * rate) - discAmount;
                let gstRate = 0;
                let cgstRate = 0;
                let sgstRate = 0;
                let igstRate = 0;
                let cgst = 0;
                let sgst = 0;
                let igst = 0;

                if (gstOn) {
                    gstRate = Number(itm.gstRate) || (Number(itm.igstRate) || 0) || (Number(itm.cgstRate) || 0) * 2 || 18;
                    if (isIGST) {
                        igstRate = Number(itm.igstRate) || gstRate;
                        igst = (taxable * igstRate) / 100;
                    } else {
                        cgstRate = Number(itm.cgstRate) || gstRate / 2;
                        sgstRate = Number(itm.sgstRate) || gstRate / 2;
                        cgst = (taxable * cgstRate) / 100;
                        sgst = (taxable * sgstRate) / 100;
                    }
                }

                calcTotalTaxable += taxable;
                calcTotalQty += qty;
                calcTotalCgst += cgst;
                calcTotalSgst += sgst;
                calcTotalIgst += igst;

                return {
                    ...itm,
                    qty,
                    rate,
                    taxableAmount: taxable,
                    gstRate: gstOn ? gstRate : 0,
                    cgstRate: gstOn ? cgstRate : 0,
                    sgstRate: gstOn ? sgstRate : 0,
                    igstRate: gstOn ? igstRate : 0,
                    cgstAmount: Number(cgst.toFixed(2)),
                    sgstAmount: Number(sgst.toFixed(2)),
                    igstAmount: Number(igst.toFixed(2)),
                    totalAmount: Number((taxable + cgst + sgst + igst).toFixed(2)),
                };
            });

            const freight = Number(invData.freightAmount) || 0;
            let freightGst = 0;
            if (gstOn && freight > 0) {
                const freightGstRate = Number(invData.freightGstRate) || (invData.items[0]?.gstRate || 18);
                if (isIGST) {
                    const igstOnFreight = Math.round(freight * freightGstRate / 100 * 100) / 100;
                    calcTotalIgst += igstOnFreight;
                    freightGst = igstOnFreight;
                } else {
                    const cgstOnFreight = Math.round(freight * (freightGstRate / 2) / 100 * 100) / 100;
                    const sgstOnFreight = Math.round(freight * (freightGstRate / 2) / 100 * 100) / 100;
                    calcTotalCgst += cgstOnFreight;
                    calcTotalSgst += sgstOnFreight;
                    freightGst = Number((cgstOnFreight + sgstOnFreight).toFixed(2));
                }
            }

            const calcTotalGst = calcTotalCgst + calcTotalSgst + calcTotalIgst;
            invData.totalTaxableAmount = Number((calcTotalTaxable + freight).toFixed(2));
            invData.totalQty = calcTotalQty;
            invData.totalCgst = Number(calcTotalCgst.toFixed(2));
            invData.totalSgst = Number(calcTotalSgst.toFixed(2));
            invData.totalIgst = Number(calcTotalIgst.toFixed(2));
            invData.totalGst = Number(calcTotalGst.toFixed(2));
            invData.freightGstAmount = freightGst;
            invData.grandTotal = Number((invData.totalTaxableAmount + calcTotalGst).toFixed(2));
            invData.roundedTotal = Math.round(invData.grandTotal);
            invData.roundOff = Number((invData.roundedTotal - invData.grandTotal).toFixed(2));
        }

        if (invData.items && invData.items.length > 0 && invData.status !== 'Draft') {
            try {
                const gpResult = await enrichSalesItemsWithGp(invData.items, invData.invoiceDate || new Date());
                invData.items = gpResult.items;
                invData.totalCostValue = gpResult.invoiceTotals.totalCostValue;
                invData.totalGpAmount = gpResult.invoiceTotals.totalGpAmount;
                invData.totalGpPercent = gpResult.invoiceTotals.totalGpPercent;
                invData.gpSnapshotAt = new Date();
                invData.gpWarnings = (gpResult.invoiceTotals.gpWarnings || []).map((w) => `${w.itemCode}: ${w.warnings.join('; ')}`);
            } catch (gpErr) {
                console.warn('[GP] Sales invoice GP snapshot skipped:', gpErr.message);
            }
        }

        const isB2C = invData.customerRegistrationType === 'Unregistered' || invData.customerRegistrationType === 'Consumer';
        if (isB2C) {
            // August 2024 Portal Amendment: B2CL threshold is ₹1,00,000 for Interstate
            if (invData.gstType === 'IGST' && invData.grandTotal > 100000) {
                invData.customerRegistrationType = 'Consumer-B2CL';
            } else {
                invData.customerRegistrationType = 'Consumer-B2CS';
            }
        }

        // Stamp GST verification snapshot when client provided (never rewrites later from master alone)
        if (invData.gstVerificationSnapshot && typeof invData.gstVerificationSnapshot === 'object') {
            const snap = invData.gstVerificationSnapshot;
            invData.gstinUsed = snap.gstinUsed ?? invData.customerGstin ?? '';
            invData.gstLegalNameSnapshot = snap.gstLegalNameSnapshot || '';
            invData.gstTradeNameSnapshot = snap.gstTradeNameSnapshot || '';
            invData.gstStatusSnapshot = snap.gstStatusSnapshot || '';
            invData.gstStatusOnTransactionDate = snap.gstStatusOnTransactionDate || '';
            invData.gstRegistrationTypeSnapshot = snap.gstRegistrationTypeSnapshot || '';
            invData.gstTreatmentSnapshot = snap.gstTreatmentSnapshot || '';
            invData.gstr1CategorySnapshot = snap.gstr1CategorySnapshot || '';
            invData.cancellationDateSnapshot = snap.cancellationDateSnapshot || null;
            invData.verificationDateSnapshot = snap.verificationDateSnapshot || null;
            invData.verificationProviderSnapshot = snap.verificationProviderSnapshot || '';
            invData.gstHistoryId = snap.gstHistoryId || null;
            invData.gstDecisionReason = snap.decisionReason || snap.gstDecisionReason || '';
            invData.gstManualOverride = Boolean(snap.manualOverride || snap.gstManualOverride);
            invData.gstOverrideReason = snap.overrideReason || snap.gstOverrideReason || '';
            invData.gstApprovedBy = snap.approvedBy || snap.gstApprovedBy || null;
            invData.gstApprovedAt = snap.approvedAt || snap.gstApprovedAt || null;
            delete invData.gstVerificationSnapshot;
        } else if (!invData.gstr1CategorySnapshot) {
            if (isB2C || String(invData.customerRegistrationType || '').startsWith('Consumer')) {
                invData.gstTreatmentSnapshot = invData.gstTreatmentSnapshot || 'Unregistered';
                invData.gstr1CategorySnapshot = String(invData.customerRegistrationType).includes('B2CL') ? 'B2CL' : 'B2CS';
                invData.gstDecisionReason = invData.gstDecisionReason || 'Unregistered/Consumer classification at create';
            } else if (invData.customerGstin && String(invData.customerGstin).length === 15) {
                invData.gstinUsed = invData.customerGstin;
                invData.gstTreatmentSnapshot = invData.gstTreatmentSnapshot || 'Registered';
                invData.gstr1CategorySnapshot = 'B2B';
                invData.gstStatusOnTransactionDate = invData.gstStatusOnTransactionDate || 'Active';
                invData.gstDecisionReason = invData.gstDecisionReason || 'Default B2B snapshot from invoice GSTIN at create';
            }
        }
        // ---------------------------------------------

        const [invoice] = await SalesInvoice.create([invData], { session });

        const featureSettings = req.companyId
            ? await getCompanyFeatureSettings(req.companyId)
            : null;

        if (featureSettings?.sales?.enableBarcodeQr !== false) {
            try {
                await ensureInvoicePublicToken(invoice, req.companyId, session);
            } catch (tokenErr) {
                console.warn('[InvoiceBarcode] public token skipped:', tokenErr.message);
            }
        }

        // Stock and Ledger Logic
        const deductStock = !featureSettings || shouldDeductStockOnSales(featureSettings);
        if (deductStock && invoice.items && invoice.items.length > 0) {
            const stockItemIds = invoice.items.map((i) => i.itemId).filter(Boolean);
            const stockItemDocs = stockItemIds.length
                ? await Item.find({ _id: { $in: stockItemIds } }).session(session)
                : [];
            const stockItemById = new Map(stockItemDocs.map((d) => [d._id.toString(), d]));

            for (const iItem of invoice.items) {
                if (!iItem.itemId) continue;
                const itemDoc = stockItemById.get(iItem.itemId.toString());
                if (itemDoc) {
                    itemDoc.currentStock = (itemDoc.currentStock || 0) - iItem.qty;
                    await itemDoc.save({ session });

                    await StockLedger.create([{
                        date: invoice.invoiceDate || new Date(),
                        itemId: itemDoc._id,
                        itemCode: itemDoc.itemCode,
                        itemName: itemDoc.itemName,
                        itemGroup: itemDoc.itemCategory || '',
                        itemType: itemDoc.itemType || '',
                        uom: itemDoc.uom || iItem.uom || '',
                        transactionType: 'SALES_INVOICE',
                        voucherType: 'Sales Outward',
                        partyId: invoice.customerId,
                        partyModel: 'Customer',
                        partyName: invoice.customerName,
                        partyCode: invoice.customerCode || '',
                        referenceNo: invoice.invoiceNumber,
                        referenceId: invoice._id,
                        outQty: iItem.qty,
                        rate: iItem.rate,
                        amount: Math.round(iItem.qty * iItem.rate * 100) / 100,
                        runningStock: itemDoc.currentStock,
                        financialYear: fy,
                        createdBy: req.user.id
                    }], { session });
                }
            }
        }

        // Financial Ledger Posting
        const postLedger = !featureSettings || shouldPostSalesLedger(featureSettings);
        if (postLedger) {
            await postSalesInvoiceToLedger(invoice, req.user.id, session);
        }

        if (invoice.soId) {
            await recalculateSalesOrderBillingFromInvoices(invoice.soId, session);
        }

        if (invoice.totalGpAmount != null) {
            await logCostingAudit({
                action: 'SALES_GP_SNAPSHOT',
                salesInvoiceId: invoice._id,
                userId: req.user.id,
                details: {
                    totalGpAmount: invoice.totalGpAmount,
                    totalGpPercent: invoice.totalGpPercent,
                    totalCostValue: invoice.totalCostValue,
                },
            });
        }

        await AuditLog.create([{
            user: req.user.id,
            action: 'CREATE',
            module: 'SalesInvoice',
            resourceId: invoice._id,
            description: linkedSoId
                ? `Created Tax Invoice ${invoice.invoiceNumber} from Sales Order ${invoice.soNumber || linkedSoId}`
                : `Created Tax Invoice ${invoice.invoiceNumber}`,
            details: {
                soId: linkedSoId || null,
                soNumber: invoice.soNumber || null,
                invoiceNumber: invoice.invoiceNumber,
                seriesId: invoice.seriesId || null,
                idempotencyKey: idemKey || null,
                requestId: invoice.requestId || creationAudit.requestId,
                creationSource: invoice.creationSource || creationAudit.creationSource,
                creationRoute: invoice.creationRoute || creationAudit.creationRoute,
                createdByName: invoice.createdByName || creationAudit.createdByName,
                confirmedBy: invoice.confirmedBy || req.user.id,
                confirmedAt: invoice.confirmedAt || confirmedAt,
                confirmationChannel: invoice.confirmationChannel || confirmationChannel,
                documentKind: invoice.documentKind || resolvedDocumentKind,
                explicitInvoiceCreate: invoice.explicitInvoiceCreate,
                invoiceConfirmation: invoice.invoiceConfirmation,
                clientIp: invoice.clientIp || creationAudit.clientIp,
            },
            ipAddress: creationAudit.clientIp || extractClientIp(req),
            userAgent: creationAudit.userAgent || extractUserAgent(req),
        }], { session });

        await session.commitTransaction();
        const payload = { success: true, data: invoice, requestId: creationAudit.requestId };
        if (soOverInvoice?.overInvoiced) {
            payload.soOverInvoice = soOverInvoice;
            payload.warning =
                soOverInvoice.warnings?.[0]?.message ||
                'Warning: Invoice quantity exceeds Sales Order remaining quantity.';
        }
        await recordFromRequest(req, body, {
            action: SALES_DOC_AUDIT_ACTIONS.SI_CREATE,
            sourceModule: 'salesInvoice',
            creationSource: invoice.creationSource || creationAudit.creationSource,
            salesInvoiceId: invoice._id,
            invoiceNumber: invoice.displayInvoiceNumber || invoice.invoiceNumber,
            salesOrderId: invoice.soId || linkedSoId || null,
            salesOrderNumber: invoice.soNumber || creationAudit.sourceDocumentNumber || '',
            relatedInvoiceId: invoice._id,
            relatedInvoiceNumber: invoice.displayInvoiceNumber || invoice.invoiceNumber,
            idempotencyKey: idemKey || '',
            details: {
                creationRoute: invoice.creationRoute || creationAudit.creationRoute,
                confirmedBy: String(invoice.confirmedBy || req.user.id || ''),
                confirmedAt: (invoice.confirmedAt || confirmedAt).toISOString(),
                confirmationChannel: invoice.confirmationChannel || confirmationChannel,
                documentKind: invoice.documentKind || resolvedDocumentKind,
                explicitInvoiceCreate: invoice.explicitInvoiceCreate === true,
                invoiceConfirmation: invoice.invoiceConfirmation === true,
            },
        });
        if (invoice.soId) {
            const soAfter = await SalesOrder.findById(invoice.soId).select('status invoiceId soNumber').lean();
            await recordSoBillingRecalcIfChanged({
                req,
                body,
                before: soBillingBefore,
                after: soAfter,
                relatedInvoiceId: invoice._id,
                relatedInvoiceNumber: invoice.displayInvoiceNumber || invoice.invoiceNumber,
            });
        }
        res.status(httpStatus.CREATED).json(payload);

    } catch (error) {
        await session.abortTransaction();
        if (error?.code === 11000 && (req.body?.idempotencyKey || req.headers?.['idempotency-key'])) {
            const replayKey = String(req.body?.idempotencyKey || req.headers?.['idempotency-key'] || '').trim();
            if (replayKey) {
                const existingInv = await SalesInvoice.findOne({
                    idempotencyKey: replayKey,
                    isDeleted: { $ne: true },
                }).lean();
                if (existingInv && existingInv.status !== 'Cancelled') {
                    await recordFromRequest(req, req.body, {
                        action: SALES_DOC_AUDIT_ACTIONS.SI_IDEMPOTENT_REPLAY,
                        sourceModule: 'salesInvoice',
                        salesInvoiceId: existingInv._id,
                        invoiceNumber: existingInv.displayInvoiceNumber || existingInv.invoiceNumber,
                        salesOrderId: existingInv.soId || null,
                        salesOrderNumber: existingInv.soNumber || '',
                        idempotencyKey: replayKey,
                        details: { replay: true, via: 'duplicateKey' },
                    });
                    return res.status(httpStatus.OK).json({
                        success: true,
                        data: existingInv,
                        idempotentReplay: true,
                        requestId: req.salesRequestId || replayKey,
                    });
                }
            }
        }
        logger.error(`[createSalesInvoice] aborted: ${error.message}`, { stack: error.stack });
        throw error;
    } finally {
        clearInvoiceCreateInFlight(resolveSalesOrderId(req.body), req.salesRequestId);
        session.endSession();
    }
});

export const getSalesInvoices = asyncHandler(async (req, res) => {
    const { search, customerId, paymentStatus, paymentType, dateFrom, dateTo, limit = 50, page = 1, view, series } = req.query;
    console.log(`[SalesInvoices] Fetching with filter:`, { search, customerId, paymentStatus, series, view });
    
    const filter = { isDeleted: { $ne: true } };

    if (view === 'archived') {
        filter.isDeleted = true;
    }

    // Single value or multi-select (comma-separated / repeated query keys) → OR match via $in.
    if (paymentStatus) {
        const allowedPay = new Set(['Unpaid', 'Partially Paid', 'Paid', 'Cancelled']);
        const rawStatuses = Array.isArray(paymentStatus) ? paymentStatus : String(paymentStatus).split(',');
        const statuses = [...new Set(rawStatuses.map((s) => String(s || '').trim()).filter((s) => allowedPay.has(s)))];
        if (statuses.length === 1) filter.paymentStatus = statuses[0];
        else if (statuses.length > 1) filter.paymentStatus = { $in: statuses };
    }
    if (paymentType) filter.paymentType = paymentType;
    if (customerId) filter.customerId = customerId;
    if (req.query.status) filter.status = req.query.status;

    // Series Filter (Robust with Prefix Match)
    if (series && series !== 'All Series' && series !== '') {
        try {
            const seriesIdObj = new mongoose.Types.ObjectId(series);
            const seriesDoc = await InvoiceSeries.findById(seriesIdObj);
            
            const orConditions = [{ seriesId: seriesIdObj }];
            if (seriesDoc?.prefix) {
                // If the prefix has a slash (like JU/SALES "26-27/"), match it exactly.
                // If it doesn't (like ESTIMATE "26-27"), match it but ensure it's NOT followed by a slash to avoid collision.
                const escapedPrefix = seriesDoc.prefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
                if (seriesDoc.prefix.endsWith('/')) {
                    orConditions.push({ invoiceNumber: { $regex: `^${escapedPrefix}`, $options: 'i' } });
                } else {
                    // Match prefix but ensure next char is NOT a slash
                    orConditions.push({ invoiceNumber: { $regex: `^${escapedPrefix}[^/]`, $options: 'i' } });
                }
            }
            filter.$and = filter.$and || [];
            filter.$and.push({ $or: orConditions });
        } catch (e) {
            console.warn(`[SalesInvoices] Series Filter Error:`, e.message);
        }
    }

    if (req.query.financialYear) {
        filter.financialYear = req.query.financialYear;
    }

    if (req.query.estimateOnly === 'true') {
        const estimateSeriesIds = await InvoiceSeries.find({
            $or: [{ isEstimate: true }, { documentType: 'Estimate' }],
        }).distinct('_id');
        filter.$and = filter.$and || [];
        filter.$and.push({ seriesId: { $in: estimateSeriesIds } });
    }

    // Credit/Debit Note linking: tax invoices only (exclude Estimate series)
    if (req.query.excludeEstimates === 'true') {
        const estimateSeriesIds = await InvoiceSeries.find({
            $or: [{ isEstimate: true }, { documentType: 'Estimate' }],
        }).distinct('_id');
        filter.$and = filter.$and || [];
        filter.$and.push({
            $or: [
                { seriesId: { $nin: estimateSeriesIds } },
                { seriesId: null },
                { seriesId: { $exists: false } },
            ],
        });
    }

    // Sales Invoice list: keep Credit/Debit Note / Delivery Challan out of this module's listing
    // (they have dedicated routes). Does not affect Estimate series visibility.
    if (req.query.excludeNoteDocs === 'true') {
        const noteSeriesIds = await InvoiceSeries.find({
            documentType: { $in: ['Credit Note', 'Debit Note', 'Delivery Challan'] },
        }).distinct('_id');
        if (noteSeriesIds.length) {
            filter.$and = filter.$and || [];
            filter.$and.push({
                $or: [
                    { seriesId: { $nin: noteSeriesIds } },
                    { seriesId: null },
                    { seriesId: { $exists: false } },
                ],
            });
        }
    }

    if (search) {
        filter.$and = filter.$and || [];
        filter.$and.push({
            $or: [
                { invoiceNumber: { $regex: search, $options: 'i' } },
                { customerName: { $regex: search, $options: 'i' } },
            ]
        });
    }

    if (dateFrom || dateTo) {
        filter.invoiceDate = {};
        if (dateFrom) filter.invoiceDate.$gte = new Date(dateFrom);
        if (dateTo) filter.invoiceDate.$lte = new Date(dateTo);
    }

    console.log(`[SalesInvoices] Final MongoDB Filter:`, JSON.stringify(filter));

    const skip = (Number(page) - 1) * Number(limit);
    const [invoices, total] = await Promise.all([
        SalesInvoice.find(filter)
            .populate('seriesId', 'seriesName isEstimate documentType')
            .populate('createdBy', 'name mobile')
            .sort({ invoiceDate: -1 })
            .skip(skip)
            .limit(Number(limit)),
        SalesInvoice.countDocuments(filter),
    ]);
   res.json({ success: true, invoices, total });
});

export const getSalesInvoiceCreationAudit = asyncHandler(async (req, res) => {
    const {
        invoiceNumber,
        user,
        createdBy,
        soNumber,
        dateFrom,
        dateTo,
        creationSource,
        limit = 50,
        page = 1,
    } = req.query;
    const filter = { isDeleted: { $ne: true } };
    if (invoiceNumber) {
        const q = String(invoiceNumber).trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        filter.$or = [
            { invoiceNumber: new RegExp(q, 'i') },
            { displayInvoiceNumber: new RegExp(q, 'i') },
            { originalInvoiceNumber: new RegExp(q, 'i') },
        ];
    }
    if (soNumber) {
        filter.soNumber = new RegExp(String(soNumber).trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
    }
    if (creationSource) filter.creationSource = String(creationSource).trim();
    const userQ = String(user || createdBy || '').trim();
    if (userQ) {
        filter.createdByName = new RegExp(userQ.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
    }
    if (dateFrom || dateTo) {
        filter.createdAt = {};
        if (dateFrom) filter.createdAt.$gte = new Date(dateFrom);
        if (dateTo) {
            const end = new Date(dateTo);
            if (!String(dateTo).includes('T')) end.setHours(23, 59, 59, 999);
            filter.createdAt.$lte = end;
        }
    }
    const skip = (Number(page) - 1) * Number(limit);
    const [rows, total] = await Promise.all([
        SalesInvoice.find(filter)
            .select('invoiceNumber displayInvoiceNumber createdBy createdByName createdAt creationSource creationRoute sourceDocumentType sourceDocumentNumber soId soNumber requestId idempotencyKey grandTotal customerName')
            .populate('createdBy', 'name username')
            .sort({ createdAt: -1 })
            .skip(skip)
            .limit(Math.min(200, Number(limit) || 50))
            .lean(),
        SalesInvoice.countDocuments(filter),
    ]);
    const data = rows.map((inv) => ({
        _id: inv._id,
        invoiceNumber: inv.invoiceNumber,
        createdBy: inv.createdByName || inv.createdBy?.name || '',
        createdById: inv.createdBy?._id || inv.createdBy || null,
        createdAt: inv.createdAt,
        source: inv.creationSource || '',
        creationRoute: inv.creationRoute || '',
        soNumber: inv.soNumber || inv.sourceDocumentNumber || '',
        soId: inv.soId || null,
        requestId: inv.requestId || '',
        idempotencyKey: inv.idempotencyKey || '',
        customerName: inv.customerName || '',
        grandTotal: inv.grandTotal,
    }));
    res.json({ success: true, data, total });
});

export const getSalesInvoiceById = asyncHandler(async (req, res) => {
    const inv = await SalesInvoice.findById(req.params.id)
        .populate('seriesId')
        .populate('createdBy', 'name mobile');
        
    if (!inv) throw new ApiError(httpStatus.NOT_FOUND, 'Sales Invoice not found');
    if (inv.isDeleted) throw new ApiError(httpStatus.NOT_FOUND, 'Sales Invoice not found');

    let ledger = await AccountLedger.findOne({ 
        referenceId: inv.customerId, 
        referenceModel: 'Customer' 
    });

    const data = inv.toObject();
    if (ledger) {
        data.customerLedgerId = ledger._id;
        data.customerLedgerName = ledger.name;
    }

    res.json({ success: true, data });
});

export const recordPayment = asyncHandler(async (req, res) => {
    const inv = await SalesInvoice.findById(req.params.id);
    if (!inv) throw new ApiError(httpStatus.NOT_FOUND, 'Invoice not found');
    if (inv.status === 'Cancelled') throw new ApiError(httpStatus.BAD_REQUEST, 'Cannot pay a cancelled invoice');

    const { amountPaid, paymentDate, paymentMode, reference, remarks } = req.body;
    const amt = Number(amountPaid);
    if (!amt || amt <= 0) throw new ApiError(httpStatus.BAD_REQUEST, 'Amount must be positive');

    inv.payments.push({ amountPaid: amt, paymentDate: paymentDate || new Date(), paymentMode: paymentMode || 'Cash', reference: reference || '', remarks: remarks || '', recordedBy: req.user.id });
    inv.paidAmount = Math.round((inv.paidAmount + amt) * 100) / 100;

    if (inv.paidAmount >= inv.roundedTotal) inv.paymentStatus = 'Paid';
    else if (inv.paidAmount > 0) inv.paymentStatus = 'Partially Paid';

    inv.updatedBy = req.user.id;
    await inv.save();
    res.json({ success: true, data: inv });
});

export const restoreSalesInvoice = asyncHandler(async (req, res) => {
    const session = await mongoose.startSession();
    session.startTransaction();
    try {
        const inv = await SalesInvoice.findById(req.params.id).session(session);
        if (!inv) throw new ApiError(httpStatus.NOT_FOUND, 'Invoice not found');
        if (inv.status !== 'Cancelled') throw new ApiError(httpStatus.BAD_REQUEST, 'Invoice is not cancelled');
        const soBillingBeforeRestore = inv.soId
            ? snapshotSalesOrderBillingLink(await SalesOrder.findById(inv.soId).select('status invoiceId soNumber').lean())
            : null;

        inv.status = 'Confirmed';
        inv.paymentStatus = 'Unpaid';
        inv.updatedBy = req.user.id;
        
        // Re-create stock ledger entries
        if (inv.items && inv.items.length > 0) {
            for (const iItem of inv.items) {
                if (!iItem.itemId) continue;
                const itemDoc = await Item.findById(iItem.itemId).session(session);
                if (itemDoc) {
                    itemDoc.currentStock = (itemDoc.currentStock || 0) - iItem.qty;
                    await itemDoc.save({ session });

                    await StockLedger.create([{
                        date: inv.invoiceDate || new Date(),
                        itemId: itemDoc._id,
                        itemCode: itemDoc.itemCode,
                        itemName: itemDoc.itemName,
                        itemGroup: itemDoc.itemCategory || '',
                        itemType: itemDoc.itemType || '',
                        uom: itemDoc.uom || iItem.uom || '',
                        transactionType: 'SALES_INVOICE',
                        voucherType: 'Sales Outward',
                        partyId: inv.customerId,
                        partyModel: 'Customer',
                        partyName: inv.customerName,
                        partyCode: inv.customerCode || '',
                        referenceNo: inv.invoiceNumber,
                        referenceId: inv._id,
                        outQty: iItem.qty,
                        rate: iItem.rate,
                        amount: Math.round(iItem.qty * iItem.rate * 100) / 100,
                        runningStock: itemDoc.currentStock,
                        financialYear: fy,
                        createdBy: req.user.id
                    }], { session });

                    await recalculateStockLedger(itemDoc._id, session);
                }
            }
        }

        await postSalesInvoiceToLedger(inv, req.user.id, session);
        await inv.save({ session });

        if (inv.soId) {
            await recalculateSalesOrderBillingFromInvoices(inv.soId, session);
        }

        await session.commitTransaction();
        await recordFromRequest(req, req.body, {
            action: SALES_DOC_AUDIT_ACTIONS.SI_RESTORE,
            sourceModule: 'salesInvoice',
            salesInvoiceId: inv._id,
            invoiceNumber: inv.displayInvoiceNumber || inv.invoiceNumber,
            salesOrderId: inv.soId || null,
            salesOrderNumber: inv.soNumber || '',
        });
        if (inv.soId) {
            const soAfter = await SalesOrder.findById(inv.soId).select('status invoiceId soNumber').lean();
            await recordSoBillingRecalcIfChanged({
                req,
                body: req.body,
                before: soBillingBeforeRestore,
                after: soAfter,
                relatedInvoiceId: inv._id,
                relatedInvoiceNumber: inv.displayInvoiceNumber || inv.invoiceNumber,
            });
        }
        res.json({ success: true, data: inv, requestId: req.salesRequestId });
    } catch (error) {
        await session.abortTransaction();
        throw error;
    } finally {
        session.endSession();
    }
});

export const cancelSalesInvoice = asyncHandler(async (req, res) => {
    assertSalesInvoiceAdminAction(req.user, 'cancel');

    const {
        reason,
        ewayBillCancelStatus,
        ewayBillCancelRef,
        ewayBillCancelDate,
    } = req.body;
    if (!reason || !String(reason).trim()) {
        throw new ApiError(httpStatus.BAD_REQUEST, 'Cancellation reason is required');
    }

    const session = await mongoose.startSession();
    session.startTransaction();
    try {
        const inv = await SalesInvoice.findById(req.params.id).session(session);
        if (!inv) throw new ApiError(httpStatus.NOT_FOUND, 'Invoice not found');
        if (inv.isDeleted) throw new ApiError(httpStatus.BAD_REQUEST, 'Cannot cancel a deleted invoice');
        if (inv.status === 'Cancelled') throw new ApiError(httpStatus.BAD_REQUEST, 'Invoice is already cancelled');
        const soBillingBeforeCancel = inv.soId
            ? snapshotSalesOrderBillingLink(await SalesOrder.findById(inv.soId).select('status invoiceId soNumber').lean())
            : null;

        if (inv.paidAmount > 0) {
            throw new ApiError(httpStatus.BAD_REQUEST, 'Cannot cancel with payments recorded. Please delete payments first.');
        }

        const ewayDoc = await EwayBill.findOne({ salesInvoiceId: inv._id }).session(session).lean();
        const hasEwayBill = !!ewayDoc && ewayDoc.status !== 'Cancelled';

        const oldStatus = inv.status;
        const invoiceNo = inv.invoiceNumber;

        inv.status = 'Cancelled';
        inv.paymentStatus = 'Cancelled';
        inv.cancelReason = String(reason).trim();
        inv.cancelledAt = new Date();
        inv.cancelledBy = req.user.id;
        if (ewayBillCancelStatus) inv.ewayBillCancelStatus = ewayBillCancelStatus;
        if (ewayBillCancelRef) inv.ewayBillCancelRef = String(ewayBillCancelRef).trim();
        if (ewayBillCancelDate) inv.ewayBillCancelDate = new Date(ewayBillCancelDate);
        inv.updatedBy = req.user.id;
        await inv.save({ session });

        await rollbackStockLedger(inv._id, session);
        await reverseInvoiceLedgerImpact(invoiceNo, session);

        await AuditLog.create([{
            user: req.user.id,
            action: 'CANCEL',
            module: 'SalesInvoice',
            resourceId: inv._id,
            description: `CANCELLED Sales Invoice ${invoiceNo}. Reason: ${reason}. NUMBER PERMANENTLY BLOCKED.`,
            details: {
                reason,
                invoiceNo,
                previousStatus: oldStatus,
                hasEwayBill,
                ewayBillStatus: ewayDoc?.status || null,
                ewayBillNo: ewayDoc?.ewayBillNo || '',
                ewayBillCancelStatus: inv.ewayBillCancelStatus,
                ewayBillCancelRef: inv.ewayBillCancelRef,
                ewayBillCancelDate: inv.ewayBillCancelDate,
            },
            ipAddress: req.ip,
            userAgent: req.headers['user-agent'],
        }], { session });

        if (inv.soId) {
            await recalculateSalesOrderBillingFromInvoices(inv.soId, session);
        }

        await session.commitTransaction();
        await recordFromRequest(req, req.body, {
            action: SALES_DOC_AUDIT_ACTIONS.SI_CANCEL,
            sourceModule: 'salesInvoice',
            salesInvoiceId: inv._id,
            invoiceNumber: invoiceNo,
            salesOrderId: inv.soId || null,
            salesOrderNumber: inv.soNumber || '',
            details: { reason },
        });
        if (inv.soId) {
            const soAfter = await SalesOrder.findById(inv.soId).select('status invoiceId soNumber').lean();
            await recordSoBillingRecalcIfChanged({
                req,
                body: req.body,
                before: soBillingBeforeCancel,
                after: soAfter,
                relatedInvoiceId: inv._id,
                relatedInvoiceNumber: invoiceNo,
            });
        }
        res.json({
            success: true,
            data: inv,
            hasEwayBill,
            requestId: req.salesRequestId,
            message: `Invoice ${invoiceNo} cancelled. This number will not be reused.`,
        });
    } catch (error) {
        await session.abortTransaction();
        throw error;
    } finally {
        session.endSession();
    }
});

export const deleteSalesInvoice = asyncHandler(async (req, res) => {
    const { reason } = req.body;
    if (!reason || !String(reason).trim()) {
        throw new ApiError(httpStatus.BAD_REQUEST, 'Deletion reason is required for administrative tracking');
    }

    const session = await mongoose.startSession();
    session.startTransaction();
    try {
        const inv = await SalesInvoice.findById(req.params.id).session(session);
        if (!inv) throw new ApiError(httpStatus.NOT_FOUND, 'Invoice not found');
        if (inv.isDeleted) throw new ApiError(httpStatus.BAD_REQUEST, 'Invoice is already deleted');
        const soBillingBeforeDelete = inv.soId
            ? snapshotSalesOrderBillingLink(await SalesOrder.findById(inv.soId).select('status invoiceId soNumber').lean())
            : null;

        // Backend-verified Estimate series only (never trust frontend listMode / documentType).
        let seriesDoc = null;
        if (inv.seriesId) {
            seriesDoc = await InvoiceSeries.findById(inv.seriesId).session(session);
        }
        const isEstimateDoc = isVerifiedEstimateSeries(seriesDoc);
        assertSalesInvoiceAdminAction(req.user, 'delete', { isEstimate: isEstimateDoc });

        const invoiceNo = inv.invoiceNumber;
        const displayNo = inv.displayInvoiceNumber || invoiceNo;
        const deleteReason = String(reason).trim();

        if (inv.paidAmount > 0 || (inv.payments && inv.payments.length > 0)) {
            throw new ApiError(
                httpStatus.BAD_REQUEST,
                `${isEstimateDoc ? 'Estimate' : 'Invoice'} ${invoiceNo} cannot be deleted because payments are linked.`,
            );
        }

        // Estimate-only exception: any sequence may be deleted; gaps allowed; later numbers unchanged.
        // Non-Estimate series keep the existing latest-number-only rule unchanged.
        if (inv.seriesId && !isEstimateDoc) {
            const fy = inv.financialYear;
            const lastSeq = await getLatestSequenceNumber(SalesInvoice, inv.seriesId, fy, session);
            const thisSeq = inv.sequenceNumber || extractSequenceNumber(
                seriesDoc?.prefix || '',
                displayNo
            );

            if (thisSeq < lastSeq) {
                throw new ApiError(
                    httpStatus.BAD_REQUEST,
                    `Only the latest invoice in the series can be deleted to reuse its number. ` +
                    `Invoice ${invoiceNo} is not the latest (latest sequence: ${lastSeq}). Use Cancel instead to permanently block this number.`
                );
            }
        }

        await rollbackStockLedger(inv._id, session);
        await reverseInvoiceLedgerImpact(invoiceNo, session);

        inv.originalInvoiceNumber = invoiceNo;
        inv.isDeleted = true;
        inv.deletedAt = new Date();
        inv.deletedBy = req.user.id;
        inv.deleteReason = deleteReason;
        inv.updatedBy = req.user.id;

        const renamedNumber = `${invoiceNo}-DEL-${Date.now()}`;
        inv.invoiceNumber = renamedNumber;
        if (inv.displayInvoiceNumber) {
            inv.displayInvoiceNumber = `${displayNo}-DEL-${Date.now()}`;
        }

        await inv.save({ session });

        if (inv.seriesId) {
            await recomputeSeriesState(SalesInvoice, inv.seriesId, session);
        }

        const convertedRef = !!(inv.soId || inv.soNumber);
        const auditDetails = isEstimateDoc
            ? {
                documentType: 'Estimate',
                reason: deleteReason,
                originalNumber: invoiceNo,
                displayNumber: displayNo,
                renamedTo: renamedNumber,
                seriesId: inv.seriesId,
                seriesName: seriesDoc?.seriesName || seriesDoc?.name || '',
                sequenceNumber: inv.sequenceNumber,
                estimateDate: inv.invoiceDate,
                customer: inv.customerName || '',
                customerId: inv.customerId || null,
                amount: inv.roundedTotal ?? inv.grandTotal ?? 0,
                companyId: inv.companyId || null,
                financialYear: inv.financialYear || '',
                laterNumberGapAllowed: true,
                converted: convertedRef,
                conversionReference: convertedRef
                    ? { soId: inv.soId || null, soNumber: inv.soNumber || null }
                    : null,
                previousStatus: inv.status,
                softDelete: true,
            }
            : {
                reason: deleteReason,
                originalNumber: invoiceNo,
                renamedTo: renamedNumber,
                seriesId: inv.seriesId,
                sequenceNumber: inv.sequenceNumber,
            };

        await AuditLog.create([{
            user: req.user.id,
            action: 'DELETE',
            module: isEstimateDoc ? 'Estimate' : 'SalesInvoice',
            resourceId: inv._id,
            description: isEstimateDoc
                ? `DELETED Estimate ${invoiceNo}. Later Estimate numbers remain unchanged; numbering gap allowed. Reason: ${deleteReason}.`
                : `DELETED Sales Invoice ${invoiceNo}. Reason: ${deleteReason}. NUMBER FREED FOR REUSE WHEN LATEST.`,
            details: auditDetails,
            ipAddress: extractClientIp(req),
            userAgent: extractUserAgent(req),
        }], { session });

        if (inv.soId) {
            // Billing summary only — does not delete or alter SO document / GST / stock.
            await recalculateSalesOrderBillingFromInvoices(inv.soId, session);
        }

        await session.commitTransaction();
        await recordFromRequest(req, req.body, {
            action: SALES_DOC_AUDIT_ACTIONS.SI_DELETE,
            sourceModule: 'salesInvoice',
            salesInvoiceId: inv._id,
            invoiceNumber: invoiceNo,
            salesOrderId: inv.soId || null,
            salesOrderNumber: inv.soNumber || '',
            details: { reason: deleteReason, documentType: isEstimateDoc ? 'Estimate' : 'SalesInvoice' },
        });
        if (inv.soId) {
            const soAfter = await SalesOrder.findById(inv.soId).select('status invoiceId soNumber').lean();
            await recordSoBillingRecalcIfChanged({
                req,
                body: req.body,
                before: soBillingBeforeDelete,
                after: soAfter,
                relatedInvoiceId: inv._id,
                relatedInvoiceNumber: invoiceNo,
            });
        }
        res.json({
            success: true,
            requestId: req.salesRequestId,
            documentType: isEstimateDoc ? 'Estimate' : 'SalesInvoice',
            converted: convertedRef,
            conversionWarning: convertedRef
                ? 'This Estimate has been converted. Deleting it will not delete or alter the linked Sales Order, Invoice, Delivery Challan or other downstream document.'
                : null,
            conversionReference: convertedRef
                ? { soId: inv.soId || null, soNumber: inv.soNumber || null }
                : null,
            message: isEstimateDoc
                ? `Estimate deleted successfully. Later Estimate numbers remain unchanged.`
                : `Invoice ${invoiceNo} deleted successfully. The number is now available for the next entry when it was the latest.`,
        });
    } catch (error) {
        await session.abortTransaction();
        throw error;
    } finally {
        session.endSession();
    }
});

/**
 * Preview Draft Invoices for Cleanup
 */
export const cleanupPreviewDraftInvoices = asyncHandler(async (req, res) => {
    const { financialYear, seriesId, search } = req.query;
    if (!financialYear && !seriesId && !search) {
        throw new ApiError(httpStatus.BAD_REQUEST, 'Financial Year, Series ID, or Search term are required');
    }

    // Build query
    let query = {};
    if (search) {
        query.invoiceNumber = { $regex: search, $options: 'i' };
    } else {
        query.financialYear = financialYear;
        query.seriesId = seriesId;
    }

    // Find all invoices in this scope (including soft-deleted ones)
    const invoices = await SalesInvoice.find(query).sort({ invoiceNumber: 1 });

    console.log(`🔍 [CleanupScan] Query=${JSON.stringify(query)} Found=${invoices.length}`);
    const eligible = [];
    const blocked = [];

    for (const inv of invoices) {
        const reasons = [];

        // Rule 1: Must be Draft
        if (inv.status !== 'Draft') {
            reasons.push(`Status is ${inv.status} (Not Draft)`);
        }

        // Rule 2: No payments
        if (inv.paidAmount > 0 || (inv.payments && inv.payments.length > 0)) {
            reasons.push('Payments are linked to this invoice');
        }

        // Rule 3: No Stock impact
        const stockEntries = await StockLedger.countDocuments({ referenceId: inv._id });
        if (stockEntries > 0) {
            reasons.push('Stock ledger entries exist for this invoice');
        }

        // Rule 4: No Accounting impact
        const voucher = await Voucher.countDocuments({ voucherNo: inv.invoiceNumber });
        if (voucher > 0) {
            reasons.push('Accounting voucher exists for this invoice');
        }

        if (reasons.length === 0) {
            eligible.push({
                _id: inv._id,
                invoiceNumber: inv.invoiceNumber,
                customerName: inv.customerName,
                grandTotal: inv.grandTotal,
                invoiceDate: inv.invoiceDate
            });
        } else {
            blocked.push({
                _id: inv._id,
                invoiceNumber: inv.invoiceNumber,
                customerName: inv.customerName,
                reasons
            });
        }
    }

    res.json({
        success: true,
        data: {
            seriesName: seriesDoc?.seriesName || 'Unknown',
            prefix: seriesDoc?.prefix || '',
            eligible,
            blocked
        }
    });
});

/**
 * Execute Hard Delete on Eligible Draft Invoices
 */
export const executeCleanupDraftInvoices = asyncHandler(async (req, res) => {
    const { financialYear, seriesId, invoiceIds } = req.body;

    if (!financialYear || !seriesId || !Array.isArray(invoiceIds) || invoiceIds.length === 0) {
        throw new ApiError(httpStatus.BAD_REQUEST, 'Invalid request data');
    }

    // Role check (Admin only)
    if (req.user.roleName !== 'superadmin' && req.user.roleName !== 'admin') {
        throw new ApiError(httpStatus.FORBIDDEN, 'Only administrators can perform cleanup');
    }

    const session = await mongoose.startSession();
    session.startTransaction();

    try {
        // Double check eligibility before delete
        const invoices = await SalesInvoice.find({
            _id: { $in: invoiceIds },
            financialYear,
            seriesId,
            status: 'Draft',
            isDeleted: { $ne: true }
        }).session(session);

        const verifiedIds = [];
        const deletedNumbers = [];

        for (const inv of invoices) {
            // Check stock/accounting again inside transaction
            const stockEntries = await StockLedger.countDocuments({ referenceId: inv._id }).session(session);
            const voucher = await Voucher.countDocuments({ voucherNo: inv.invoiceNumber }).session(session);
            
            if (stockEntries === 0 && voucher === 0 && inv.paidAmount === 0) {
                verifiedIds.push(inv._id);
                deletedNumbers.push(inv.invoiceNumber);
            }
        }

        if (verifiedIds.length === 0) {
            throw new ApiError(httpStatus.BAD_REQUEST, 'No eligible invoices found for deletion after verification');
        }

        // Perform Hard Delete
        await SalesInvoice.deleteMany({ _id: { $in: verifiedIds } }).session(session);

        // Reset numbering
        const newCurrentNumber = await recomputeSeriesState(seriesId, session);

        // Audit Log
        await AuditLog.create([{
            user: req.user.id,
            action: 'CLEANUP_DELETE',
            module: 'SalesInvoice',
            description: `Admin Cleanup: Permanently deleted ${verifiedIds.length} draft invoices for FY ${financialYear}. Numbering reset to ${newCurrentNumber}.`,
            details: {
                deletedInvoices: deletedNumbers,
                seriesId,
                financialYear,
                newCurrentNumber
            },
            ipAddress: req.ip,
            userAgent: req.headers['user-agent']
        }], { session });

        await session.commitTransaction();
        res.json({
            success: true,
            message: `Successfully deleted ${verifiedIds.length} draft invoices. Series numbering has been reset.`,
            data: { newCurrentNumber }
        });

    } catch (error) {
        await session.abortTransaction();
        throw error;
    } finally {
        session.endSession();
    }
});

/**
 * FORCE Cleanup an individual invoice (even if Confirmed)
 * This rolls back stock, reverses ledger and hardnd-deletes the record.
 */
export const forceCleanupInvoice = asyncHandler(async (req, res) => {
    const { id } = req.params;
    const { reason } = req.body;

    if (!reason) throw new ApiError(httpStatus.BAD_REQUEST, 'Reason is required for force cleanup');

    const session = await mongoose.startSession();
    session.startTransaction();

    try {
        const inv = await SalesInvoice.findById(id).session(session);
        if (!inv) throw new ApiError(httpStatus.NOT_FOUND, 'Invoice not found');

        const seriesId = inv.seriesId;
        const oldNumber = inv.invoiceNumber;

        // 1. Rollback Stock
        await rollbackStockLedger(inv._id, session);

        // 2. Reverse Ledger
        await reverseInvoiceLedgerImpact(oldNumber, session);

        // 3. Delete Vouchers / Ledger entries (Cleanup orphans)
        await Voucher.deleteMany({ voucherNo: oldNumber }).session(session);
        await LedgerEntry.deleteMany({ voucherNo: oldNumber }).session(session);

        // 4. Hard Delete
        await inv.deleteOne({ session });

        // 5. Audit Log
        await AuditLog.create([{
            user: req.user.id,
            action: 'FORCE_CLEANUP',
            module: 'SalesInvoice',
            resourceId: id,
            description: `Admin FORCE CLEANUP: Hard-deleted invoice ${oldNumber} with stock/ledger rollback.`,
            details: { reason, originalData: inv },
            ipAddress: req.ip,
            userAgent: req.headers['user-agent']
        }], { session });

        // 6. Recompute Series
        if (seriesId) {
            await recomputeSeriesState(seriesId, session);
        }

        await session.commitTransaction();
        res.send(new ApiResponse(httpStatus.OK, null, `Invoice ${oldNumber} hard-deleted.`));
    } catch (error) {
        await session.abortTransaction();
        throw error;
    } finally {
        session.endSession();
    }
});

/**
 * ADMIN ONLY: Renumber a single unlocked invoice
 * Optionally reflows all subsequent invoices in the same series/FY
 */
export const renumberInvoice = asyncHandler(async (req, res) => {
    const { id } = req.params;
    const { newDisplayNumber, reason, reflowRemaining = false } = req.body;

    if (!newDisplayNumber || !reason) {
        throw new ApiError(httpStatus.BAD_REQUEST, 'New number and reason are required');
    }

    const session = await mongoose.startSession();
    session.startTransaction();
    try {
        const inv = await SalesInvoice.findById(id).session(session);
        if (!inv) throw new ApiError(httpStatus.NOT_FOUND, 'Invoice not found');
        if (inv.numberLocked) throw new ApiError(httpStatus.BAD_REQUEST, 'Invoice is locked and cannot be renumbered');

        const series = await InvoiceSeries.findById(inv.seriesId).session(session);
        if (!series) throw new ApiError(httpStatus.NOT_FOUND, 'Series not found');

        const oldNumber = inv.invoiceNumber;
        const newSeq = extractSequenceNumber(series.prefix, newDisplayNumber);
        
        // 1. Update Target Invoice
        inv.renumberHistory.push({
            oldNumber: inv.displayInvoiceNumber || inv.invoiceNumber,
            newNumber: newDisplayNumber,
            reason: reason + (reflowRemaining ? ' (with Auto-Reflow)' : ''),
            changedBy: req.user.id
        });
        inv.sequenceNumber = newSeq;
        inv.displayInvoiceNumber = newDisplayNumber;
        inv.invoiceNumber = newDisplayNumber;
        await inv.save({ session });

        // Update References
        await StockLedger.updateMany({ referenceId: inv._id }, { referenceNo: newDisplayNumber }).session(session);
        await Voucher.updateMany({ voucherNo: oldNumber }, { voucherNo: newDisplayNumber }).session(session);
        await LedgerEntry.updateMany({ voucherNo: oldNumber }, { voucherNo: newDisplayNumber }).session(session);

        // 2. Optional Reflow
        let reflowCount = 0;
        if (reflowRemaining) {
            const subsequentInvoices = await SalesInvoice.find({
                seriesId: inv.seriesId,
                financialYear: inv.financialYear,
                _id: { $ne: inv._id },
                invoiceDate: { $gte: inv.invoiceDate },
                isDeleted: { $ne: true }
            }).sort({ invoiceDate: 1, createdAt: 1 }).session(session);

            let nextSeq = newSeq + 1;
            for (const other of subsequentInvoices) {
                // Skip if it's already in the correct sequence (optional optimization)
                const targetNum = formatInvoiceNumber(series.prefix, nextSeq, series.padLength || 2);
                if (other.invoiceNumber !== targetNum) {
                    const oOldNum = other.invoiceNumber;
                    other.renumberHistory.push({
                        oldNumber: other.displayInvoiceNumber || other.invoiceNumber,
                        newNumber: targetNum,
                        reason: `Auto-Reflow from ${newDisplayNumber}`,
                        changedBy: req.user.id
                    });
                    other.sequenceNumber = nextSeq;
                    other.displayInvoiceNumber = targetNum;
                    other.invoiceNumber = targetNum;
                    await other.save({ session });

                    await StockLedger.updateMany({ referenceId: other._id }, { referenceNo: targetNum }).session(session);
                    await Voucher.updateMany({ voucherNo: oOldNum }, { voucherNo: targetNum }).session(session);
                    await LedgerEntry.updateMany({ voucherNo: oOldNum }, { voucherNo: targetNum }).session(session);
                    reflowCount++;
                }
                nextSeq++;
            }
        }

        // Sync Series State
        await recomputeSeriesState(inv.seriesId, session);

        // Audit Log
        await AuditLog.create([{
            user: req.user.id,
            action: 'RENUMBER',
            module: 'SalesInvoice',
            resourceId: inv._id,
            description: `Renumbered invoice from ${oldNumber} to ${newDisplayNumber}${reflowRemaining ? `. Reflowed ${reflowCount} others.` : ''}`,
            details: { oldNumber, newDisplayNumber, reason, reflowCount },
            ipAddress: req.ip,
            userAgent: req.headers['user-agent']
        }], { session });

        await session.commitTransaction();
        res.json({ success: true, message: `Renumbered successfully.${reflowCount > 0 ? ` Reflowed ${reflowCount} subsequent invoices.` : ''}` });
    } catch (error) {
        await session.abortTransaction();
        throw error;
    } finally {
        session.endSession();
    }
});

/**
 * ADMIN ONLY: Bulk Resequence a series/FY
 */
export const resequenceSeries = asyncHandler(async (req, res) => {
    const { seriesId, financialYear, forceAll = false, overrideStartNumber } = req.body;
    if (!seriesId || !financialYear) {
        throw new ApiError(httpStatus.BAD_REQUEST, 'Series and FY are required');
    }

    const session = await mongoose.startSession();
    session.startTransaction();
    try {
        const series = await InvoiceSeries.findById(seriesId).session(session);
        if (!series) throw new ApiError(httpStatus.NOT_FOUND, 'Series not found');

        // Find all non-deleted invoices in this series/FY
        const query = { seriesId, financialYear, isDeleted: { $ne: true } };
        if (!forceAll) {
            query.numberLocked = { $ne: true };
            query.paymentStatus = 'Unpaid';
        }

        const invoices = await SalesInvoice.find(query)
            .sort({ invoiceDate: 1, createdAt: 1 })
            .session(session);

        let currentSeq = (overrideStartNumber !== undefined && overrideStartNumber !== null) 
            ? Number(overrideStartNumber) 
            : series.startNumber;
        const results = [];

        for (const inv of invoices) {
            const oldNumber = inv.invoiceNumber;
            const newDisplayNumber = formatInvoiceNumber(series.prefix, currentSeq, series.padLength || 2);

            if (oldNumber !== newDisplayNumber) {
                inv.renumberHistory.push({
                    oldNumber: inv.displayInvoiceNumber || inv.invoiceNumber,
                    newNumber: newDisplayNumber,
                    reason: 'Bulk Resequence',
                    changedBy: req.user.id
                });
                inv.sequenceNumber = currentSeq;
                inv.displayInvoiceNumber = newDisplayNumber;
                inv.invoiceNumber = newDisplayNumber;
                await inv.save({ session });

                // Update References
                await StockLedger.updateMany({ referenceId: inv._id }, { referenceNo: newDisplayNumber }).session(session);
                await Voucher.updateMany({ voucherNo: oldNumber }, { voucherNo: newDisplayNumber }).session(session);
                await LedgerEntry.updateMany({ voucherNo: oldNumber }, { voucherNo: newDisplayNumber }).session(session);
                
                results.push({ id: inv._id, oldNumber, newNumber: newDisplayNumber });
            }
            currentSeq++;
        }

        // Update series currentNumber
        series.currentNumber = Math.max(series.currentNumber, currentSeq - 1);
        await series.save({ session });

        await AuditLog.create([{
            user: req.user.id,
            action: 'RESEQUENCE',
            module: 'SalesInvoice',
            description: `Bulk resequenced ${results.length} invoices in series ${series.seriesName}`,
            details: { seriesId, financialYear, results },
            ipAddress: req.ip,
            userAgent: req.headers['user-agent']
        }], { session });

        await session.commitTransaction();
        res.json({ success: true, count: results.length, details: results });
    } catch (error) {
        await session.abortTransaction();
        throw error;
    } finally {
        session.endSession();
    }
});
/**
 * ADMIN ONLY: Change an invoice's series
 */
export const changeInvoiceSeries = asyncHandler(async (req, res) => {
    const { id } = req.params;
    const { targetSeriesId, newSequenceNumber, reason } = req.body;

    if (!targetSeriesId) throw new ApiError(httpStatus.BAD_REQUEST, 'Target series is required');

    const session = await mongoose.startSession();
    session.startTransaction();
    try {
        const inv = await SalesInvoice.findById(id).session(session);
        if (!inv) throw new ApiError(httpStatus.NOT_FOUND, 'Invoice not found');

        const targetSeries = await InvoiceSeries.findById(targetSeriesId).session(session);
        if (!targetSeries) throw new ApiError(httpStatus.NOT_FOUND, 'Target series not found');

        // --- STRICT RULE: Estimate series cannot have GST ---
        if (targetSeries.isEstimate === true || targetSeries.documentType === 'Estimate') {
            if (inv.gstApplicable === true) {
                throw new ApiError(httpStatus.BAD_REQUEST, 'STRICT RULE: Cannot move a GST-applicable invoice to an Estimate series. Please disable GST on the invoice first or cancel it.');
            }
            inv.gstApplicable = false;
        }

        const oldNumber = inv.displayInvoiceNumber || inv.invoiceNumber;
        
        // Determine sequence number
        let seq = newSequenceNumber;
        if (!seq) {
            const numbering = await getNextNumberFromSeries(SalesInvoice, targetSeriesId, inv.financialYear, session);
            seq = numbering.sequenceNumber;
        }

        const newDisplayNumber = formatInvoiceNumber(targetSeries.prefix, seq, targetSeries.padLength || 2);

        inv.renumberHistory.push({
            oldNumber,
            newNumber: newDisplayNumber,
            reason: reason || `Series Change to ${targetSeries.seriesName}`,
            changedBy: req.user.id
        });

        inv.seriesId = targetSeriesId;
        inv.sequenceNumber = seq;
        inv.displayInvoiceNumber = newDisplayNumber;
        inv.invoiceNumber = newDisplayNumber;

        await inv.save({ session });

        // Update References
        await StockLedger.updateMany({ referenceId: inv._id }, { referenceNo: newDisplayNumber }).session(session);
        await Voucher.updateMany({ voucherNo: oldNumber }, { voucherNo: newDisplayNumber }).session(session);
        await LedgerEntry.updateMany({ voucherNo: oldNumber }, { voucherNo: newDisplayNumber }).session(session);

        await AuditLog.create([{
            user: req.user.id,
            action: 'CHANGE_SERIES',
            module: 'SalesInvoice',
            resourceId: inv._id,
            description: `Changed series from ${inv.seriesId} to ${targetSeriesId}. Number: ${oldNumber} -> ${newDisplayNumber}`,
            ipAddress: req.ip,
            userAgent: req.headers['user-agent']
        }], { session });

        await session.commitTransaction();
        res.json({ success: true, message: 'Series changed successfully', newNumber: newDisplayNumber });
    } catch (error) {
        await session.abortTransaction();
        throw error;
    } finally {
        session.endSession();
    }
});

/**
 * ADMIN ONLY: Bulk renumber multiple invoices manually
 */
export const bulkRenumberInvoices = asyncHandler(async (req, res) => {
    const { updates, seriesId, financialYear } = req.body; // updates: [{id, newDisplayNumber, lock}]

    if (!updates || !Array.isArray(updates) || updates.length === 0) {
        throw new ApiError(httpStatus.BAD_REQUEST, 'No updates provided');
    }

    const session = await mongoose.startSession();
    session.startTransaction();
    try {
        const series = await InvoiceSeries.findById(seriesId).session(session);
        if (!series) throw new ApiError(httpStatus.NOT_FOUND, 'Series not found');

        // 1. Validate duplicates in the request itself
        const newNumbers = updates.map(u => u.newDisplayNumber);
        if (new Set(newNumbers).size !== newNumbers.length) {
            throw new ApiError(httpStatus.BAD_REQUEST, 'Duplicate invoice numbers found in the update list');
        }

        // 2. Validate duplicates against DB (excluding the ones we are editing)
        const updateIds = updates.map(u => u.id);
        const existingWithNewNumbers = await SalesInvoice.findOne({
            seriesId,
            financialYear,
            displayInvoiceNumber: { $in: newNumbers },
            _id: { $nin: updateIds },
            isDeleted: { $ne: true }
        }).session(session);

        if (existingWithNewNumbers) {
            throw new ApiError(httpStatus.BAD_REQUEST, `Invoice number ${existingWithNewNumbers.displayInvoiceNumber} already exists in this series/FY`);
        }

        const stats = { updated: 0, locked: 0 };
        
        // 3. Pass 1: Temporary Rename (to free up unique strings)
        for (const update of updates) {
            const inv = await SalesInvoice.findById(update.id).session(session);
            if (!inv) continue;
            if (inv.numberLocked) {
                throw new ApiError(httpStatus.BAD_REQUEST, `Invoice ${inv.displayInvoiceNumber} is locked and cannot be renumbered`);
            }

            const oldNumber = inv.invoiceNumber;
            const tempNum = `_TEMP_REN_${inv._id}`;

            inv.invoiceNumber = tempNum;
            inv.displayInvoiceNumber = tempNum;
            await inv.save({ session });

            // Also temporarily rename associated Voucher if exists
            await Voucher.updateMany({ voucherNo: oldNumber }, { voucherNo: tempNum }).session(session);
        }

        // 4. Pass 2: Final Reassignment & Reference Updates
        for (const update of updates) {
            const inv = await SalesInvoice.findById(update.id).session(session);
            if (!inv) continue;

            const oldTempNumber = inv.invoiceNumber; // This is the _TEMP_REN_ value
            const newNum = update.newDisplayNumber;
            const newSeq = extractSequenceNumber(series.prefix, newNum);

            // Fetch the old display number (before Pass 1) if possible, or just use history
            // Actually renumberHistory should reflect truth
            const historyOldNumber = inv.renumberHistory.length > 0 ? inv.renumberHistory[inv.renumberHistory.length - 1].newNumber : inv.invoiceNumber;

            inv.renumberHistory.push({
                oldNumber: inv.displayInvoiceNumber.startsWith('_TEMP_REN_') ? 'BATCH_REORG' : inv.displayInvoiceNumber,
                newNumber: newNum,
                reason: 'Bulk Manual Renumbering',
                changedBy: req.user.id
            });

            inv.sequenceNumber = newSeq;
            inv.displayInvoiceNumber = newNum;
            inv.invoiceNumber = newNum;
            if (update.lock) inv.numberLocked = true;

            await inv.save({ session });

            // Update References
            await StockLedger.updateMany({ referenceId: inv._id }, { referenceNo: newNum }).session(session);
            await Voucher.updateMany({ voucherNo: oldTempNumber }, { voucherNo: newNum }).session(session);
            await LedgerEntry.updateMany({ voucherNo: oldTempNumber }, { voucherNo: newNum }).session(session);
            
            stats.updated++;
            if (update.lock) stats.locked++;
        }

        // Sync Series
        await recomputeSeriesState(SalesInvoice, seriesId, session);

        await session.commitTransaction();
        res.json({ success: true, message: `Successfully updated ${stats.updated} invoices.` });
    } catch (error) {
        await session.abortTransaction();
        throw error;
    } finally {
        session.endSession();
    }
});

/**
 * ADMIN ONLY: Bulk lock/unlock invoices
 */
export const bulkLockInvoices = asyncHandler(async (req, res) => {
    const { ids, lock = true } = req.body;

    if (!ids || !Array.isArray(ids)) {
        throw new ApiError(httpStatus.BAD_REQUEST, 'Invalid IDs provided');
    }

    const session = await mongoose.startSession();
    session.startTransaction();
    try {
        await SalesInvoice.updateMany(
            { _id: { $in: ids } },
            { $set: { numberLocked: lock } }
        ).session(session);

        await session.commitTransaction();
        res.json({ success: true, message: `Successfully ${lock ? 'locked' : 'unlocked'} ${ids.length} invoices.` });
    } catch (error) {
        await session.abortTransaction();
        throw error;
    } finally {
        session.endSession();
    }
});

/**
 * ADMIN ONLY: GST Correction Mode
 * Safely update missing or incorrect GST compliance fields without touching commercial data.
 */
export const updateGstDetails = asyncHandler(async (req, res) => {
    const { id } = req.params;
    const { 
        placeOfSupply, billingStateCode, gstType, reverseCharge, 
        customerRegistrationType, ecommerceGstin, 
        exportType, portCode, shippingBillNo, shippingBillDate, 
        items, reason 
    } = req.body;

    if (!reason || reason.trim() === '') {
        throw new ApiError(httpStatus.BAD_REQUEST, 'A reason for correction is required for the Audit Log.');
    }

    if (!placeOfSupply || placeOfSupply.trim() === '') {
        throw new ApiError(httpStatus.BAD_REQUEST, 'Place of Supply cannot be blank.');
    }

    const session = await mongoose.startSession();
    session.startTransaction();

    try {
        const inv = await SalesInvoice.findById(id).session(session);
        if (!inv) throw new ApiError(httpStatus.NOT_FOUND, 'Invoice not found');

        // Estimate Check
        if (inv.seriesId) {
            const seriesDoc = await InvoiceSeries.findById(inv.seriesId).session(session);
            if (seriesDoc && (seriesDoc.isEstimate || seriesDoc.documentType === 'Estimate' || !seriesDoc.gstApplicable)) {
                throw new ApiError(httpStatus.BAD_REQUEST, 'GST details cannot be updated on an Estimate document.');
            }
        }

        // Snapshot old state for audit log
        const oldState = {
            placeOfSupply: inv.placeOfSupply,
            billingStateCode: inv.billingStateCode,
            gstType: inv.gstType,
            reverseCharge: inv.reverseCharge,
            customerRegistrationType: inv.customerRegistrationType,
            ecommerceGstin: inv.ecommerceGstin,
            exportType: inv.exportType,
            portCode: inv.portCode,
            shippingBillNo: inv.shippingBillNo,
            shippingBillDate: inv.shippingBillDate,
            items: inv.items ? inv.items.map(it => ({ id: it._id, hsnCode: it.hsnCode, uqc: it.uqc })) : []
        };

        // Update fields safely
        if (placeOfSupply !== undefined) inv.placeOfSupply = placeOfSupply;
        if (billingStateCode !== undefined) inv.billingStateCode = billingStateCode;
        if (gstType !== undefined) inv.gstType = gstType;
        if (reverseCharge !== undefined) inv.reverseCharge = reverseCharge;
        if (customerRegistrationType !== undefined) inv.customerRegistrationType = customerRegistrationType;
        if (ecommerceGstin !== undefined) inv.ecommerceGstin = ecommerceGstin;
        
        if (exportType !== undefined) inv.exportType = exportType;
        if (portCode !== undefined) inv.portCode = portCode;
        if (shippingBillNo !== undefined) inv.shippingBillNo = shippingBillNo;
        if (shippingBillDate !== undefined) inv.shippingBillDate = shippingBillDate;

        // Update Item-level GST compliance fields safely
        if (items && Array.isArray(items) && inv.items && inv.items.length > 0) {
            for (const updatedItem of items) {
                const existingItem = inv.items.id(updatedItem._id);
                if (existingItem) {
                    if (updatedItem.hsnCode !== undefined) existingItem.hsnCode = updatedItem.hsnCode;
                    if (updatedItem.uqc !== undefined) existingItem.uqc = updatedItem.uqc;
                }
            }
        }

        inv.updatedBy = req.user.id;
        await inv.save({ session });

        // Audit Logging
        await AuditLog.create([{
            user: req.user.id,
            action: 'UPDATE',
            module: 'SalesInvoice',
            resourceId: inv._id,
            description: `Admin updated GST compliance fields for Invoice ${inv.invoiceNumber}.`,
            details: { reason, oldState, newState: req.body },
            ipAddress: req.ip,
            userAgent: req.headers['user-agent']
        }], { session });

        await session.commitTransaction();
        res.json({ success: true, message: 'GST Return Details safely updated.', data: inv });

    } catch (error) {
        await session.abortTransaction();
        throw error;
    } finally {
        session.endSession();
    }
});

/**
 * GET /api/v1/sales-invoices/incentive-report
 * Query params: dateFrom, dateTo, salespersonId, distributorId, status
 */
export const getIncentiveReport = asyncHandler(async (req, res) => {
    const { dateFrom, dateTo, salespersonId, distributorId, status } = req.query;

    const query = {
        isDeleted: false,
        status: { $ne: 'Cancelled' },
        incentiveApplicable: true
    };

    if (dateFrom || dateTo) {
        query.invoiceDate = {};
        if (dateFrom) query.invoiceDate.$gte = new Date(dateFrom);
        if (dateTo) query.invoiceDate.$lte = new Date(dateTo);
    }

    if (salespersonId) query.salespersonId = salespersonId;
    if (distributorId) query.distributorId = distributorId;
    if (status) query.incentiveStatus = status;

    const invoices = await SalesInvoice.find(query)
        .populate('salespersonId', 'name mobile')
        .populate('distributorId', 'name contactPerson phone')
        .sort({ invoiceDate: -1 });

    // Summary statistics
    const summary = {
        totalTaxable: 0,
        totalIncentive: 0,
        pendingCount: 0,
        paidAmount: 0
    };

    const reportData = invoices.map(inv => {
        summary.totalTaxable += inv.totalTaxableAmount || 0;
        summary.totalIncentive += inv.incentiveAmount || 0;
        summary.paidAmount += inv.incentivePaidAmount || 0;
        if (inv.incentiveStatus === 'Pending') summary.pendingCount++;

        return {
            _id: inv._id,
            invoiceNumber: inv.invoiceNumber,
            invoiceDate: inv.invoiceDate,
            customerName: inv.customerName,
            taxableAmount: inv.totalTaxableAmount,
            referralSource: inv.referralSource,
            beneficiary: inv.referralSource === 'Internal Salesperson' 
                ? inv.salespersonId?.name 
                : (inv.distributorId?.name || 'N/A'),
            incentiveType: inv.incentiveType,
            incentiveValue: inv.incentiveValue,
            incentiveAmount: inv.incentiveAmount,
            status: inv.incentiveStatus,
            paidAmount: inv.incentivePaidAmount,
            paidDate: inv.incentivePaidDate,
            remarks: inv.incentiveRemarks
        };
    });

    res.json(new ApiResponse(httpStatus.OK, {
        summary,
        results: reportData
    }, 'Incentive report fetched successfully'));
});

/**
 * POST /api/v1/sales-invoices/:id/incentive-status
 */
export const updateIncentiveStatus = asyncHandler(async (req, res) => {
    const { status, paidAmount, remarks } = req.body;
    const inv = await SalesInvoice.findById(req.params.id);
    if (!inv) throw new ApiError(httpStatus.NOT_FOUND, 'Invoice not found');

    if (status) inv.incentiveStatus = status;
    if (paidAmount !== undefined) {
        inv.incentivePaidAmount = Number(paidAmount);
        if (inv.incentivePaidAmount > 0 && !inv.incentivePaidDate) {
            inv.incentivePaidDate = new Date();
        }
    }
    if (remarks) inv.incentiveRemarks = remarks;

    inv.updatedBy = req.user.id;
    await inv.save();

    res.json({ success: true, data: inv, message: 'Incentive status updated' });
});

function parseInvoiceDateOnly(value) {
    const str = String(value || '').slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(str)) return null;
    const [y, m, d] = str.split('-').map(Number);
    const dt = new Date(y, m - 1, d, 12, 0, 0, 0);
    return Number.isNaN(dt.getTime()) ? null : dt;
}

function expandFinancialYear(fy) {
    const s = String(fy || '').trim();
    const match = s.match(/^(\d{2,4})\s*[-/]\s*(\d{2,4})$/);
    if (!match) return s;
    let start = match[1];
    let end = match[2];
    if (start.length === 2) start = `20${start}`;
    if (end.length === 2) end = String(Number(start) + 1);
    return `${start}-${end}`;
}

function sameCalendarDay(a, b) {
    if (!a || !b) return false;
    const x = new Date(a);
    const y = new Date(b);
    return x.getFullYear() === y.getFullYear()
        && x.getMonth() === y.getMonth()
        && x.getDate() === y.getDate();
}

async function isGstr3bPeriodLocked(date) {
    const d = new Date(date);
    if (Number.isNaN(d.getTime())) return false;
    const fy = getFYFromDate(d);
    const month = String(d.getMonth() + 1).padStart(2, '0');
    const doc = await Gstr3bAdjustment.findOne({
        financialYear: fy,
        month,
        status: { $in: ['Filed', 'Locked'] },
    }).lean();
    return Boolean(doc);
}

/**
 * Admin/Super Admin only — change Sales Invoice date. Number, amounts, stock qty unchanged.
 * POST /api/v1/sales-invoices/:id/change-date
 */
export const changeInvoiceDate = asyncHandler(async (req, res) => {
    const roleName = String(req.user?.roleName || req.user?.role?.name || '').trim().toLowerCase();
    if (roleName !== 'admin' && roleName !== 'superadmin') {
        throw new ApiError(httpStatus.FORBIDDEN, 'Forbidden');
    }

    const reason = String(req.body?.reason || '').trim();
    if (!reason) {
        throw new ApiError(httpStatus.BAD_REQUEST, 'Reason for date change is required');
    }

    const newDate = parseInvoiceDateOnly(req.body?.invoiceDate);
    if (!newDate) {
        throw new ApiError(httpStatus.BAD_REQUEST, 'A valid new invoice date is required');
    }

    const session = await mongoose.startSession();
    session.startTransaction();
    try {
        const inv = await SalesInvoice.findById(req.params.id).session(session);
        if (!inv || inv.isDeleted === true) {
            throw new ApiError(httpStatus.NOT_FOUND, 'Invoice not found');
        }
        if (String(inv.status || '') === 'Cancelled') {
            throw new ApiError(httpStatus.BAD_REQUEST, 'Cancelled invoices cannot have their date changed');
        }
        if (sameCalendarDay(inv.invoiceDate, newDate)) {
            throw new ApiError(httpStatus.BAD_REQUEST, 'New invoice date is the same as the current date');
        }

        const invoiceFy = expandFinancialYear(inv.financialYear || getFYFromDate(inv.invoiceDate));
        if (expandFinancialYear(getFYFromDate(newDate)) !== invoiceFy) {
            throw new ApiError(
                httpStatus.BAD_REQUEST,
                `New date must remain in financial year ${invoiceFy}. The invoice will not be moved to another year or series.`
            );
        }

        const companyId = inv.companyId || req.companyId || null;
        if (await isGstr1PeriodFiled(companyId, inv.invoiceDate)) {
            throw new ApiError(httpStatus.BAD_REQUEST, 'GSTR-1 is already filed for the current invoice period. Date change is blocked.');
        }
        if (await isGstr1PeriodFiled(companyId, newDate)) {
            throw new ApiError(httpStatus.BAD_REQUEST, 'GSTR-1 is already filed for the new invoice period. Date change is blocked.');
        }
        if (await isGstr3bPeriodLocked(inv.invoiceDate)) {
            throw new ApiError(httpStatus.BAD_REQUEST, 'GSTR-3B is filed or locked for the current invoice period. Date change is blocked.');
        }
        if (await isGstr3bPeriodLocked(newDate)) {
            throw new ApiError(httpStatus.BAD_REQUEST, 'GSTR-3B is filed or locked for the new invoice period. Date change is blocked.');
        }

        await assertDateNotLocked({ date: inv.invoiceDate, financialYear: invoiceFy, lockType: 'gst' });
        await assertDateNotLocked({ date: newDate, financialYear: invoiceFy, lockType: 'gst' });
        await assertDateNotLocked({ date: inv.invoiceDate, financialYear: invoiceFy, lockType: 'books' });
        await assertDateNotLocked({ date: newDate, financialYear: invoiceFy, lockType: 'books' });

        if (String(inv.irn || '').trim() || String(inv.eInvoiceStatus || '') === 'Generated') {
            throw new ApiError(httpStatus.BAD_REQUEST, 'This invoice has a generated IRN / e-Invoice. Date change is blocked.');
        }

        const eway = await EwayBill.findOne({ salesInvoiceId: inv._id }).session(session).lean();
        if (eway && eway.status !== 'Cancelled') {
            throw new ApiError(httpStatus.BAD_REQUEST, 'This invoice has a linked e-Way Bill. Date change is blocked.');
        }

        const oldDate = inv.invoiceDate;
        const invoiceNumber = inv.invoiceNumber;
        inv.invoiceDate = newDate;
        inv.invoiceDateChangeHistory = inv.invoiceDateChangeHistory || [];
        inv.invoiceDateChangeHistory.push({
            oldInvoiceDate: oldDate,
            newInvoiceDate: newDate,
            reason,
            changedBy: req.user.id,
            changedByName: req.user.name || req.user.username || req.user.email || '',
            changedAt: new Date(),
            companyId,
            financialYear: inv.financialYear || invoiceFy,
        });
        inv.updatedBy = req.user.id;
        await inv.save({ session });

        const voucherNos = [...new Set([invoiceNumber, inv.displayInvoiceNumber].filter(Boolean))];
        const voucherFilter = {
            voucherNo: { $in: voucherNos },
            financialYear: inv.financialYear,
            nature: 'Sales',
            isSystemGenerated: true,
        };
        if (companyId) {
            voucherFilter.$or = [
                { companyId },
                { companyId: null },
                { companyId: { $exists: false } },
            ];
        }

        const voucherMatches = await Voucher.find(voucherFilter).session(session);
        if (voucherMatches.length > 1) {
            throw new ApiError(
                httpStatus.CONFLICT,
                'More than one Sales voucher matched this invoice. Date change was blocked to avoid updating the wrong voucher.'
            );
        }
        const voucher = voucherMatches[0] || null;
        if (voucher) {
            const voucherUpdate = await Voucher.updateOne(
                { _id: voucher._id, ...voucherFilter },
                { $set: { date: newDate } },
                { session }
            );
            if (voucherUpdate.matchedCount !== 1) {
                throw new ApiError(httpStatus.CONFLICT, 'Linked Sales voucher could not be updated safely. Date change was rolled back.');
            }

            const ledgerFilter = { voucherId: voucher._id };
            if (inv.financialYear) ledgerFilter.financialYear = inv.financialYear;
            await LedgerEntry.updateMany(
                ledgerFilter,
                { $set: { date: newDate } },
                { session }
            );
        }

        const stockFilter = {
            referenceId: inv._id,
            transactionType: 'SALES_INVOICE',
        };
        if (inv.financialYear) stockFilter.financialYear = inv.financialYear;
        if (companyId) {
            stockFilter.$or = [
                { companyId },
                { companyId: null },
                { companyId: { $exists: false } },
            ];
        }
        await StockLedger.updateMany(
            stockFilter,
            { $set: { date: newDate } },
            { session }
        );

        await AuditLog.create([{
            user: req.user.id,
            action: 'UPDATE',
            module: 'SalesInvoice',
            resourceId: inv._id,
            description: `Changed invoice date for ${invoiceNumber}`,
            details: {
                invoiceId: inv._id,
                invoiceNumber,
                oldInvoiceDate: oldDate,
                newInvoiceDate: newDate,
                reason,
                changedBy: req.user.id,
                changedByName: req.user.name || req.user.username || req.user.email || '',
                changedAt: new Date(),
                companyId,
                financialYear: inv.financialYear || invoiceFy,
                amountsUnchanged: true,
                invoiceNumberUnchanged: true,
            },
        }], { session });

        await session.commitTransaction();
        res.json(new ApiResponse(httpStatus.OK, {
            _id: inv._id,
            invoiceNumber: inv.invoiceNumber,
            displayInvoiceNumber: inv.displayInvoiceNumber,
            invoiceDate: inv.invoiceDate,
            invoiceDateChangeHistory: inv.invoiceDateChangeHistory,
        }, 'Invoice date updated'));
    } catch (error) {
        await session.abortTransaction();
        throw error;
    } finally {
        session.endSession();
    }
});
