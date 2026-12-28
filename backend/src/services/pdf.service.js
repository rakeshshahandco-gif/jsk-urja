import puppeteer from 'puppeteer';
import { numberToWords } from '../utils/numberToWords.js';
import fs from 'fs';
import path from 'path';
import {
    buildSalesOrderFlowHtml,
    buildSalesOrderBlockHtml,
    SO_PRINT_BASE_CSS,
} from '../templates/salesOrderPrintHtml.js';
import { PrintFormatService } from './printFormat.service.js';
import { billToStatePair, shipToStatePair, formatStatePair } from '../utils/documentAddress.util.js';
import { buildPdfFormatCss, isLivePrintFormat } from '../utils/printFormatRuntime.js';
import { buildPurchaseOrderPrintHtml } from '../templates/purchaseOrderPrintHtml.js';
import { buildBomPrintHtml, bomPrintHtmlContainsCostLeak } from '../templates/bomPrintHtml.js';
import { getBomPdfLaunchOptions } from '../utils/bomPdfLaunch.util.js';

/**
 * PDF Service for generating high-quality document PDFs using Puppeteer
 * Matching the "Actual Existing" JSK Innovative Tech format exactly.
 */
class PDFService {
    /**
     * Map a public URL/path to candidate filesystem paths (repo public/ + cwd).
     * Prefer Git-tracked branding assets over localhost-only or Render temp uploads.
     */
    static resolvePublicAssetCandidates(urlOrPath) {
        const raw = String(urlOrPath || '').trim();
        if (!raw || raw === '__none__') return [];

        let rel = raw;
        try {
            if (/^https?:\/\//i.test(raw)) {
                const u = new URL(raw);
                rel = u.pathname || '';
            }
        } catch {
            /* keep rel as-is */
        }

        // Strip query/hash (e.g. ?v=urja-doc-1 cache buster)
        rel = rel.split('?')[0].split('#')[0];

        // Only load stable public paths from disk (not remote/temp uploads)
        if (!rel.startsWith('/branding/') && !rel.startsWith('/logo.')) {
            return [];
        }

        const cleaned = rel.replace(/^\/+/, '');
        const roots = [
            path.join(process.cwd(), 'public'),
            path.join(process.cwd(), '..', 'public'),
            path.resolve('public'),
            path.resolve('../public'),
        ];
        return roots.map((root) => path.join(root, cleaned));
    }

    /**
     * Get logo as base64 for reliable rendering in PDFs.
     * Priority: company print/main logo (public path) → JSK URJA approved asset → legacy logo.jpeg.
     */
    static getLogoBase64(company = null) {
        try {
            const mimeFor = (filePath) => {
                const ext = path.extname(filePath).toLowerCase();
                if (ext === '.png') return 'image/png';
                if (ext === '.webp') return 'image/webp';
                if (ext === '.gif') return 'image/gif';
                return 'image/jpeg';
            };

            const tryRead = (candidates) => {
                for (const logoPath of candidates) {
                    if (logoPath && fs.existsSync(logoPath)) {
                        const bitmap = fs.readFileSync(logoPath);
                        return `data:${mimeFor(logoPath)};base64,${Buffer.from(bitmap).toString('base64')}`;
                    }
                }
                return '';
            };

            const companyLogo = String(company?.printLogoUrl || company?.logoUrl || '').trim();
            if (companyLogo === '__none__') return '';

            if (companyLogo) {
                const fromCompany = tryRead(this.resolvePublicAssetCandidates(companyLogo));
                if (fromCompany) return fromCompany;
            }

            const companyName = String(company?.companyName || company?.name || '').toUpperCase();
            const isJskUrjaCompany =
                companyName.includes('JSK') &&
                (companyName.includes('INNOVATIVE') || companyName.includes('URJA'));

            // Approved login-page JSK URJA asset — only for JSK company (or when company unknown)
            if (isJskUrjaCompany || !company) {
                const approved = tryRead([
                    ...this.resolvePublicAssetCandidates('/branding/companies/jsk-urja-logo-ui.png'),
                    ...this.resolvePublicAssetCandidates('/branding/companies/jsk-urja-logo.jpg'),
                ]);
                if (approved) return approved;
            }

            return tryRead([
                path.resolve('public/logo.jpeg'),
                path.resolve('../public/logo.jpeg'),
                path.join(process.cwd(), 'public/logo.jpeg'),
                path.join(process.cwd(), '..', 'public', 'logo.jpeg'),
            ]);
        } catch (e) {
            console.error('[PDF Service] Logo load error:', e.message);
        }
        return '';
    }

    /**
     * Common Styles for all documents
     */
    static getCommonStyles() {
        return `
            <style>
                @import url('https://fonts.googleapis.com/css2?family=Roboto:wght@300;400;500;700;900&display=swap');
                * { box-sizing: border-box; font-family: 'Roboto', 'Helvetica', sans-serif; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
                body { margin: 0; padding: 12mm; color: #000; background: #fff; font-size: 9pt; line-height: 1.2; }
                
                /* Header Section */
                .header-table { width: 100%; border-bottom: 2px solid #000; margin-bottom: 10px; border-collapse: collapse; }
                .logo-cell { width: 100px; padding-bottom: 10px; }
                .logo-img { max-height: 55px; max-width: 110px; object-fit: contain; }
                .company-cell { padding-bottom: 10px; padding-left: 10px; text-align: left; vertical-align: top; }
                .company-header h1 { margin: 0; font-size: 17pt; font-weight: 900; line-height: 1.1; text-transform: uppercase; }
                .company-addr { font-size: 7.5pt; color: #000; margin-top: 2px; line-height: 1.2; font-weight: 400; }
                
                .doc-identity-cell { width: 150px; text-align: right; vertical-align: top; padding-bottom: 10px; }
                .doc-type-box { display: inline-block; border: 1px solid #000; padding: 5px 15px; font-size: 15pt; font-weight: 900; text-transform: uppercase; margin-bottom: 5px; }
                .doc-number { font-size: 13pt; font-weight: 700; }
                
                /* Party Info Section */
                .info-table { width: 100%; border-collapse: collapse; margin-bottom: 15px; }
                .info-label { font-weight: 900; width: 135px; white-space: nowrap; font-size: 9pt; vertical-align: top; }
                .info-value { font-weight: 400; text-transform: uppercase; font-size: 9pt; vertical-align: top; }
                .info-col-right { text-align: right; }

                /* Items Table */
                .items-table { width: 100%; border-collapse: collapse; border: 1.5px solid #000; table-layout: fixed; }
                .items-table th { 
                    border: 1px solid #000; padding: 5px 3px; font-size: 7.5pt; font-weight: 900; 
                    text-transform: uppercase; background: #fff; text-align: left;
                }
                .items-table td { border: 1px solid #000; padding: 4px 5px; font-size: 8.5pt; vertical-align: top; word-wrap: break-word; }
                .text-center { text-align: center; }
                .text-right { text-align: right; }
                
                .total-qty-row { font-weight: 900; background: #fff; height: 25px; }
                
                /* Summary Section (Bottom Right) */
                .bottom-section { display: flex; justify-content: flex-end; width: 100%; margin-top: 5px; }
                .summary-table { width: 280px; border-collapse: collapse; border: 1px solid #000; }
                .summary-table td { padding: 3px 8px; font-size: 8.5pt; border: 1px solid #000; }
                .summary-label { font-weight: 700; text-align: left; width: 140px; }
                .summary-value { font-weight: 900; text-align: right; }
                
                .in-words { border: 1px solid #000; border-top: none; padding: 4px 8px; font-size: 8pt; font-style: italic; font-weight: 700; border-left: 1px solid #000; border-right: 1px solid #000; border-bottom: 1px solid #000; width: 280px; margin-left: auto; text-align: right; }

                /* Final Footer */
                .final-footer { 
                    margin-top: 25px;
                    display: grid; grid-template-columns: 1.2fr 0.8fr 1fr; 
                    align-items: flex-end; border-top: 2px solid #000; padding-top: 10px; 
                }
                .bank-info { font-size: 7.2pt; line-height: 1.3; }
                .bank-info strong { font-weight: 900; font-size: 7.5pt; text-transform: uppercase; }
                .footer-notice { font-size: 6.5pt; text-align: center; font-style: italic; padding: 0 10px; color: #333; }
                .signatory-box { text-align: right; }
                .signatory-title { font-size: 7.5pt; font-weight: 900; text-transform: uppercase; margin-bottom: 5px; }
                .signatory-name { font-size: 9pt; font-weight: 900; text-transform: uppercase; margin-bottom: 8px; color: #000; }
                .signatory-label { font-size: 8pt; font-weight: 900; text-transform: uppercase; border-top: 1px solid #000; display: inline-block; padding-top: 2px; }
                .page-counter { font-size: 7pt; color: #777; margin-top: 3px; }

                @page { margin: 10mm 12mm; size: A4 portrait; }
            </style>
        `;
    }

