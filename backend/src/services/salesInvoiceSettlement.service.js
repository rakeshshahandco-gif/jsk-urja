/**
 * Sales Invoice "Receive / Settle" — a simpler front door into the EXISTING Receipt Voucher engine.
 *
 * This service never posts ledger entries itself. It validates, then calls the existing
 * `createVoucher` controller (voucher numbering, bill-wise settlement, audit, company/FY isolation,
 * cash/bank instrument rules, period lock — all unchanged) with a Receipt voucher that carries up to
 * three "Against Bill" adjustments on the customer line:
 *
 *   adjustment 1  amount = bank/cash received                      -> Dr Bank/Cash   (main voucher line)
 *   adjustment 2  amount = 0, discountAmount = Discount Allowed    -> Dr Discount Allowed ledger
 *   adjustment 3  amount = 0, discountAmount = Short pay/Write-off -> Dr Short Payment/Write-off ledger
 *                                                                     Cr Customer = sum of all three
 *
 * Invoice paidAmount / paymentStatus are produced ONLY by the existing applyBillPaymentDelta engine
 * (never set manually here). GST / taxable value of the invoice is never touched.
 */
import httpStatus from 'http-status';
import mongoose from 'mongoose';
import { ApiError } from '../utils/ApiError.js';
import { SalesInvoice } from '../models/salesInvoice.model.js';
import { InvoiceSeries } from '../models/invoiceSeries.model.js';
import { AccountLedger } from '../models/accountLedger.model.js';
import { AccountGroup } from '../models/accountGroup.model.js';
import { CashBankAccount } from '../models/cashBankAccount.model.js';
import { VoucherType } from '../models/voucherType.model.js';
import { Voucher } from '../models/voucher.model.js';
import { BillWiseAdjustment } from '../models/billWiseAdjustment.model.js';
import { AccountingAuditLog } from '../models/accountingAuditLog.model.js';
import { User } from '../models/user.model.js';
import { createVoucher } from '../controllers/voucher.controller.js';
import { resolveCustomerLedger } from '../utils/ledgerLinking.utils.js';
import { checkUserPermission } from '../utils/permissionUtils.js';
import { getFYFromDate } from '../utils/fyUtils.js';
import { logAccountingAudit } from './accounting/accountingAudit.service.js';
import { findLedgerBySystemCode, findLedgerByAliases } from './systemLedger.service.js';

export const SETTLEMENT_SOURCE = 'SALES_INVOICE_SETTLEMENT';
export const SETTLEMENT_PERMISSIONS = Object.freeze({
    receive: 'sales.sales_invoices.receive_payment',
    discount: 'sales.sales_invoices.settle_discount',
    writeoff: 'sales.sales_invoices.writeoff',
});
/** Existing Receipt Entry permission — keeps current receipt-capable staff able to receive (no new grant needed). */
const LEGACY_RECEIPT_PERMISSION = 'voucher_entry.receipt_entry.add';

export const HISTORY_TYPES = Object.freeze({
    RECEIPT: 'Receipt',
    DISCOUNT: 'Discount Allowed',
    WRITEOFF: 'Short Payment / Write-off',
    CREDIT_NOTE: 'Credit Note Adjustment',
});

export const SETTLEMENT_LEDGER_DEFS = Object.freeze({
    DISCOUNT_ALLOWED: {
        code: 'DISCOUNT_ALLOWED',
        displayName: 'Discount Allowed',
        groupName: 'Indirect Expenses',
        type: 'Expense',
        aliases: ['Discount Allowed', 'Sales Discount', 'Discount on Sales', 'Post Sale Discount'],
    },
    SHORT_PAYMENT_WRITEOFF: {
        code: 'SHORT_PAYMENT_WRITEOFF',
        displayName: 'Short Payment / Bad Debt / Receivable Write-off',
        groupName: 'Indirect Expenses',
        type: 'Expense',
        aliases: [
            'Short Payment / Bad Debt / Receivable Write-off',
            'Short Payment / Write-off',
            'Short Payment',
            'Receivable Write-off',
            'Bad Debts Written Off',
            'Bad Debts',
            'Bad Debt',
        ],
    },
});

export const LEDGER_CONFIG_PATH = '/accounts/ledger-master';

const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const EPS = 0.009;

// ---------------------------------------------------------------------------------------------
// Pure helpers
// ---------------------------------------------------------------------------------------------

export function invoiceTotal(inv) {
    return r2(inv?.roundedTotal || inv?.grandTotal || 0);
}

export function computeOutstanding(inv) {
    return Math.max(0, r2(invoiceTotal(inv) - (Number(inv?.paidAmount) || 0)));
}

