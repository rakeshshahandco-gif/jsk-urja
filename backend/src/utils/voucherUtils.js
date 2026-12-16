import httpStatus from 'http-status';
import { ApiError } from './ApiError.js';
import { VoucherType } from '../models/voucherType.model.js';
import { Voucher } from '../models/voucher.model.js';
import { getFYFromDate, getShortFY } from './fyUtils.js';

const r2 = (n) => Math.round((n || 0) * 100) / 100;

export const calculateVoucherGstTotals = (items, gstType) => {
    let totalTaxable = 0, totalCgst = 0, totalSgst = 0, totalIgst = 0;
    const isIGST = gstType === 'IGST';

    const updatedItems = items.map(item => {
        const taxableAmount = r2(item.amount);
        let cgstAmount = 0, sgstAmount = 0, igstAmount = 0;
        let gstRate = Number(item.gstRate || 0);

        if (gstRate > 0) {
            if (isIGST) {
                igstAmount = r2(taxableAmount * gstRate / 100);
            } else {
                cgstAmount = r2(taxableAmount * (gstRate / 2) / 100);
                sgstAmount = r2(taxableAmount * (gstRate / 2) / 100);
            }
        }

        totalTaxable += taxableAmount;
        totalCgst += cgstAmount;
        totalSgst += sgstAmount;
        totalIgst += igstAmount;

        return {
            ...item,
            taxableAmount,
            cgstAmount,
            sgstAmount,
            igstAmount,
            totalAmount: r2(taxableAmount + cgstAmount + sgstAmount + igstAmount)
        };
    });

    const rawTotal = r2(totalTaxable + totalCgst + totalSgst + totalIgst);
    const grandTotal = Math.round(rawTotal);
    const roundOff = r2(grandTotal - rawTotal);

    return {
        updatedItems,
        totalTaxableAmount: r2(totalTaxable),
        totalCgst: r2(totalCgst),
        totalSgst: r2(totalSgst),
        totalIgst: r2(totalIgst),
        totalTax: r2(totalCgst + totalSgst + totalIgst),
        roundOff,
        grandTotal
    };
};

const VOUCHER_NO_INDEX_CACHE_MS = 10 * 60 * 1000;
const MAX_VOUCHER_NO_SKIPS = 5000;
let globalVoucherNoIndexCache = { at: 0, value: null };

/**
 * Some databases (e.g. production) still carry the legacy single-field UNIQUE index
 * `vouchers.voucherNo_1` in addition to the compound {financialYear, voucherType, voucherNo}.
 * Under that index a number is unique across every series/FY, so two series that share the
 * same generated prefix (e.g. RECEIPT VOUCHER and JOURNAL(Receipt) -> "26-27/RV/....") collide.
 * Unknown / unreadable => assume present (safe: only costs a skipped number).
 */
export const hasGlobalVoucherNoUniqueIndex = async () => {
    const now = Date.now();
    if (globalVoucherNoIndexCache.value !== null && now - globalVoucherNoIndexCache.at < VOUCHER_NO_INDEX_CACHE_MS) {
        return globalVoucherNoIndexCache.value;
    }
    let value = true;
    try {
        const indexes = await Voucher.collection.indexes();
        value = indexes.some((i) => {
            const keys = Object.keys(i.key || {});
            return !!i.unique && keys.length === 1 && keys[0] === 'voucherNo';
        });
    } catch {
        value = true;
    }
    globalVoucherNoIndexCache = { at: now, value };
    return value;
};

export const resetVoucherNoIndexCache = () => {
    globalVoucherNoIndexCache = { at: 0, value: null };
};

// Native collection calls deliberately bypass the tenant plugin: a global unique index ignores company.
const isVoucherNoTakenGlobally = async (voucherNo, session) => {
    const doc = await Voucher.collection.findOne(
        { voucherNo },
        { projection: { _id: 1 }, session: session || undefined },
    );
    return !!doc;
};

const highestIssuedSuffix = async (seriesPrefix, session) => {
    const esc = seriesPrefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const rows = await Voucher.collection
        .aggregate(
            [
                { $match: { voucherNo: { $regex: `^${esc}\\d+$` } } },
                { $project: { n: { $toLong: { $substrCP: ['$voucherNo', seriesPrefix.length, 12] } } } },
                { $group: { _id: null, max: { $max: '$n' } } },
            ],
            { session: session || undefined },
        )
        .toArray();
    return Number(rows[0]?.max) || 0;
};

export const getNextVoucherNo = async (typeId, date, session) => {
    const fy = getFYFromDate(date || new Date());
    const shortFy = getShortFY(fy);
    const guardGlobally = await hasGlobalVoucherNoUniqueIndex();
    let jumped = false;

    for (let attempt = 0; attempt < MAX_VOUCHER_NO_SKIPS; attempt += 1) {
        // Atomic increment (persisted with the caller's transaction, so skipped numbers stay skipped)
        const vType = await VoucherType.findByIdAndUpdate(
            typeId,
            { $inc: { nextNumber: 1 } },
            { session, new: false }
        );

        if (!vType) throw new ApiError(httpStatus.NOT_FOUND, 'Voucher type not found');

        const num = vType.nextNumber;

        let prefix = String(vType.prefix || '').replace(/\/+$/, '');
        if (!prefix) {
            const naturePrefixes = {
                'Receipt': 'RV',
                'Payment': 'PV',
                'Contra': 'CV',
                'Journal': 'JV',
                'Expense': 'EV',
                'Debit Note': 'DN',
                'Credit Note': 'CN',
                'Sales': 'SI',
                'Purchase': 'PI'
            };
            prefix = naturePrefixes[vType.nature] || 'V';
        }

        const seriesPrefix = `${shortFy}/${prefix}/`;
        const vNo = `${seriesPrefix}${String(num).padStart(4, '0')}`;

        // Same company/FY/series (compound unique index) - unchanged behaviour
        let taken = !!(await Voucher.findOne({ financialYear: fy, voucherType: typeId, voucherNo: vNo }).session(session));
        // Legacy global unique voucherNo index: number held by ANY series/FY/company/status counts as taken
        if (!taken && guardGlobally) taken = await isVoucherNoTakenGlobally(vNo, session);
        if (!taken) return vNo;

        // First clash under the global guard: jump the counter past everything already issued for this prefix
        if (guardGlobally && !jumped) {
            jumped = true;
            const highest = await highestIssuedSuffix(seriesPrefix, session);
            if (highest >= num) {
                await VoucherType.updateOne({ _id: typeId }, { $max: { nextNumber: highest + 1 } }, { session });
            }
        }
    }

    throw new ApiError(
        httpStatus.CONFLICT,
        'Could not allocate a free voucher number for this series. Please contact the administrator.',
    );
};