    /**
     * Generate PDF reflecting the EXACT current JSK format as requested.
     */
    static async generateDocumentPDF(docData, company, type, user) {
        const isSO = type === 'Sales Order';
        const isPO = type === 'Purchase Order';
        const isSI = type === 'Sales Invoice';

        // Choose the template logic
        if (isPO) {
            return this.generatePurchaseOrderPDF(docData, company, user);
        }
        if (isSO) {
            return this.generateSalesOrderPDF(docData, company, user);
        }
        if (isSI) {
            return this.generateSalesInvoicePDF(docData, company, user);
        }

        const logoBase64 = this.getLogoBase64(company);
        const docNumber = isSO ? docData.soNumber : (isSI ? (docData.displayInvoiceNumber || docData.invoiceNumber) : docData.poNumber);
        const docDate = isSO ? docData.soDate : (isSI ? docData.invoiceDate : docData.poDate);
        
        const partyName = isPO ? (docData.supplierName || docData.supplierId?.supplierName) : docData.customerName;
        const billingAddr = isPO ? (docData.supplierAddress || docData.supplierId?.address) : (docData.billingAddressSnapshot?.formatted || docData.billingAddress);
        const docShipAddr = docData.shippingAddressSnapshot?.formatted || docData.shippingAddress;
        const shippingAddr = isSI ? (docShipAddr || billingAddr) : (isPO ? billingAddr : (docShipAddr || billingAddr));
        
        const partyState = isPO ? (docData.supplierState || docData.supplierId?.state) : (docData.billingState || docData.customerState);
        const partyStateCode = isPO ? '' : (docData.billingStateCode || docData.shippingStateCode);
        const partyGst = isPO ? (docData.supplierGstin || docData.supplierId?.gstNumber) : (docData.customerGstin || docData.shippingGstin);

        const items = docData.items || [];
        const grandTotal = docData.roundedTotal || docData.grandTotal || 0;
        const totalQty = items.reduce((sum, it) => sum + (Number(it.qty) || 0), 0);
        const amountInWords = docData.amountInWords || numberToWords(grandTotal);
        
        const gstApplicable = docData.gstApplicable !== false;
        const isIGST = docData.gstType === 'IGST';

        let docTitle = type.toUpperCase();
        if (isSI) {
            docTitle = gstApplicable ? 'TAX INVOICE' : 'SALES INVOICE';
        }

        const htmlContent = `
            <!DOCTYPE html>
            <html>
            <head>
                <meta charset="UTF-8">
                <style>
                    @import url('https://fonts.googleapis.com/css2?family=Inter:wght@400;700;800;900&display=swap');
                    * { box-sizing: border-box; font-family: sans-serif; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
                    body { margin: 0; padding: 10mm; color: #000; background: #fff; font-size: 9pt; line-height: 1.25; }
                    
                    .header-container { display: flex; justify-content: space-between; align-items: flex-start; margin-bottom: 15px; border-bottom: 2px solid #000; padding-bottom: 15px; }
                    .company-info { display: flex; gap: 20px; align-items: flex-start; }
                    .logo-img { max-height: 65px; max-width: 150px; object-fit: contain; }
                    .company-details h1 { margin: 0; font-size: 20pt; font-weight: 900; line-height: 1.1; text-transform: uppercase; }
                    .company-addr { font-size: 8.5pt; color: #000; margin-top: 4px; line-height: 1.3; font-weight: 400; max-width: 450px; }
                    
                    .doc-meta { text-align: right; }
                    .doc-title { font-size: 18pt; font-weight: 900; border: 2px solid #000; padding: 2px 12px; display: inline-block; margin-bottom: 5px; }
                    .doc-id { font-size: 14pt; font-weight: 800; }

                    .bill-ship-row { display: grid; grid-template-columns: 1fr 1fr; gap: 20px; margin-bottom: 15px; }
                    .address-box { border: 1px solid #000; padding: 8px; min-height: 100px; }
                    .box-label { font-size: 8pt; font-weight: 900; text-transform: uppercase; color: #444; border-bottom: 1px solid #eee; padding-bottom: 3px; margin-bottom: 5px; }
                    .party-name { font-size: 10pt; font-weight: 800; text-transform: uppercase; margin-bottom: 3px; }
                    .party-addr { font-size: 9pt; white-space: pre-wrap; margin-bottom: 4px; }
                    
                    .ref-grid { display: grid; grid-template-columns: repeat(2, 1fr); gap: 10px; border: 1px solid #000; padding: 8px; margin-bottom: 15px; }
                    .ref-item { font-size: 9pt; }
                    .ref-item strong { font-weight: 800; min-width: 110px; display: inline-block; }

                    .items-table { width: 100%; border-collapse: collapse; border: 1px solid #000; margin-bottom: 0; table-layout: fixed; }
                    .items-table th { border: 1px solid #000; padding: 6px 4px; font-size: 8pt; font-weight: 800; text-transform: uppercase; background: #f5f5f5; text-align: center; }
                    .items-table td { border: 1px solid #000; padding: 6px 8px; font-size: 9pt; vertical-align: top; }
                    
                    .footer-grid { display: grid; grid-template-columns: 1.2fr 1fr; border: 1px solid #000; border-top: none; }
                    .footer-left { border-right: 1px solid #000; padding: 8px; }
                    .footer-right { padding: 0; }
                    .summary-table { width: 100%; border-collapse: collapse; }
                    .summary-table td { padding: 5px 10px; border-bottom: 1px solid #eee; font-size: 9pt; }
                    .summary-label { font-weight: 400; }
                    .summary-value { text-align: right; font-weight: 700; }
                    .grand-total-row { background: #f5f5f5; font-weight: 900 !important; font-size: 11pt !important; }
                    
                    .words-box { border: 1px solid #000; border-top: none; padding: 8px; font-size: 9pt; background: #fafafa; }
                    .signatory-row { display: grid; grid-template-columns: 1fr 1fr; border: 1px solid #000; border-top: none; height: 100px; }
                    .receiver-sign { border-right: 1px solid #000; padding: 8px; font-size: 8pt; position: relative; }
                    .authorizer-sign { padding: 8px; text-align: center; position: relative; }

                    @page { margin: 0; size: A4 portrait; }
                </style>
            </head>
            <body>
                <div class="header-container">
                    <div class="company-info">
                        ${logoBase64 ? `<img src="${logoBase64}" class="logo-img" />` : ''}
                        <div class="company-details">
                            <h1>${company.companyName}</h1>
                            <div class="company-addr">
                                ${company.address}, ${company.city} - ${company.pincode}, ${company.state}<br/>
                                ${company.phone ? `Contact: ${company.phone}` : ''} ${company.email ? ` | Email: ${company.email}` : ''}<br/>
                                ${gstApplicable && company.gstNumber ? `<strong>GSTIN: ${company.gstNumber}</strong>` : ''} 
                                ${company.panNumber ? ` | PAN: ${company.panNumber}` : ''}<br/>
                                ${company.cin ? `CIN: ${company.cin}` : ''} ${company.urn ? ` | MSME/URN: ${company.urn}` : ''}
                            </div>
                        </div>
                    </div>
                    <div class="doc-meta">
                        <div class="doc-title">${docTitle}</div>
                        <div class="doc-id">${docNumber}</div>
                    </div>
                </div>

                <div class="bill-ship-row">
                    <div class="address-box">
                        <div class="box-label">Billing Details:</div>
                        <div class="party-name">${partyName}</div>
                        <div class="party-addr">${billingAddr || ''}</div>
                        ${partyGst ? `<div style="font-size: 8pt;"><strong>GSTIN:</strong> ${partyGst}</div>` : ''}
                        <div style="font-size: 8pt;"><strong>State:</strong> ${partyState || ''} ${partyStateCode ? `(${partyStateCode})` : ''}</div>
                    </div>
                    <div class="address-box">
                        <div class="box-label">Shipping / Consignee Details:</div>
                        <div class="party-name">${partyName}</div>
                        <div class="party-addr">${shippingAddr || ''}</div>
                        <div style="font-size: 8pt;"><strong>State:</strong> ${partyState || ''}</div>
                    </div>
                </div>

                <div class="ref-grid">
                    <div class="ref-item"><strong>Date:</strong> ${new Date(docDate).toLocaleDateString('en-GB')}</div>
                    <div class="ref-item"><strong>Place of Supply:</strong> ${docData.placeOfSupply || partyState || ''}</div>
                    <div class="ref-item"><strong>Reference / PO No:</strong> ${docData.buyerOrderNo || '—'}</div>
                    <div class="ref-item"><strong>PO Date:</strong> ${docData.buyerOrderDate ? new Date(docData.buyerOrderDate).toLocaleDateString('en-GB') : '—'}</div>
                    ${docData.soNumber ? `<div class="ref-item"><strong>Sales Order:</strong> ${docData.soNumber}</div>` : ''}
                    ${docData.dispatchThrough ? `<div class="ref-item"><strong>Dispatch Through:</strong> ${docData.dispatchThrough}</div>` : ''}
                </div>

                <table class="items-table">
                    <thead>
                        <tr>
                            <th style="width: 35px;">SR</th>
                            <th>Description of Goods</th>
                            <th style="width: 75px;">HSN/SAC</th>
                            <th style="width: 45px;">UOM</th>
                            <th style="width: 50px;">QTY</th>
                            <th style="width: 90px; text-align: right;">Rate</th>
                            <th style="width: 100px; text-align: right;">Amount</th>
                        </tr>
                    </thead>
                    <tbody>
                        ${items.map((it, i) => `
                            <tr>
                                <td style="text-align: center;">${i + 1}</td>
                                <td>
                                    <div style="font-weight: 800; text-transform: uppercase;">${it.itemName || it.description}</div>
                                    ${it.itemCode || it.additionalNotes ? `<div style="font-size: 7.5pt; color: #444; margin-top: 1px;">${it.itemCode ? `Code: ${it.itemCode}` : ''} ${it.additionalNotes ? `| ${it.additionalNotes}` : ''}</div>` : ''}
                                </td>
                                <td style="text-align: center;">${it.hsnCode || '—'}</td>
                                <td style="text-align: center;">${it.uom || 'NOS'}</td>
                                <td style="text-align: center; font-weight: 700;">${it.qty || it.orderedQty}</td>
                                <td style="text-align: right;">${Number(it.rate || 0).toLocaleString('en-IN', { minimumFractionDigits: 2 })}</td>
                                <td style="text-align: right; font-weight: 700;">${Number(it.taxableAmount || (it.qty * it.rate) || (it.orderedQty * it.rate)).toLocaleString('en-IN', { minimumFractionDigits: 2 })}</td>
                            </tr>
                        `).join('')}
                    </tbody>
                </table>

                <div class="footer-grid">
                    <div class="footer-left">
                        <div style="margin-bottom: 10px;">
                            <div class="box-label" style="border-bottom: 1px solid #eee; margin-bottom: 4px;">Bank Details:</div>
                            <div style="font-size: 8.5pt; line-height: 1.4;">
                                <strong>${company.bankName || 'BANK OF BARODA'}</strong><br/>
                                Account Name: ${company.companyName}<br/>
                                Account No: ${company.accountNo || '—'}<br/>
                                IFSC Code: ${company.ifscCode || '—'} | Branch: ${company.branchName || '—'}
                            </div>
                        </div>
                        <div>
                            <div class="box-label" style="border-bottom: 1px solid #eee; margin-bottom: 4px;">Terms & Conditions:</div>
                            <div style="font-size: 7.5pt; color: #333; line-height: 1.3;">
                                1. Goods once sold will not be taken back.<br/>
                                2. Subject to MUMBAI Jurisdiction.<br/>
                                3. We declare that this invoice shows the actual price of the goods described.
                            </div>
                        </div>
                    </div>
                    <div class="footer-right">
                        <table class="summary-table">
                            <tr>
                                <td class="summary-label">Total Taxable Value</td>
                                <td class="summary-value">₹ ${(docData.totalTaxableAmount || docData.subTotal || 0).toLocaleString('en-IN', { minimumFractionDigits: 2 })}</td>
                            </tr>
                            ${gstApplicable ? (
                                isIGST ? `
                                    <tr>
                                        <td class="summary-label">+ IGST @ ${items[0]?.taxPercent || items[0]?.gstRate || 18}%</td>
                                        <td class="summary-value">₹ ${(docData.totalIgst || docData.taxTotal || 0).toLocaleString('en-IN', { minimumFractionDigits: 2 })}</td>
                                    </tr>
                                ` : `
                                    <tr>
                                        <td class="summary-label">+ CGST @ ${(items[0]?.taxPercent || items[0]?.gstRate || 18) / 2}%</td>
                                        <td class="summary-value">₹ ${(docData.totalCgst || (docData.taxTotal / 2) || 0).toLocaleString('en-IN', { minimumFractionDigits: 2 })}</td>
                                    </tr>
                                    <tr>
                                        <td class="summary-label">+ SGST @ ${(items[0]?.taxPercent || items[0]?.gstRate || 18) / 2}%</td>
                                        <td class="summary-value">₹ ${(docData.totalSgst || (docData.taxTotal / 2) || 0).toLocaleString('en-IN', { minimumFractionDigits: 2 })}</td>
                                    </tr>
                                `
                            ) : ''}
                            ${docData.roundOff ? `<tr><td class="summary-label">Round Off</td><td class="summary-value">${Number(docData.roundOff).toFixed(2)}</td></tr>` : ''}
                            <tr class="grand-total-row">
                                <td style="font-weight: 900; border-bottom: none;">Grand Total</td>
                                <td style="text-align: right; font-weight: 900; border-bottom: none;">₹ ${grandTotal.toLocaleString('en-IN', { minimumFractionDigits: 2 })}</td>
                            </tr>
                        </table>
                    </div>
                </div>
                <div class="words-box">
                    <strong>Amount in Words:</strong> <span style="text-transform: capitalize; font-weight: 700;">${amountInWords}</span>
                </div>

                <div class="signatory-row">
                    <div class="receiver-sign">
                        <div style="font-weight: 800; margin-bottom: 5px;">Receiver's Signature:</div>
                        <div style="position: absolute; bottom: 8px; left: 8px; color: #666; font-size: 7.5pt;">Certified that goods received in good condition.</div>
                    </div>
                    <div class="authorizer-sign">
                        <div style="font-weight: 800; font-size: 9.5pt;">For ${company.companyName}</div>
                        <div style="position: absolute; bottom: 8px; left: 0; right: 0; font-weight: 900; font-size: 9pt;">Authorized Signatory</div>
                    </div>
                </div>
                <div style="text-align: right; font-size: 7pt; color: #777; margin-top: 5px;">Page 1 of 1</div>
            </body>
            </html>
        `;

        const browser = await puppeteer.launch({ 
            headless: 'new', 
            args: ['--no-sandbox', '--disable-setuid-sandbox'] 
        });
        
        try {
            const page = await browser.newPage();
            await page.setContent(htmlContent, { waitUntil: 'domcontentloaded' });
            const pdfBuffer = await page.pdf({
                format: 'A4',
                printBackground: true,
                margin: { top: '0', right: '0', bottom: '0', left: '0' }
            });
            return pdfBuffer;
        } finally {
            await browser.close();
        }
    }