/** Same thresholds as the bill-wise engine (applySalesInvoicePaymentDelta). */
export function computeSettlementStatus(total, paid) {
    const t = r2(total);
    const p = r2(paid);
    if (p >= t - EPS) return 'Paid';
    if (p > EPS) return 'Partially Paid';
    return 'Unpaid';
}

const roleOf = (user) => String(user?.roleName || user?.role?.name || '').trim().toLowerCase();
const isAdminUser = (user) => ['admin', 'superadmin'].includes(roleOf(user));

export function getSettlementPermissions(user) {
    const admin = isAdminUser(user);
    return {
        canReceive: admin
            || checkUserPermission(user, SETTLEMENT_PERMISSIONS.receive)
            || checkUserPermission(user, LEGACY_RECEIPT_PERMISSION),
        canDiscount: admin || checkUserPermission(user, SETTLEMENT_PERMISSIONS.discount),
        canWriteoff: admin || checkUserPermission(user, SETTLEMENT_PERMISSIONS.writeoff),
        canConfigureLedgers: admin,
    };
}

function bad(message, code, details) {
    const err = new ApiError(httpStatus.BAD_REQUEST, message);
    if (code) err.code = code;
    if (details) err.details = details;
    return err;
}

function parseMoney(value, label) {
    if (value === undefined || value === null || value === '') return 0;
    const n = Number(value);
    if (!Number.isFinite(n)) throw bad(`${label} must be a valid number`, 'SETTLE_INVALID_AMOUNT');
    if (n < 0) throw bad(`${label} cannot be negative`, 'SETTLE_NEGATIVE_AMOUNT');
    return r2(n);
}

/** Estimate / Credit-Debit Note / deleted / cancelled / fully paid detection (server is authoritative). */
export function getSettlementEligibility(inv, series = null) {
    if (!inv) return { canSettle: false, reason: 'Invoice not found', code: 'SETTLE_NOT_FOUND' };
    if (inv.isDeleted) return { canSettle: false, reason: 'Invoice is deleted', code: 'SETTLE_DELETED' };
    if (inv.status === 'Cancelled' || inv.paymentStatus === 'Cancelled') {
        return { canSettle: false, reason: 'Invoice is cancelled', code: 'SETTLE_CANCELLED' };
    }
    const docType = String(inv.documentType || '');
    const seriesIsEstimate = !!series && (series.isEstimate === true || series.documentType === 'Estimate');
    if (/estimate/i.test(docType) || seriesIsEstimate) {
        return { canSettle: false, reason: 'Estimates cannot be settled here (not a Tax Invoice)', code: 'SETTLE_ESTIMATE' };
    }
    if (/credit|debit/i.test(docType) || inv.originalInvoiceReference) {
        return { canSettle: false, reason: 'Credit/Debit Notes cannot be settled here', code: 'SETTLE_NOTE_DOCUMENT' };
    }
    if (computeOutstanding(inv) <= EPS) {
        return { canSettle: false, reason: 'Invoice is already fully paid', code: 'SETTLE_PAID' };
    }
    return { canSettle: true, reason: '', code: '' };
}

// ---------------------------------------------------------------------------------------------
// Settlement ledgers (resolve read-only; explicit admin setup only)
// ---------------------------------------------------------------------------------------------

async function resolveLedgerByDef(def, session = null) {
    const bySystem = await findLedgerBySystemCode(def.code, session);
    if (bySystem) return bySystem;
    return findLedgerByAliases(def.aliases, session);
}

function ledgerStatusRow(def, ledger) {
    return {
        code: def.code,
        configured: !!ledger,
        ledgerId: ledger?._id || null,
        ledgerName: ledger?.name || '',
        expectedName: def.displayName,
        expectedGroup: def.groupName,
        configPath: LEDGER_CONFIG_PATH,
    };
}

export async function getSettlementLedgerStatus() {
    const [disc, wo] = await Promise.all([
        resolveLedgerByDef(SETTLEMENT_LEDGER_DEFS.DISCOUNT_ALLOWED),
        resolveLedgerByDef(SETTLEMENT_LEDGER_DEFS.SHORT_PAYMENT_WRITEOFF),
    ]);
    return {
        discountAllowed: ledgerStatusRow(SETTLEMENT_LEDGER_DEFS.DISCOUNT_ALLOWED, disc),
        shortPaymentWriteOff: ledgerStatusRow(SETTLEMENT_LEDGER_DEFS.SHORT_PAYMENT_WRITEOFF, wo),
    };
}

