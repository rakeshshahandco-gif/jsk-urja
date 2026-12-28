import mongoose from 'mongoose';
import { asyncHandler } from '../utils/asyncHandler.js';
import logger from '../utils/logger.js';
import { checkUserPermission } from '../utils/permissionUtils.js';
import { describeBomPdfFailure } from '../utils/bomPdfLaunch.util.js';
import { CompanyProfile } from '../models/companyProfile.model.js';
import { Item } from '../models/item.model.js';
import Customer from '../models/customer.model.js';
import { Supplier } from '../models/supplier.model.js';
import PDFService from '../services/pdf.service.js';
import {
    getRawMaterialReport,
    getFinishedGoodsReport,
    getStockMovementLedger,
} from './stock.controller.js';
import {
    resolveExportColumns,
    buildStockExportDocument,
    renderStockReportPdf,
    renderStockReportXlsx,
    buildStockExportFileName,
    formatDateTimeIst,
    ymdToDmy,
} from '../services/stockReportExport.service.js';

const REPORTS = {
    raw: {
        title: 'Raw Material Stock Report',
        fileTitle: 'Raw_Material_Stock_Report',
        subtitle: 'Opening + Purchase − Consumed − Replacement − Rejection = Closing',
        permissionKey: 'inventory.raw_material_report.view',
        handler: getRawMaterialReport,
        queryKeys: ['dateFrom', 'dateTo', 'search'],
    },
    fg: {
        title: 'Finished Goods Stock Report',
        fileTitle: 'Finished_Goods_Stock_Report',
        subtitle: 'Opening + Production + Conversion In − Sales − Replacement Dispatch − Conversion Out = Closing',
        permissionKey: 'inventory.finished_goods_report.view',
        handler: getFinishedGoodsReport,
        queryKeys: ['dateFrom', 'dateTo', 'search'],
    },
    ledger: {
        title: 'Stock Movement Ledger',
        fileTitle: 'Stock_Movement_Ledger',
        subtitle: '',
        permissionKey: 'inventory.stock_ledger.view',
        handler: getStockMovementLedger,
        queryKeys: ['dateFrom', 'dateTo', 'itemId', 'partyId', 'search', 'includeCancelled', 'financialYear'],
    },
};

const HANDLER_TIMEOUT_MS = 120000;
const ADMIN_ROLES = new Set(['admin', 'superadmin', 'system admin', 'systemadmin']);
const YMD = /^\d{4}-\d{2}-\d{2}$/;

function canExport(user, cfg) {
    if (!user) return false;
    const role = String(user.roleName || user.role?.name || (typeof user.role === 'string' ? user.role : '') || '').trim().toLowerCase();
    if (ADMIN_ROLES.has(role)) return true;
    return checkUserPermission(user, 'inventory') || checkUserPermission(user, cfg.permissionKey);
}

/** Runs an existing report handler with its own query and resolves the JSON body it sends. */
function captureHandlerJson(handler, req, query) {
    return new Promise((resolve, reject) => {
        let settled = false;
        let statusCode = 200;
        let timer = null;
        const finish = (fn, value) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            fn(value);
        };
        const subReq = Object.create(req);
        Object.defineProperty(subReq, 'query', { value: query, writable: true, enumerable: true, configurable: true });
        const res = {
            status(code) { statusCode = code; return res; },
            setHeader() { return res; },
            set() { return res; },
            json(body) {
                if (statusCode >= 400) {
                    const err = new Error(body?.message || 'Report could not be generated');
                    err.statusCode = statusCode;
                    finish(reject, err);
                } else {
                    finish(resolve, body);
                }
                return res;
            },
            send(body) { return res.json(body); },
        };
        // asyncHandler-wrapped handlers return undefined, so completion is only known via res.json / next(err).
        timer = setTimeout(() => finish(reject, new Error('Report handler timed out')), HANDLER_TIMEOUT_MS);
        try {
            Promise.resolve(handler(subReq, res, (err) => finish(reject, err || new Error('Report handler did not respond'))))
                .catch((err) => finish(reject, err));
        } catch (err) {
            finish(reject, err);
        }
    });
}

const fail = (res, status, message) => res.status(status).json({ success: false, statusCode: status, message });

async function describeLedgerFilters(query) {
    const filters = [];
    if (query.itemId) {
        const item = await Item.findById(query.itemId).select('itemCode itemName').lean();
        filters.push({ label: 'Item', value: item ? `[${item.itemCode}] ${item.itemName}` : 'Unknown item' });
    }
    if (query.partyId) {
        const [customer, supplier] = await Promise.all([
            Customer.findById(query.partyId).select('customerName').lean(),
            Supplier.findById(query.partyId).select('supplierName').lean(),
        ]);
        filters.push({ label: 'Party', value: customer?.customerName || supplier?.supplierName || 'Selected party' });
    }
    filters.push({ label: 'Show Cancelled', value: query.includeCancelled === 'true' ? 'Yes' : 'No' });
    return filters;
}