    /**
     * Generate Purchase Order PDF matching the Frontend "Print Layout" exactly.
     */
    static async generatePurchaseOrderPDF(po, company, user) {
        const logoBase64 = this.getLogoBase64(company);
        let signatureBase64 = '';
        const signatureUrl = String(company?.signatureUrl || '').trim();
        if (signatureUrl) {
            const signaturePath = this.resolvePublicAssetCandidates(signatureUrl).find((candidate) => candidate && fs.existsSync(candidate));
            if (signaturePath) {
                const ext = path.extname(signaturePath).toLowerCase();
                const mime = ext === '.png' ? 'image/png' : ext === '.webp' ? 'image/webp' : 'image/jpeg';
                signatureBase64 = `data:${mime};base64,${fs.readFileSync(signaturePath).toString('base64')}`;
            }
        }
        const htmlContent = buildPurchaseOrderPrintHtml(po, company, user, { logoBase64, signatureBase64 });

        const browser = await puppeteer.launch({
            headless: 'new',
            args: ['--no-sandbox', '--disable-setuid-sandbox']
        });

        try {
            const page = await browser.newPage();
            await page.setContent(htmlContent, { waitUntil: 'domcontentloaded' });
            const pdfBuffer = await page.pdf({
                format: 'A4',
                printBackground: true,
                margin: { top: '0', right: '0', bottom: '0', left: '0' }
            });
            return pdfBuffer;
        } finally {
            await browser.close();
        }
    }