/**
 * Explicit, admin-triggered one-time setup. Creates ONLY ledgers that are genuinely missing
 * (system code OR any alias match counts as existing) — never duplicates, never renames.
 */
export async function setupSettlementLedgers({ user, kinds = ['DISCOUNT_ALLOWED', 'SHORT_PAYMENT_WRITEOFF'] }) {
    if (!isAdminUser(user)) {
        throw new ApiError(httpStatus.FORBIDDEN, 'Only an Admin can configure settlement ledgers');
    }
    const created = [];
    const existing = [];
    for (const kind of kinds) {
        const def = SETTLEMENT_LEDGER_DEFS[kind];
        if (!def) throw bad(`Unknown settlement ledger kind: ${kind}`, 'SETTLE_BAD_KIND');
        const found = await resolveLedgerByDef(def);
        if (found) {
            existing.push({ code: def.code, ledgerId: found._id, name: found.name });
            continue;
        }
        const group = await AccountGroup.findOne({ name: new RegExp(`^${def.groupName}$`, 'i') });
        if (!group) {
            throw bad(
                `Account Group "${def.groupName}" is missing. Initialize Account Masters first, then retry.`,
                'SETTLE_GROUP_MISSING',
                { configPath: LEDGER_CONFIG_PATH },
            );
        }
        const doc = await AccountLedger.create({
            name: def.displayName,
            printName: def.displayName,
            underGroup: group._id,
            groupName: group.name,
            type: def.type,
            systemCode: def.code,
            status: 'Active',
            createdBy: user?.id || user?._id,
        });
        created.push({ code: def.code, ledgerId: doc._id, name: doc.name });
    }
    return { created, existing, status: await getSettlementLedgerStatus() };
}

// ---------------------------------------------------------------------------------------------
// Voucher type + cash/bank helpers
// ---------------------------------------------------------------------------------------------

const normName = (t) => String(t?.name || '').trim().toUpperCase().replace(/\s+/g, ' ');
const isJournalNamed = (t) => {
    const n = normName(t);
    return n === 'JOURNAL' || n === 'JRNL' || n.startsWith('JOURNAL ');
};

/** Mirrors Receipt Entry's pickDefaultReceiptVoucherType (never a Journal-named series). */
export function pickDefaultReceiptType(types = []) {
    const list = (types || []).filter((t) => t && t._id && !isJournalNamed(t));
    return list.find((t) => normName(t) === 'RECEIPT VOUCHER')
        || list.find((t) => /^RECEIPT\b|^RCPT\b|^RECEIOT VOUCHER$/.test(normName(t)))
        || list[0]
        || null;
}

async function resolveReceiptVoucherType(requestedId) {
    const types = await VoucherType.find({ nature: 'Receipt', active: { $ne: false } }).lean();
    if (requestedId) {
        const hit = types.find((t) => String(t._id) === String(requestedId));
        if (!hit) throw bad('Selected voucher type is not an active Receipt series', 'SETTLE_BAD_VOUCHER_TYPE');
        if (isJournalNamed(hit)) throw bad('JOURNAL series cannot be used for receipts', 'SETTLE_BAD_VOUCHER_TYPE');
        return hit;
    }
    const picked = pickDefaultReceiptType(types);
    if (!picked) throw bad('No active Receipt Voucher series found. Create one in Voucher Types first.', 'SETTLE_NO_VOUCHER_TYPE');
    return picked;
}

async function assertBankCashUsable(cashBankAccountId, companyId) {
    if (!cashBankAccountId) throw bad('Select the Bank / Cash account that received the money', 'SETTLE_BANK_REQUIRED');
    if (!mongoose.isValidObjectId(cashBankAccountId)) throw bad('Invalid Bank / Cash account', 'SETTLE_BANK_INVALID');
    const acc = await CashBankAccount.findById(cashBankAccountId).lean();
    if (!acc) throw bad('Bank / Cash account not found', 'SETTLE_BANK_INVALID');
    if (acc.status === 'Inactive') throw bad('Selected Bank / Cash account is inactive', 'SETTLE_BANK_INVALID');
    if (!acc.ledgerId) {
        throw bad(
            `Bank / Cash account "${acc.accountName}" is not linked to an accounting ledger. Link it in Cash/Bank Master first.`,
            'SETTLE_BANK_LEDGER_INVALID',
        );
    }
    const ledger = await AccountLedger.findById(acc.ledgerId).lean();
    if (!ledger || ledger.status === 'Inactive') {
        throw bad(`Ledger linked to "${acc.accountName}" is missing or inactive`, 'SETTLE_BANK_LEDGER_INVALID');
    }
    if (companyId && ledger.companyId && String(ledger.companyId) !== String(companyId)) {
        throw bad('Bank / Cash ledger belongs to another company', 'SETTLE_BANK_LEDGER_INVALID');
    }
    return { account: acc, ledger };
}