/**
 * GET /api/v1/stock/report-export?report=raw|fg|ledger&format=pdf|xlsx&columns=a,b&…
 * Uses the same handlers (and therefore the same figures) as the on-screen reports.
 */
export const exportStockReport = asyncHandler(async (req, res) => {
    const reportKey = String(req.query.report || '');
    const format = String(req.query.format || '');
    const cfg = REPORTS[reportKey];
    if (!cfg) return fail(res, 400, 'Unknown report.');
    if (format !== 'pdf' && format !== 'xlsx') return fail(res, 400, 'Unsupported export format.');
    if (!canExport(req.user, cfg)) return fail(res, 403, 'You do not have permission to export this report.');

    const query = {};
    for (const key of cfg.queryKeys) {
        const v = req.query[key];
        if (typeof v === 'string' && v !== '') query[key] = v;
    }
    for (const key of ['dateFrom', 'dateTo']) {
        if (query[key] && !YMD.test(query[key])) return fail(res, 400, 'Invalid date. Use YYYY-MM-DD.');
    }
    if (query.dateFrom && query.dateTo && query.dateFrom > query.dateTo) return fail(res, 400, 'From date cannot be after To date.');
    for (const key of ['itemId', 'partyId']) {
        if (query[key] && !mongoose.Types.ObjectId.isValid(query[key])) return fail(res, 400, `Invalid ${key === 'itemId' ? 'item' : 'party'}.`);
    }
    if (reportKey === 'ledger') {
        if (!query.itemId) return fail(res, 400, 'Select an item to export its Stock Movement Ledger.');
        query.includeCancelled = query.includeCancelled === 'true' ? 'true' : 'false';
    }

    const columns = resolveExportColumns(reportKey, req.query.columns);
    const started = Date.now();

    const body = await captureHandlerJson(cfg.handler, req, query);
    const payload = body?.data;

    const company = await CompanyProfile.findOne().lean();
    const companyName = company?.companyName || req.company?.companyName || req.company?.name || '';
    const filters = reportKey === 'ledger' ? await describeLedgerFilters(query) : [];
    if (query.search) filters.unshift({ label: 'Search', value: query.search });

    const periodFromDmy = ymdToDmy(query.dateFrom);
    const periodToDmy = ymdToDmy(query.dateTo);
    const meta = {
        fyLabel: String(req.query.fyLabel || req.query.financialYear || '').slice(0, 40),
        periodText: periodFromDmy && periodToDmy ? `${periodFromDmy} to ${periodToDmy}` : periodFromDmy ? `From ${periodFromDmy}` : periodToDmy ? `Up to ${periodToDmy}` : 'All dates',
        periodFromDmy,
        filters,
        generatedAt: formatDateTimeIst(new Date()),
    };

    const doc = buildStockExportDocument({
        report: reportKey,
        payload,
        columns,
        meta,
        title: cfg.title,
        subtitle: cfg.subtitle,
        companyName,
    });

    let itemCode = '';
    if (reportKey === 'ledger') {
        const itemFilter = filters.find((f) => f.label === 'Item');
        itemCode = (/^\[([^\]]+)\]/.exec(itemFilter?.value || '') || [])[1] || '';
    }
    const fileName = buildStockExportFileName({ fileTitle: cfg.fileTitle, dateFrom: query.dateFrom, dateTo: query.dateTo, itemCode, ext: format });

    let buffer;
    let pages = '';
    if (format === 'pdf') {
        try {
            const out = await renderStockReportPdf(doc, { logoBase64: PDFService.getLogoBase64(company) });
            buffer = out.buffer;
            pages = out.layout?.orientation || '';
        } catch (error) {
            logger.error(`[Stock report PDF] ${reportKey} failed: ${error?.message || error}`);
            if (error?.statusCode === 429) return fail(res, 429, error.message);
            if (/columns do not fit/i.test(String(error?.message))) return fail(res, 422, 'The selected columns do not fit on an A4 page. Please hide some columns and try again.');
            const failure = describeBomPdfFailure(error);
            if (failure.status === 503) return fail(res, 503, failure.message);
            if (failure.status === 504) return fail(res, 504, 'Stock report PDF generation took too long. Please narrow the period and try again.');
            return fail(res, 500, 'Unable to generate the stock report PDF. Please try again or contact the administrator.');
        }
    } else {
        buffer = await renderStockReportXlsx(doc);
    }

    logger.info(`[Stock report export] ${reportKey} ${format} rows=${doc.dataRows.length} cols=${columns.length} ${pages} ${Date.now() - started}ms`);

    res.setHeader('Content-Type', format === 'pdf' ? 'application/pdf' : 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="${fileName}"; filename*=UTF-8''${encodeURIComponent(fileName)}`);
    res.setHeader('Access-Control-Expose-Headers', 'Content-Disposition');
    res.setHeader('Cache-Control', 'no-store');
    res.send(buffer);
});