    /**
     * Generate Sales Order PDF matching the Frontend "Print Layout" exactly.
     */
    static async generateSalesOrderPDF(so, company, user) {
        const logoBase64 = this.getLogoBase64(company);
        const grandTotal = so.roundedTotal || so.grandTotal || 0;
        if (!so.amountInWords) so.amountInWords = numberToWords(grandTotal);

        // Print/PDF uses the approved full-width AFTER flow (same as browser print).
        const bodyHtml = buildSalesOrderFlowHtml({ so, company, user, logoBase64 });

        const htmlContent = `<!DOCTYPE html>
            <html>
            <head>
                <meta charset="UTF-8">
                <style>
                    ${SO_PRINT_BASE_CSS}
                </style>
            </head>
            <body>
                ${bodyHtml}
            </body>
            </html>`;

        const browser = await puppeteer.launch({
            headless: 'new',
            args: ['--no-sandbox', '--disable-setuid-sandbox']
        });

        try {
            const page = await browser.newPage();
            await page.setContent(htmlContent, { waitUntil: 'domcontentloaded' });
            const pdfBuffer = await page.pdf({
                format: 'A4',
                printBackground: true,
                margin: { top: '0', right: '0', bottom: '0', left: '0' }
            });
            return pdfBuffer;
        } finally {
            await browser.close();
        }
    }
    /**
     * Generate High-Fidelity Sales Invoice PDF matching the Frontend layout.
     */
    static async generateSalesInvoicePDF(inv, company, user) {
        const logoBase64 = this.getLogoBase64(company);
        let barcodeBlockHtml = '';
        const isEstimate = inv.seriesId?.isEstimate === true ||
            (inv.seriesId?.seriesName || '').toLowerCase().includes('estimate') ||
            (inv.invoiceNumber || '').toLowerCase().includes('est');
        const docTitle = isEstimate ? 'ESTIMATE' : (inv.gstApplicable !== false ? 'TAX INVOICE' : 'SALES INVOICE');
        const docNumberLabel = isEstimate ? 'Estimate No' : 'Invoice No';
        try {
            if (!isEstimate) {
                const { buildInvoiceBarcodePayload } = await import('./invoiceBarcode.service.js');
                const companyId = inv.companyId || company?.companyId;
                const bc = await buildInvoiceBarcodePayload(inv, companyId);
                if (bc.settings?.enableQr || bc.settings?.enableBarcode) {
                    const bcPart = bc.settings.enableBarcode && bc.barcodeDataUrl
                        ? `<div style="text-align:center;"><img src="${bc.barcodeDataUrl}" alt="Barcode" style="height:${bc.settings.barcodeHeight || 40}px;max-width:220px;" /><div style="font-size:7pt;margin-top:2px;">${bc.barcodeValue || ""}</div></div>`
                        : '';
                    const qrPart = bc.settings.enableQr && bc.qrDataUrl
                        ? `<div style="text-align:center;"><img src="${bc.qrDataUrl}" alt="QR" style="width:${bc.settings.qrSize || 96}px;height:${bc.settings.qrSize || 96}px;" /><div style="font-size:7pt;margin-top:2px;">Scan for details</div>`
                        : '';
                    barcodeBlockHtml = `<div class="barcode-footer" style="display:flex;justify-content:flex-end;align-items:flex-end;gap:16px;margin-top:8px;padding:8px 0;border-top:1px dashed #ccc;">${bcPart}${qrPart}</div>`;
                }
            }
        } catch (bcErr) {
            console.warn('[PDF] Invoice barcode skipped:', bcErr.message);
        }
        const items = inv.items || [];
        
        const fmt = (d) => d ? new Date(d).toLocaleDateString('en-GB') : "—";
        const grandTotal = inv.roundedTotal || inv.grandTotal || 0;
        const amountInWords = inv.amountInWords || numberToWords(grandTotal);
        const gstApplicable = inv.gstApplicable !== false;
        const isIGST = inv.gstType === "IGST";

        // Multi-page logic matching frontend
        const itemsPerPageFirst = 8;
        const itemsPerPageOthers = 20;
        const pages = [];
        if (items.length <= itemsPerPageFirst) {
            pages.push(items);
        } else {
            pages.push(items.slice(0, itemsPerPageFirst));
            let remaining = items.slice(itemsPerPageFirst);
            while (remaining.length > 0) {
                pages.push(remaining.slice(0, itemsPerPageOthers));
                remaining = remaining.slice(itemsPerPageOthers);
            }
        }

        if (isEstimate) {
            const itemRows = items.map((it) => `
                <tr style="border-bottom:1px solid #eee;">
                    <td style="padding:10px 0;vertical-align:top;">
                        <div style="font-weight:700;font-size:10pt;">${it.description || it.itemName || ''}</div>
                        ${it.additionalNotes ? `<div style="font-size:8pt;color:#64748b;margin-top:3px;">Note: ${it.additionalNotes}</div>` : ''}
                    </td>
                    <td style="text-align:center;padding:10px 8px;">${it.qty} ${it.uom || 'NOS'}</td>
                    <td style="text-align:right;padding:10px 8px;">${Number(it.rate || 0).toLocaleString('en-IN', { minimumFractionDigits: 2 })}</td>
                    <td style="text-align:right;padding:10px 0;font-weight:700;">${Number(it.taxableAmount || (it.qty * it.rate) || 0).toLocaleString('en-IN', { minimumFractionDigits: 2 })}</td>
                </tr>
            `).join('');
            const estimateHtml = `
                <!DOCTYPE html><html><head><meta charset="UTF-8">
                <style>
                    * { box-sizing: border-box; font-family: sans-serif; }
                    body { margin: 0; padding: 0; color: #000; background: #fff; }
                    .page { width: 210mm; min-height: 297mm; padding: 15mm; position: relative; }
                    @page { margin: 0; size: A4 portrait; }
                </style></head><body>
                <div class="page">
                    <div style="display:flex;justify-content:flex-end;border-bottom:2px solid #eee;padding-bottom:12px;margin-bottom:20px;">
                        <div style="text-align:right;">
                            <div style="font-size:16pt;font-weight:900;color:#64748b;text-transform:uppercase;">ESTIMATE</div>
                            <div style="font-size:11pt;font-weight:700;margin-top:6px;">ESTIMATE NO: ${inv.invoiceNumber}</div>
                            <div style="font-size:10pt;color:#475569;margin-top:4px;">Date: ${fmt(inv.invoiceDate)}</div>
                        </div>
                    </div>
                    <div style="margin-bottom:24px;">
                        <div style="font-size:9pt;font-weight:800;text-transform:uppercase;color:#94a3b8;margin-bottom:6px;">Estimate For</div>
                        <div style="font-size:14pt;font-weight:800;text-transform:uppercase;">${inv.customerName || ''}</div>
                    </div>
                    <table style="width:100%;border-collapse:collapse;margin-bottom:24px;">
                        <thead>
                            <tr style="border-bottom:2px solid #000;">
                                <th style="text-align:left;padding:8px 0;font-size:9pt;text-transform:uppercase;color:#64748b;">Item &amp; Description</th>
                                <th style="text-align:center;padding:8px;font-size:9pt;text-transform:uppercase;color:#64748b;width:70px;">Qty</th>
                                <th style="text-align:right;padding:8px;font-size:9pt;text-transform:uppercase;color:#64748b;width:90px;">Rate</th>
                                <th style="text-align:right;padding:8px 0;font-size:9pt;text-transform:uppercase;color:#64748b;width:100px;">Amount</th>
                            </tr>
                        </thead>
                        <tbody>${itemRows}</tbody>
                    </table>
                    <div style="margin-top:40px;">
                        <div style="display:flex;justify-content:flex-end;margin-bottom:8px;font-size:10pt;">
                            <span style="color:#64748b;margin-right:40px;">Total Estimated Price</span>
                            <span style="font-weight:700;min-width:100px;text-align:right;">₹ ${(inv.totalTaxableAmount || 0).toLocaleString('en-IN', { minimumFractionDigits: 2 })}</span>
                        </div>
                        <div style="display:flex;justify-content:flex-end;border-top:2px solid #000;padding-top:10px;font-size:12pt;font-weight:900;">
                            <span style="margin-right:40px;">Total Estimated Price</span>
                            <span style="min-width:100px;text-align:right;">₹ ${grandTotal.toLocaleString('en-IN', { minimumFractionDigits: 2 })}</span>
                        </div>
                    </div>
                    ${inv.status === 'Cancelled' ? '<div style="position:absolute;top:50%;left:50%;transform:translate(-50%,-50%) rotate(-45deg);font-size:72pt;font-weight:900;color:rgba(239,68,68,0.12);">CANCELLED</div>' : ''}
                </div>
                </body></html>
            `;
            const browser = await puppeteer.launch({
                headless: 'new',
                args: ['--no-sandbox', '--disable-setuid-sandbox'],
            });
            try {
                const page = await browser.newPage();
                await page.setContent(estimateHtml, { waitUntil: 'domcontentloaded' });
                return await page.pdf({
                    format: 'A4',
                    printBackground: true,
                    margin: { top: '0', right: '0', bottom: '0', left: '0' },
                });
            } finally {
                await browser.close();
            }
        }

        const htmlContent = `
            <!DOCTYPE html>
            <html>
            <head>
                <meta charset="UTF-8">
                <style>
                    
                    * { box-sizing: border-box; font-family: sans-serif; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
                    body { margin: 0; padding: 0; color: #000; background: #fff; font-size: 9pt; line-height: 1.3; }
                    
                    .page { width: 210mm; min-height: 297mm; padding: 10mm; position: relative; display: flex; flex-direction: column; background: #fff; page-break-after: always; }
                    .page:last-child { page-break-after: auto; }
                    
                    .p-header { display: flex; justify-content: space-between; align-items: flex-start; margin-bottom: 15px; }
                    .company-info { display: flex; gap: 15px; align-items: flex-start; }
                    .logo-img { max-height: 60px; max-width: 150px; object-fit: contain; }
                    .company-details h1 { margin: 0; font-size: 18pt; font-weight: 900; line-height: 1.1; text-transform: uppercase; }
                    .company-addr { font-size: 8.5pt; color: #000; line-height: 1.2; max-width: 400px; }
                    
                    .doc-meta { text-align: right; }
                    .doc-title-box { font-size: 16pt; font-weight: 900; color: #000; border: 2px solid #000; padding: 2px 10px; display: inline-block; margin-bottom: 5px; }
                    .doc-number { font-size: 10pt; font-weight: 700; }

                    .ref-grid { display: grid; grid-template-columns: 1fr 1fr; border: 1px solid #000; border-bottom: none; }
                    .ref-item { padding: 6px; font-size: 8pt; border-right: 1px solid #000; }
                    .ref-item:last-child { border-right: none; }
                    .ref-label { color: #555; width: 110px; display: inline-block; }
                    .ref-value { font-weight: 700; }

                    .parties-grid { display: grid; grid-template-columns: 1fr 1fr; border: 1px solid #000; border-bottom: none; }
                    .party-box { padding: 8px; border-right: 1px solid #000; }
                    .party-box:last-child { border-right: none; }
                    .party-label { font-size: 8pt; font-weight: 900; text-transform: uppercase; color: #555; margin-bottom: 4px; }
                    .party-name { font-size: 10pt; font-weight: 900; }
                    .party-addr { font-size: 9pt; white-space: pre-wrap; margin-bottom: 4px; }

                    .items-table { width: 100%; border-collapse: collapse; border: 1px solid #000; }
                    .items-table th { border: 1px solid #000; padding: 6px 2px; font-size: 8pt; background: #f5f5f5; font-weight: 800; text-transform: uppercase; }
                    .items-table td { border: 1px solid #000; padding: 6px; vertical-align: top; font-size: 9pt; }

                    .summary-section { margin-top: 10px; border: 1px solid #000; display: grid; grid-template-columns: 1.4fr 1fr; }
                    .summary-left { border-right: 1px solid #000; padding: 8px; }
                    .summary-right { padding: 0; }
                    .summary-table { width: 100%; border-collapse: collapse; font-size: 9pt; }
                    .summary-table td { padding: 4px 8px; border-bottom: 1px solid #eee; }
                    .grand-total-row { background: #f5f5f5; font-weight: 900; font-size: 11pt; }

                    .authorizer-row { display: grid; grid-template-columns: 1fr 1fr; border: 1px solid #000; border-top: none; height: 90px; }
                    .receiver-box { border-right: 1px solid #000; padding: 8px; position: relative; }
                    .authorizer-box { padding: 8px; text-align: center; position: relative; }

                    .cancelled-watermark { position: absolute; top: 50%; left: 50%; transform: translate(-50%, -50%) rotate(-45deg); font-size: 100pt; font-weight: 900; color: rgba(239, 68, 68, 0.15); border: 15px solid rgba(239, 68, 68, 0.15); padding: 20px 50px; border-radius: 20px; text-transform: uppercase; z-index: 100; pointer-events: none; }
                    .page-counter { position: absolute; bottom: 5mm; right: 10mm; font-size: 8pt; color: #666; }

                    @page { margin: 0; size: A4 portrait; }
                </style>
            </head>
            <body>
                ${pages.map((pageItems, pageIdx) => {
                    const isFirstPage = pageIdx === 0;
                    const isLastPage = pageIdx === pages.length - 1;
                    const totalPages = pages.length;
                    return `
                        <div class="page">
                            <div class="page-counter">Page ${pageIdx + 1} of ${totalPages}</div>
                            
                            ${isFirstPage ? `
                                <div class="p-header">
                                    <div class="company-info">
                                        ${logoBase64 ? `<img src="${logoBase64}" class="logo-img" />` : ''}
                                        <div class="company-details">
                                            <h1>${company.companyName}</h1>
                                            <div class="company-addr">
                                                ${company.address}, ${company.city} - ${company.pincode}, ${company.state} (Code: ${company.stateCode})<br />
                                                ${company.phone && `Contact: ${company.phone}`} ${company.email && ` | Email: ${company.email}`}<br />
                                                ${(gstApplicable || isEstimate) && company.gstNumber ? `<strong>GSTIN: ${company.gstNumber}</strong> | ` : ""}
                                                ${company.panNumber ? `PAN: ${company.panNumber}` : ""}<br />
                                                ${company.cin ? `CIN: ${company.cin} | ` : ""}
                                                ${company.urn ? `MSME/URN: ${company.urn}` : ""}
                                            </div>
                                        </div>
                                    </div>
                                    <div class="doc-meta">
                                        <div class="doc-title-box">${docTitle}</div>
                                        <div class="doc-number">${docNumberLabel}: ${inv.invoiceNumber}</div>
                                        <div style="font-size: 10pt; font-weight: 600;">Date: ${fmt(inv.invoiceDate)}</div>
                                    </div>
                                </div>

                                <div class="ref-grid">
                                    <div class="ref-item"><span class="ref-label">Sales Order No:</span><span class="ref-value">${inv.soNumber || '—'}</span></div>
                                    <div class="ref-item"><span class="ref-label">Place of Supply:</span><span class="ref-value">${inv.placeOfSupply || inv.billingState || '—'}</span></div>
                                </div>
                                <div class="ref-grid" style="border-top: none;">
                                    <div class="ref-item"><span class="ref-label">Buyer Order No:</span><span class="ref-value">${inv.buyerOrderNo || '—'}</span></div>
                                    <div class="ref-item"><span class="ref-label">Payment Term:</span><span class="ref-value">${inv.paymentTerms || '—'}</span></div>
                                </div>
                                <div class="ref-grid" style="border-top: none;">
                                    <div class="ref-item"><span class="ref-label">Dispatch Through:</span><span class="ref-value">${inv.dispatchThrough || '—'}</span></div>
                                    <div class="ref-item"><span class="ref-label">Buyer Order Date:</span><span class="ref-value">${inv.buyerOrderDate ? fmt(inv.buyerOrderDate) : '—'}</span></div>
                                </div>

                                <div class="parties-grid">
                                    <div class="party-box">
                                        <div class="party-label">Bill To (Buyer):</div>
                                        <div class="party-name">${inv.customerName}</div>
                                        <div class="party-addr">${inv.billingAddressSnapshot?.formatted || inv.billingAddress}</div>
                                        <div style="font-size: 8pt;">
                                            ${inv.customerGstin ? `<div><strong>GSTIN:</strong> ${inv.customerGstin}</div>` : ""}
                                            <div><strong>State:</strong> ${formatStatePair(billToStatePair(inv))}</div>
                                        </div>
                                    </div>
                                    <div class="party-box">
                                        <div class="party-label">Ship To (Consignee):</div>
                                        <div class="party-name">${inv.customerName}</div>
                                        <div class="party-addr">${inv.shippingAddressSnapshot?.formatted || inv.shippingAddress || inv.billingAddressSnapshot?.formatted || inv.billingAddress}</div>
                                        <div style="font-size: 8pt;">
                                            ${(inv.shippingGstin || inv.customerGstin) ? `<div><strong>GSTIN:</strong> ${inv.shippingGstin || inv.customerGstin}</div>` : ""}
                                            <div><strong>State:</strong> ${formatStatePair(shipToStatePair(inv))}</div>
                                        </div>
                                    </div>
                                </div>
                            ` : `
                                <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 15px; border-bottom: 1px solid #000; padding-bottom: 5px;">
                                    <div style="font-size: 14pt; font-weight: 900; text-transform: uppercase;">${company.companyName}</div>
                                    <div style="text-align: right; font-size: 9pt;">
                                        <strong>${docNumberLabel}:</strong> ${inv.invoiceNumber} | <strong>Date:</strong> ${fmt(inv.invoiceDate)}
                                    </div>
                                </div>
                            `}

                            <div style="flex: 1;">
                                <table class="items-table">
                                    <thead>
                                        <tr style="background: #f5f5f5;">
                                            <th style="width: 35px;">SR</th>
                                            <th style="text-align: left; padding-left: 8px;">ITEM DESCRIPTION</th>
                                            <th style="width: 70px;">HSN/SAC</th>
                                            <th style="width: 45px;">UOM</th>
                                            <th style="width: 50px;">QTY</th>
                                            <th style="width: 90px; text-align: right; padding-right: 8px;">RATE</th>
                                            <th style="width: 100px; text-align: right; padding-right: 8px;">AMOUNT</th>
                                        </tr>
                                    </thead>
                                    <tbody>
                                        ${pageItems.map((it, i) => {
                                            const srNo = (pageIdx === 0 ? 0 : itemsPerPageFirst + (pageIdx - 1) * itemsPerPageOthers) + i + 1;
                                            return `
                                                <tr>
                                                    <td style="text-align: center;">${srNo}</td>
                                                    <td>
                                                        <div style="font-weight: 700; text-transform: uppercase;">${it.description || it.itemName}</div>
                                                        ${(it.additionalNotes || it.itemCode) ? `<div style="font-size: 8pt; color: #444; margin-top: 2px;">${it.itemCode ? `Code: ${it.itemCode} ` : ""}${it.additionalNotes ? `| ${it.additionalNotes}` : ""}</div>` : ""}
                                                    </td>
                                                    <td style="text-align: center;">${it.hsnCode || '—'}</td>
                                                    <td style="text-align: center;">${it.uom || 'NOS'}</td>
                                                    <td style="text-align: center; font-weight: 700;">${it.qty}</td>
                                                    <td style="text-align: right;">${Number(it.rate || 0).toLocaleString('en-IN', { minimumFractionDigits: 2 })}</td>
                                                    <td style="text-align: right; font-weight: 700;">${Number(it.taxableAmount || (it.qty * it.rate) || 0).toLocaleString('en-IN', { minimumFractionDigits: 2 })}</td>
                                                </tr>
                                            `;
                                        }).join('')}
                                        ${!isLastPage ? `<tr><td colspan="7" style="text-align: right; font-style: italic; background: #fafafa;">Continued on next page...</td></tr>` : ""}
                                    </tbody>
                                </table>
                            </div>

                            ${isLastPage ? `
                                <div class="summary-section">
                                    <div class="summary-left">
                                        <div style="margin-bottom: 8px;">
                                            <div style="font-size: 8pt; font-weight: 900; text-transform: uppercase; color: #555; border-bottom: 1px solid #eee; padding-bottom: 2px; margin-bottom: 4px;">Remarks:</div>
                                            <div style="font-size: 9pt; color: #333; white-space: pre-wrap; font-style: ${inv.remarks ? 'normal' : 'italic'};">${inv.remarks || '—'}</div>
                                        </div>
                                        <div style="margin-bottom: 8px;">
                                            <div style="font-size: 8pt; font-weight: 900; text-transform: uppercase; color: #555; border-bottom: 1px solid #eee; padding-bottom: 2px; margin-bottom: 4px;">Bank Details:</div>
                                            <div style="font-size: 8.5pt; line-height: 1.3;">
                                                <strong>${company.bankName || 'BANK OF BARODA'}</strong><br />
                                                Account Name: ${company.companyName}<br />
                                                Account No: ${company.accountNo || '—'}<br />
                                                IFSC Code: ${company.ifscCode || '—'} | Branch: ${company.branchName || '—'}
                                            </div>
                                        </div>
                                        <div>
                                            <div style="font-size: 8pt; font-weight: 900; text-transform: uppercase; color: #555; border-bottom: 1px solid #eee; padding-bottom: 2px; margin-bottom: 4px;">Terms & Declaration:</div>
                                            <div style="font-size: 7.5pt; color: #333; line-height: 1.2;">
                                                ${isEstimate ? `
                                                    1. This is a quotation/estimate only — not a tax invoice.<br />
                                                    2. Prices are subject to confirmation at the time of order.<br />
                                                    3. Subject to MUMBAI Jurisdiction.
                                                ` : `
                                                    1. Goods once sold will not be taken back.<br />
                                                    2. Subject to MUMBAI Jurisdiction.<br />
                                                    3. We declare that this invoice shows the actual price of the goods described and that all particulars are true and correct.
                                                `}
                                            </div>
                                        </div>
                                    </div>
                                    <div class="summary-right">
                                        <table class="summary-table">
                                            <tr><td>${isEstimate ? 'Total Estimated Price' : 'Total Taxable Value'}</td><td style="text-align: right; font-weight: 700;">₹ ${(inv.totalTaxableAmount || 0).toLocaleString('en-IN', { minimumFractionDigits: 2 })}</td></tr>
                                            ${!isEstimate && gstApplicable ? (
                                                isIGST ? `
                                                    <tr><td>+ IGST @ ${inv.items?.[0]?.taxRate || 18}%</td><td style="text-align: right;">₹ ${(inv.totalIgst || inv.totalTaxAmount || 0).toLocaleString('en-IN', { minimumFractionDigits: 2 })}</td></tr>
                                                ` : `
                                                    <tr><td>+ CGST @ ${(inv.items?.[0]?.taxRate || 18) / 2}%</td><td style="text-align: right;">₹ ${(inv.totalCgst || (inv.totalTaxAmount / 2) || 0).toLocaleString('en-IN', { minimumFractionDigits: 2 })}</td></tr>
                                                    <tr><td>+ SGST @ ${(inv.items?.[0]?.taxRate || 18) / 2}%</td><td style="text-align: right;">₹ ${(inv.totalSgst || (inv.totalTaxAmount / 2) || 0).toLocaleString('en-IN', { minimumFractionDigits: 2 })}</td></tr>
                                                `
                                            ) : ''}
                                            ${Number(inv.freightAmount || 0) > 0 ? `<tr><td>+ Freight / Shipping</td><td style="text-align: right;">₹ ${Number(inv.freightAmount).toFixed(2)}</td></tr>` : ""}
                                            ${inv.roundOff !== 0 ? `<tr><td>Round Off</td><td style="text-align: right;">${Number(inv.roundOff).toFixed(2)}</td></tr>` : ""}
                                            <tr class="grand-total-row">
                                                <td style="font-weight: 900;">Grand Total</td>
                                                <td style="text-align: right; font-weight: 900;">₹ ${(inv.roundedTotal || 0).toLocaleString('en-IN', { minimumFractionDigits: 2 })}</td>
                                            </tr>
                                        </table>
                                    </div>
                                </div>
                                <div style="border: 1px solid #000; border-top: none; padding: 6px 8px; font-size: 9pt; background: #fafafa;">
                                    <span style="font-weight: 800; text-transform: uppercase; margin-right: 5px;">Amount in Words:</span>
                                    <span style="font-weight: 900; text-transform: capitalize;">${amountInWords} ONLY</span>
                                </div>
                                ${barcodeBlockHtml}<div class="authorizer-row">
                                    <div class="receiver-box">
                                        <div style="font-weight: 900; margin-bottom: 4px;">Receiver's Signature:</div>
                                        <div style="position: absolute; bottom: 8px; left: 8px; font-size: 7pt; color: #666;">Checked and Received in Good Condition</div>
                                    </div>
                                    <div class="authorizer-box">
                                        <div style="font-size: 9pt; font-weight: 800;">For ${company.companyName}</div>
                                        <div style="position: absolute; bottom: 8px; left: 0; right: 0; font-size: 9pt; font-weight: 900;">AUTHORIZED SIGNATORY</div>
                                    </div>
                                </div>
                            ` : ''}

                            ${inv.status === 'Cancelled' ? `<div class="cancelled-watermark">CANCELLED</div>` : ""}
                        </div>
                    `;
                }).join('')}
            </body>
            </html>
        `;

        const browser = await puppeteer.launch({ 
            headless: 'new', 
            args: ['--no-sandbox', '--disable-setuid-sandbox'] 
        });
        
        try {
            const page = await browser.newPage();
            await page.setContent(htmlContent, { waitUntil: 'domcontentloaded' });
            const pdfBuffer = await page.pdf({
                format: 'A4',
                printBackground: true,
                margin: { top: '0', right: '0', bottom: '0', left: '0' }
            });
            return pdfBuffer;
        } finally {
            await browser.close();
        }
    }