// ---------------------------------------------------------------------------------------------
// Summary + history
// ---------------------------------------------------------------------------------------------

const REASON_WRITEOFF_RX = /^\s*(short\s*payment|write.?off)/i;

function parseDiscountFromRemarks(remarks) {
    const m = String(remarks || '').match(/Discount\s*₹\s*([\d,.]+)/i);
    return m ? r2(parseFloat(String(m[1]).replace(/,/g, '')) || 0) : 0;
}

export async function buildInvoiceSettlementSummary(invoiceId, { user = null } = {}) {
    if (!mongoose.isValidObjectId(invoiceId)) throw bad('Invalid invoice id', 'SETTLE_BAD_ID');
    const inv = await SalesInvoice.findById(invoiceId).lean();
    if (!inv) throw new ApiError(httpStatus.NOT_FOUND, 'Sales Invoice not found');
    const series = inv.seriesId ? await InvoiceSeries.findById(inv.seriesId).lean() : null;
    const eligibility = getSettlementEligibility(inv, series);

    const rows = await BillWiseAdjustment.find({
        billDocumentId: inv._id,
        billDocumentType: 'SalesInvoice',
    }).sort({ adjustmentDate: 1, createdAt: 1 }).lean();

    const voucherIds = [...new Set(rows.map((r) => String(r.paymentVoucherId)))];
    const vouchers = voucherIds.length
        ? await Voucher.find({ _id: { $in: voucherIds } })
            .select('voucherNo date instrumentType instrumentNo bankReference cashBankAccountName narration status items.adjustments')
            .lean()
        : [];
    const voucherById = new Map(vouchers.map((v) => [String(v._id), v]));
    const adjSubOf = (row) => {
        const v = voucherById.get(String(row.paymentVoucherId));
        if (!v) return null;
        for (const it of v.items || []) {
            for (const a of it.adjustments || []) {
                if (String(a._id) === String(row.voucherAdjustmentSubId)) return a;
            }
        }
        return null;
    };

    // Names only (read-only). Native read so users without a companyId (e.g. platform admins) still resolve.
    const userIds = [...new Set(rows.map((r) => r.createdBy).filter(Boolean).map(String))];
    const users = userIds.length
        ? await User.collection.find({ _id: { $in: userIds.map((id) => new mongoose.Types.ObjectId(id)) } }).project({ name: 1 }).toArray()
        : [];
    const userName = new Map(users.map((u) => [String(u._id), u.name || '']));

    const history = [];
    const totals = { bank: 0, discount: 0, writeoff: 0, creditNote: 0 };
    const add = (row, type, amount, extra = {}) => {
        const v = voucherById.get(String(row.paymentVoucherId));
        const reversed = !!row.isReversed;
        history.push({
            id: `${row._id}:${type}`,
            // receipt (voucher) date is the business date; adjustmentDate is when it was allocated to this invoice
            date: v?.date || row.adjustmentDate || row.createdAt,
            settledOn: row.adjustmentDate || row.createdAt,
            voucherNo: row.paymentNo || v?.voucherNo || '',
            voucherId: row.paymentVoucherId,
            type,
            amount: r2(amount),
            mode: extra.mode ?? (v?.instrumentType || ''),
            reference: extra.reference ?? (v?.instrumentNo || v?.bankReference || ''),
            bankAccount: v?.cashBankAccountName || '',
            user: userName.get(String(row.createdBy)) || '',
            reversed,
            remarks: row.remarks || '',
        });
        if (!reversed) {
            if (type === HISTORY_TYPES.RECEIPT) totals.bank = r2(totals.bank + amount);
            else if (type === HISTORY_TYPES.DISCOUNT) totals.discount = r2(totals.discount + amount);
            else if (type === HISTORY_TYPES.WRITEOFF) totals.writeoff = r2(totals.writeoff + amount);
            else if (type === HISTORY_TYPES.CREDIT_NOTE) totals.creditNote = r2(totals.creditNote + amount);
        }
    };

    for (const row of rows) {
        if (row.settlementSourceType === 'CreditDebitNote' || row.paymentNature === 'Credit Note') {
            add(row, HISTORY_TYPES.CREDIT_NOTE, row.adjustedAmount, {
                mode: 'Credit Note',
                reference: row.settlementSourceNumber || '',
            });
            continue;
        }
        const disc = Number(row.discountAmount) > EPS ? r2(row.discountAmount) : parseDiscountFromRemarks(row.remarks);
        const bank = row.bankAmount != null && row.bankAmount !== ''
            ? r2(row.bankAmount)
            : Math.max(0, r2((Number(row.adjustedAmount) || 0) - disc));
        if (bank > EPS) add(row, HISTORY_TYPES.RECEIPT, bank);
        if (disc > EPS) {
            const sub = adjSubOf(row);
            const isWriteoff = REASON_WRITEOFF_RX.test(String(sub?.discountReason || ''));
            add(row, isWriteoff ? HISTORY_TYPES.WRITEOFF : HISTORY_TYPES.DISCOUNT, disc, {
                mode: 'Adjustment',
                reference: '',
            });
        }
    }

    // Legacy payments recorded on the invoice with no bill-wise row / voucher (kept visible, never hidden)
    const knownVoucherNos = new Set(rows.map((r) => r.paymentNo).filter(Boolean));
    for (const p of inv.payments || []) {
        if (p.reference && knownVoucherNos.has(p.reference)) continue;
        history.push({
            id: `legacy:${p._id}`,
            date: p.paymentDate,
            voucherNo: '',
            voucherId: null,
            type: HISTORY_TYPES.RECEIPT,
            amount: r2(p.amountPaid),
            mode: p.paymentMode || '',
            reference: p.reference || '',
            bankAccount: '',
            user: '',
            reversed: false,
            remarks: p.remarks || 'Legacy payment (no accounting voucher)',
            legacy: true,
        });
    }
    history.sort((a, b) => new Date(a.date || 0) - new Date(b.date || 0));

    const total = invoiceTotal(inv);
    const paid = r2(inv.paidAmount || 0);
    const adjustments = r2(totals.discount + totals.writeoff + totals.creditNote);
    const received = Math.max(0, r2(paid - adjustments));
    const outstanding = computeOutstanding(inv);

    const [ledgers, cashBank, voucherTypes] = await Promise.all([
        getSettlementLedgerStatus(),
        CashBankAccount.find({ status: { $ne: 'Inactive' } }).select('accountName accountType ledgerId bankName').sort({ accountName: 1 }).lean(),
        VoucherType.find({ nature: 'Receipt', active: { $ne: false } }).select('name').lean(),
    ]);
    const defaultType = pickDefaultReceiptType(voucherTypes);

    return {
        invoice: {
            _id: inv._id,
            invoiceNumber: inv.displayInvoiceNumber || inv.invoiceNumber,
            invoiceDate: inv.invoiceDate,
            customerId: inv.customerId,
            customerName: inv.customerName,
            documentType: inv.documentType || 'Tax Invoice',
            status: inv.status,
            paymentStatus: inv.paymentStatus,
        },
        figures: {
            invoiceTotal: total,
            alreadyReceived: received,
            previousAdjustments: adjustments,
            breakup: { discount: totals.discount, writeoff: totals.writeoff, creditNote: totals.creditNote },
            paidAmount: paid,
            outstanding,
            expectedStatus: computeSettlementStatus(total, paid),
        },
        eligibility,
        permissions: user ? getSettlementPermissions(user) : null,
        ledgers,
        cashBankAccounts: cashBank.map((a) => ({
            _id: a._id,
            accountName: a.accountName,
            accountType: a.accountType,
            bankName: a.bankName || '',
            ledgerLinked: !!a.ledgerId,
        })),
        defaultVoucherTypeId: defaultType?._id || null,
        history,
    };
}

// ---------------------------------------------------------------------------------------------
// Posting
// ---------------------------------------------------------------------------------------------

const invoiceLocks = new Map();
/** Serialises settlements for the same invoice inside this process (double-click / parallel tabs). */
async function withInvoiceLock(key, fn) {
    const prev = invoiceLocks.get(key) || Promise.resolve();
    let release;
    const gate = new Promise((resolve) => { release = resolve; });
    const chain = prev.then(() => gate);
    invoiceLocks.set(key, chain);
    try {
        await prev.catch(() => {});
        return await fn();
    } finally {
        release();
        if (invoiceLocks.get(key) === chain) invoiceLocks.delete(key);
    }
}

function runCreateVoucher(fakeReq) {
    return new Promise((resolve, reject) => {
        const res = {
            statusCode: 200,
            status(code) { this.statusCode = code; return this; },
            send(payload) { resolve(payload); return this; },
            json(payload) { resolve(payload); return this; },
        };
        createVoucher(fakeReq, res, (err) => reject(err || new ApiError(500, 'Voucher creation failed')));
    });
}

const ymd = (d) => new Date(d).toISOString().slice(0, 10);

/** "2026-27" | "2026-2027" -> "2026-2027" (the form used by getFYFromDate); empty -> ''. */
const normalizeFYName = (v) => {
    const s = String(v || '').trim();
    const m = /^(\d{4})-(\d{2})$/.exec(s);
    return m ? `${m[1]}-20${m[2]}` : s;
};