    /**
     * Generate High-Fidelity Bill of Material (BOM) PDF.
     * Supports both Full (with costing) and Technical (no costing) modes.
     */
    static async generateBOMPDF(bom, company, includeCost = false, selection = undefined) {
        const withCost = includeCost === true;
        const logoBase64 = this.getLogoBase64(company);
        const htmlContent = buildBomPrintHtml(bom, company || {}, { logoBase64, includeCost: withCost, selection });
        if (!withCost && bomPrintHtmlContainsCostLeak(htmlContent)) {
            throw new Error('Production BOM output blocked: financial data detected in document');
        }

        const browser = await puppeteer.launch(getBomPdfLaunchOptions());

        try {
            const page = await browser.newPage();
            await page.emulateMediaType('print');
            await page.setViewport({ width: 1000, height: 1400 });
            await page.setContent(htmlContent, { waitUntil: 'load' });
            await page.waitForFunction(() => document.body.getAttribute('data-paginated') === '1', { timeout: 20000 });
            const check = await page.evaluate(() => ({
                overflow: Number(document.body.getAttribute('data-overflow') || 0),
                rows: Number(document.body.getAttribute('data-rows') || 0),
            }));
            const expectedRows = Math.max(1, (bom.components || []).length);
            if (check.overflow > 0 || check.rows !== expectedRows) {
                throw new Error(`BOM PDF layout check failed (overflow=${check.overflow}, rows=${check.rows}/${expectedRows})`);
            }
            const pdfBuffer = await page.pdf({
                format: 'A4',
                printBackground: true,
                preferCSSPageSize: false,
                margin: { top: '7.5mm', right: '7.5mm', bottom: '7.5mm', left: '7.5mm' },
            });
            return pdfBuffer;
        } finally {
            await browser.close();
        }
    }
}

export default PDFService;