/**
 * @param {object} p
 * @param {string} p.invoiceId
 * @param {object} p.body   amountReceived, discountAllowed, shortPayment, date, cashBankAccountId, instrumentType,
 *                          reference, remarks, requestId, voucherTypeId?
 * @param {object} p.user   req.user
 * @param {string} p.companyId
 */
export async function postInvoiceSettlement({ invoiceId, body = {}, user, companyId, headers = {}, ip = '' }) {
    if (!mongoose.isValidObjectId(invoiceId)) throw bad('Invalid invoice id', 'SETTLE_BAD_ID');

    const requestId = String(body.requestId || '').trim();
    if (requestId.length < 8 || requestId.length > 100) {
        throw bad('requestId is required (unique per settlement attempt) to prevent duplicate saves', 'SETTLE_REQUEST_ID_REQUIRED');
    }

    const bank = parseMoney(body.amountReceived, 'Amount Received');
    const discount = parseMoney(body.discountAllowed, 'Discount Allowed');
    const writeoff = parseMoney(body.shortPayment, 'Short Payment / Write-off');
    const settleTotal = r2(bank + discount + writeoff);
    if (settleTotal <= EPS) {
        throw bad('Enter Amount Received, Discount or Short Payment greater than zero', 'SETTLE_NOTHING_TO_POST');
    }

    // --- permissions (server-side, separate per action) ---
    const perms = getSettlementPermissions(user);
    if (bank > EPS && !perms.canReceive) {
        throw new ApiError(httpStatus.FORBIDDEN, `Permission denied: ${SETTLEMENT_PERMISSIONS.receive} required`);
    }
    if (discount > EPS && !perms.canDiscount) {
        throw new ApiError(httpStatus.FORBIDDEN, `Permission denied: ${SETTLEMENT_PERMISSIONS.discount} required for Discount Allowed`);
    }
    if (writeoff > EPS && !perms.canWriteoff) {
        throw new ApiError(httpStatus.FORBIDDEN, `Permission denied: ${SETTLEMENT_PERMISSIONS.writeoff} required for Short Payment / Write-off`);
    }

    return withInvoiceLock(`${companyId || ''}:${invoiceId}`, async () => {
        // --- idempotent replay (same requestId never posts twice) ---
        const prior = await AccountingAuditLog.findOne({
            moduleSource: SETTLEMENT_SOURCE,
            resourceType: 'SalesInvoice',
            resourceId: invoiceId,
            'newValue.requestId': requestId,
        }).lean();
        if (prior) {
            const summary = await buildInvoiceSettlementSummary(invoiceId, { user });
            return {
                replayed: true,
                voucherId: prior.newValue?.voucherId || null,
                voucherNo: prior.newValue?.voucherNo || prior.voucherNo || '',
                summary,
            };
        }

        // --- fresh invoice state (inside lock) ---
        const inv = await SalesInvoice.findById(invoiceId).lean();
        if (!inv) throw new ApiError(httpStatus.NOT_FOUND, 'Sales Invoice not found');
        const series = inv.seriesId ? await InvoiceSeries.findById(inv.seriesId).lean() : null;
        const eligibility = getSettlementEligibility(inv, series);
        if (!eligibility.canSettle) throw bad(eligibility.reason, eligibility.code);

        const outstandingBefore = computeOutstanding(inv);
        if (settleTotal > outstandingBefore + 0.005) {
            throw bad(
                `Total settlement ₹${settleTotal.toFixed(2)} exceeds invoice outstanding ₹${outstandingBefore.toFixed(2)}`,
                'SETTLE_OVER_SETTLEMENT',
                { outstanding: outstandingBefore, requested: settleTotal },
            );
        }

        // --- receipt date ---
        const date = body.date ? new Date(body.date) : new Date();
        if (Number.isNaN(date.getTime())) throw bad('Receipt date is invalid', 'SETTLE_BAD_DATE');
        // Receipt date may be before / on / after the invoice date (customers pay in advance).
        // It must still fall in the selected financial year; the voucher engine then enforces
        // FY master (defined + not closed) and accounting period locks exactly as for any receipt.
        const receiptFY = getFYFromDate(date);
        const selectedFY = normalizeFYName(body.financialYear);
        if (selectedFY && receiptFY !== selectedFY) {
            throw bad(
                `Receipt date ${ymd(date)} is outside the selected financial year ${selectedFY}`,
                'SETTLE_DATE_OUTSIDE_FY',
                { financialYear: selectedFY, receiptDate: ymd(date) },
            );
        }
        const isAdvanceReceipt = !!(inv.invoiceDate && ymd(date) < ymd(inv.invoiceDate));

        // --- customer ledger (same authoritative resolver as Receipt Entry / Ledger Linking Utility) ---
        const CustomerModel = mongoose.models.Customer || (await import('../models/customer.model.js')).default;
        const customer = inv.customerId ? await CustomerModel.findById(inv.customerId).lean() : null;
        if (!customer) throw bad('Customer of this invoice was not found', 'SETTLE_CUSTOMER_LEDGER_INVALID');
        const resolved = await resolveCustomerLedger(customer);
        if (!resolved.ledger) {
            throw bad(
                `Accounting Ledger for "${inv.customerName}" not found. Link the customer to a ledger first (Admin → Ledger Linking Utility).`,
                'SETTLE_CUSTOMER_LEDGER_INVALID',
            );
        }
        const custLedger = resolved.ledger;
        if (companyId && custLedger.companyId && String(custLedger.companyId) !== String(companyId)) {
            throw bad('Customer ledger belongs to another company', 'SETTLE_CUSTOMER_LEDGER_INVALID');
        }

        // --- bank / cash (only when money is received) ---
        let bankInfo = null;
        let instrumentType = String(body.instrumentType || '').trim();
        const reference = String(body.reference || '').trim();
        if (bank > EPS) {
            bankInfo = await assertBankCashUsable(body.cashBankAccountId, companyId);
            if (!instrumentType) throw bad('Select the Payment Mode', 'SETTLE_MODE_REQUIRED');
            if (instrumentType === 'Cheque' && !reference) {
                throw bad('Cheque Number is required for Cheque', 'SETTLE_REFERENCE_REQUIRED');
            }
        }

        // --- adjustment ledgers ---
        let discLedger = null;
        let woLedger = null;
        if (discount > EPS) {
            discLedger = await resolveLedgerByDef(SETTLEMENT_LEDGER_DEFS.DISCOUNT_ALLOWED);
            if (!discLedger) {
                throw bad(
                    'Discount Allowed ledger is not configured. Ask an Admin to create it (Accounts → Ledger Master, group Indirect Expenses) or use "Create settlement ledgers" in this dialog.',
                    'SETTLE_DISCOUNT_LEDGER_MISSING',
                    { ...ledgerStatusRow(SETTLEMENT_LEDGER_DEFS.DISCOUNT_ALLOWED, null) },
                );
            }
        }
        if (writeoff > EPS) {
            woLedger = await resolveLedgerByDef(SETTLEMENT_LEDGER_DEFS.SHORT_PAYMENT_WRITEOFF);
            if (!woLedger) {
                throw bad(
                    'Short Payment / Write-off ledger is not configured. Ask an Admin to create it (Accounts → Ledger Master, group Indirect Expenses) or use "Create settlement ledgers" in this dialog.',
                    'SETTLE_WRITEOFF_LEDGER_MISSING',
                    { ...ledgerStatusRow(SETTLEMENT_LEDGER_DEFS.SHORT_PAYMENT_WRITEOFF, null) },
                );
            }
        }

        const vType = await resolveReceiptVoucherType(body.voucherTypeId);
        const remarks = String(body.remarks || '').trim();
        const invNo = inv.displayInvoiceNumber || inv.invoiceNumber;
        const advanceNote = isAdvanceReceipt
            ? ` (Advance receipt dated ${ymd(date)}, before invoice date ${ymd(inv.invoiceDate)}; allocated ${ymd(new Date())})`
            : '';
        const narration = `Receipt against Sales Invoice ${invNo}${advanceNote}${remarks ? ` — ${remarks}` : ''} [SIS:${requestId}]`;

        const common = {
            adjustmentType: 'Against Bill',
            refId: inv._id,
            refModel: 'SalesInvoice',
            refNumber: invNo,
        };
        const adjustments = [];
        if (bank > EPS) adjustments.push({ ...common, amount: bank, remarks: remarks || 'Receipt against invoice' });
        if (discount > EPS) {
            adjustments.push({
                ...common,
                amount: 0,
                discountAmount: discount,
                discountLedgerId: discLedger._id,
                discountReason: `Discount Allowed${remarks ? ` — ${remarks}` : ''}`,
                remarks: remarks || 'Discount Allowed',
            });
        }
        if (writeoff > EPS) {
            adjustments.push({
                ...common,
                amount: 0,
                discountAmount: writeoff,
                discountLedgerId: woLedger._id,
                discountReason: `Short Payment / Write-off${remarks ? ` — ${remarks}` : ''}`,
                remarks: remarks || 'Short Payment / Write-off',
            });
        }

        const voucherBody = {
            voucherTypeId: String(vType._id),
            nature: 'Receipt',
            date,
            financialYear: getFYFromDate(date),
            totalAmount: bank,
            partyId: custLedger._id,
            narration,
            paymentMode: bank > EPS ? 'Cash/Bank' : 'Adjustment',
            instrumentType: bank > EPS ? instrumentType : 'Adjustment',
            instrumentNo: bank > EPS ? reference : '',
            bankReference: bank > EPS ? reference : '',
            items: [{
                ledgerId: custLedger._id,
                ledgerName: custLedger.name,
                amount: bank,
                type: 'Credit',
                narration,
                adjustments,
            }],
        };
        if (bank > EPS) voucherBody.cashBankAccountId = bankInfo.account._id;

        const fakeReq = {
            body: voucherBody,
            user,
            companyId,
            params: {},
            query: {},
            headers,
            ip,
        };
        const result = await runCreateVoucher(fakeReq);
        const voucher = result?.data;
        if (!voucher?._id) throw new ApiError(httpStatus.INTERNAL_SERVER_ERROR, 'Receipt voucher was not created');

        // --- read back what the engine produced (never set manually) ---
        const after = await SalesInvoice.findById(inv._id).lean();
        const outstandingAfter = computeOutstanding(after);
        const expectedPaid = r2((inv.paidAmount || 0) + settleTotal);
        const consistent = Math.abs(r2(after.paidAmount) - expectedPaid) <= 0.01
            && after.paymentStatus === computeSettlementStatus(invoiceTotal(after), after.paidAmount);
        if (!consistent) {
            console.error(`[SalesInvoiceSettlement] status/paid mismatch for ${invNo}: paid=${after.paidAmount} expected=${expectedPaid} status=${after.paymentStatus}`);
        }

        let auditWarning = '';
        try {
            await logAccountingAudit({
                action: 'CREATE',
                moduleSource: SETTLEMENT_SOURCE,
                resourceType: 'SalesInvoice',
                resourceId: inv._id,
                voucherNo: voucher.voucherNo,
                financialYear: voucher.financialYear || voucherBody.financialYear,
                userId: user?.id || user?._id,
                reason: remarks,
                ipAddress: String(ip || ''),
                oldValue: { outstanding: outstandingBefore, paidAmount: r2(inv.paidAmount), paymentStatus: inv.paymentStatus },
                newValue: {
                    source: SETTLEMENT_SOURCE,
                    requestId,
                    invoiceId: String(inv._id),
                    invoiceNumber: invNo,
                    customerId: inv.customerId ? String(inv.customerId) : null,
                    customerName: inv.customerName,
                    customerLedgerId: String(custLedger._id),
                    originalOutstanding: outstandingBefore,
                    receiptDate: ymd(date),
                    voucherDate: ymd(voucher.date || date),
                    invoiceDate: inv.invoiceDate ? ymd(inv.invoiceDate) : null,
                    isAdvanceReceipt,
                    settlementDate: ymd(new Date()),
                    amountReceived: bank,
                    discount,
                    writeOff: writeoff,
                    balanceAfter: outstandingAfter,
                    statusAfter: after.paymentStatus,
                    voucherId: String(voucher._id),
                    voucherNo: voucher.voucherNo,
                    bankCashLedgerId: bankInfo ? String(bankInfo.ledger._id) : null,
                    bankCashLedgerName: bankInfo ? bankInfo.ledger.name : null,
                    paymentMode: bank > EPS ? instrumentType : null,
                    reference,
                    userId: String(user?.id || user?._id || ''),
                    userName: user?.name || '',
                    at: new Date().toISOString(),
                },
            });
        } catch (e) {
            auditWarning = 'Settlement posted but the settlement audit row could not be written';
            console.error('[SalesInvoiceSettlement] audit write failed:', e?.message);
        }

        const summary = await buildInvoiceSettlementSummary(invoiceId, { user });
        return {
            replayed: false,
            voucherId: voucher._id,
            voucherNo: voucher.voucherNo,
            amounts: { amountReceived: bank, discount, writeOff: writeoff, total: settleTotal },
            balanceAfter: outstandingAfter,
            paymentStatus: after.paymentStatus,
            auditWarning,
            summary,
        };
    });
}
