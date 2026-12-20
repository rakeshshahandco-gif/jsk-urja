import React, { useEffect } from 'react';
import { createPortal } from 'react-dom';
import { documentLogoImgProps } from '@/config/documentBranding';
import { numberToWords } from '@/utils/numberToWords';
import {
    computePoPrintAmounts,
    fmtPoDate,
    fmtPoMoney,
    paginatePoItems,
    poItemDescription,
    poPrintSerialStart,
} from './purchaseOrderPrintUtils';

const TERMS = [
    'Materials must be supplied as per specifications mentioned above.',
    'The PO number must be clearly mentioned on all invoices and delivery documents.',
    'Materials are subject to quality checks and approval by our inspection team.',
    'Payment terms are as per the agreed period from the date of receipt of material and correct invoice.',
    'The company reserves the right to cancel the order if delivery is delayed beyond the expected date.',
];

function MetaCell({ label, value }) {
    if (!value) return null;
    return (
        <span className="po-print-meta-chip">
            <strong>{label}:</strong> {value}
        </span>
    );
}

function ItemTable({ items, serialStart }) {
    return (
        <table className="po-print-items">
            <colgroup>
                <col style={{ width: '6%' }} />
                <col style={{ width: '14%' }} />
                <col style={{ width: '34%' }} />
                <col style={{ width: '10%' }} />
                <col style={{ width: '8%' }} />
                <col style={{ width: '7%' }} />
                <col style={{ width: '10%' }} />
                <col style={{ width: '11%' }} />
            </colgroup>
            <thead>
                <tr>
                    <th>Sr. No.</th>
                    <th>Item Code</th>
                    <th>Item Description</th>
                    <th>HSN/SAC</th>
                    <th className="num">Qty</th>
                    <th>Unit</th>
                    <th className="num">Rate</th>
                    <th className="num">Amount</th>
                </tr>
            </thead>
            <tbody>
                {items.map((it, i) => {
                    const desc = poItemDescription(it);
                    return (
                        <tr key={it._id || `${serialStart + i}`}>
                            <td className="ctr">{serialStart + i + 1}</td>
                            <td>{it.itemCode || '—'}</td>
                            <td>
                                <div className="po-print-item-name">{desc.name}</div>
                                {desc.extra ? <div className="po-print-item-extra">{desc.extra}</div> : null}
                            </td>
                            <td className="ctr">{it.hsnCode || '—'}</td>
                            <td className="num">{it.orderedQty}</td>
                            <td className="ctr">{it.uom || '—'}</td>
                            <td className="num">{fmtPoMoney(it.rate)}</td>
                            <td className="num">{fmtPoMoney((it.orderedQty || 0) * (it.rate || 0))}</td>
                        </tr>
                    );
                })}
            </tbody>
        </table>
    );
}

export default function PurchaseOrderPrintDocument({ po, company = {}, user }) {
    useEffect(() => {
        const enable = () => document.body.classList.add('po-print-active');
        const disable = () => document.body.classList.remove('po-print-active');
        window.addEventListener('beforeprint', enable);
        window.addEventListener('afterprint', disable);
        return () => {
            window.removeEventListener('beforeprint', enable);
            window.removeEventListener('afterprint', disable);
            disable();
        };
    }, []);

    if (!po) return null;

    const pages = paginatePoItems(po.items || [], { remarks: po.remarks });
    const amounts = computePoPrintAmounts(po);
    const logo = documentLogoImgProps({ ...company, logoHeight: 58 });
    const supplierName = po.supplierName || po.supplierId?.supplierName || '—';
    const supplierAddress = po.supplierAddress || (po.supplierId?.address ? `${po.supplierId.address}, ${po.supplierId.city || ''}, ${po.supplierId.state || ''}` : '');
    const supplierGst = po.supplierGstNumber || po.supplierId?.gstNumber || '';
    const supplierState = po.supplierState || po.supplierId?.state || '';
    const supplierContact = po.supplierContact || po.supplierId?.phone || '';
    const shipAddress = po.deliveryAddress || '';
    const signatureUrl = String(company.signatureUrl || '').trim();
    const signName = po.createdBy?.name || user?.name || 'Authorized User';
    const signMobile = po.createdBy?.mobile || user?.mobile || '';
    const expectedDelivery = po.expectedDeliveryDate ? fmtPoDate(po.expectedDeliveryDate) : '';

    const documentNode = (
        <div className="po-print-root" aria-hidden="true">
            <style>{`
                .po-print-root { display: none; }
                .po-print-page {
                    width: 210mm;
                    height: 285mm;
                    box-sizing: border-box;
                    background: #fff;
                    color: #000;
                    font-family: Arial, Helvetica, sans-serif;
                    font-size: 10.5pt;
                    line-height: 1.28;
                    display: flex;
                    flex-direction: column;
                    border: 1px solid #111;
                    padding: 8mm;
                    overflow: hidden;
                }
                .po-print-header {
                    display: grid;
                    grid-template-columns: 38mm 1fr 54mm;
                    gap: 3.5mm;
                    align-items: center;
                    border-bottom: 1.6px solid #111;
                    padding-bottom: 2.4mm;
                    margin-bottom: 2.4mm;
                }
                .po-print-header.compact {
                    grid-template-columns: 32mm 1fr 54mm;
                    padding-bottom: 1.6mm;
                    margin-bottom: 1.8mm;
                    align-items: center;
                }
                .po-print-logo {
                    width: 40mm;
                    min-height: 18mm;
                    display: flex;
                    align-items: center;
                    justify-content: flex-start;
                    overflow: hidden;
                }
                .po-print-header.compact .po-print-logo { width: 32mm; min-height: 14mm; }
                .po-print-logo img {
                    max-height: 18mm !important;
                    max-width: 38mm !important;
                    width: auto !important;
                    height: auto !important;
                    object-fit: contain !important;
                    display: block !important;
                }
                .po-print-header.compact .po-print-logo img {
                    max-height: 14mm !important;
                    max-width: 30mm !important;
                }
                .po-print-company { text-align: center; min-width: 0; }
                .po-print-company-name {
                    font-size: 12.75pt;
                    font-weight: 800;
                    line-height: 1.15;
                }
                .po-print-company-meta { font-size: 8.75pt; line-height: 1.28; margin-top: 0.8mm; }
                .po-print-doc { text-align: right; min-width: 0; }
                .po-print-doc h1 {
                    margin: 0;
                    font-size: 14pt;
                    letter-spacing: 0.03em;
                    font-weight: 800;
                    line-height: 1.1;
                }
                .po-print-doc-no { font-size: 11pt; font-weight: 800; margin: 0.8mm 0 1.1mm; }
                .po-print-doc table { margin-left: auto; border-collapse: collapse; font-size: 9pt; }
                .po-print-doc td { padding: 0.35mm 0 0.35mm 2mm; }
                .po-print-doc td.lbl { font-weight: 700; text-align: right; padding-right: 2mm; }
                .po-print-parties {
                    display: grid;
                    grid-template-columns: 1fr 1fr;
                    border: 1px solid #111;
                    margin-bottom: 2mm;
                }
                .po-print-party { padding: 1.8mm 2.4mm; min-width: 0; }
                .po-print-party + .po-print-party { border-left: 1px solid #111; }
                .po-print-party-label {
                    font-size: 8.5pt;
                    font-weight: 800;
                    text-transform: uppercase;
                    border-bottom: 1px solid #111;
                    margin-bottom: 1.1mm;
                    padding-bottom: 0.5mm;
                }
                .po-print-party-name { font-size: 10.5pt; font-weight: 800; }
                .po-print-party-line { font-size: 9pt; white-space: pre-wrap; overflow-wrap: anywhere; }
                .po-print-dispatch {
                    display: flex;
                    flex-wrap: wrap;
                    gap: 1.4mm 4.5mm;
                    border: 1px solid #111;
                    padding: 1.4mm 2.4mm;
                    margin-bottom: 2mm;
                    font-size: 9pt;
                }
                .po-print-meta-chip { white-space: nowrap; }
                .po-print-items {
                    width: 100%;
                    border-collapse: collapse;
                    table-layout: fixed;
                    margin: 0;
                }
                .po-print-items th,
                .po-print-items td {
                    border: 0.5pt solid #111;
                    padding: 1.25mm 1.3mm;
                    vertical-align: top;
                    font-size: 9.5pt;
                    overflow-wrap: anywhere;
                    word-break: break-word;
                }
                .po-print-items th {
                    background: #dbeafe;
                    font-size: 8.5pt;
                    font-weight: 800;
                    text-align: center;
                    line-height: 1.15;
                }
                .po-print-items thead { display: table-header-group; }
                .po-print-items td.ctr, .po-print-items th.ctr { text-align: center; }
                .po-print-items td.num, .po-print-items th.num { text-align: right; }
                .po-print-items tr { break-inside: avoid; page-break-inside: avoid; }
                .po-print-item-name { font-weight: 700; }
                .po-print-item-extra { font-size: 8.5pt; margin-top: 0.3mm; }
                .po-print-continued { font-size: 8.5pt; font-style: italic; margin-top: 1.2mm; }
                .po-print-summary {
                    display: grid;
                    grid-template-columns: 1.15fr 0.85fr;
                    border: 1px solid #111;
                    border-top: none;
                }
                .po-print-words { padding: 2mm 2.4mm; border-right: 1px solid #111; }
                .po-print-words-label, .po-print-terms-title {
                    font-size: 8.5pt;
                    font-weight: 800;
                    text-transform: uppercase;
                }
                .po-print-words-text { font-size: 9.5pt; font-weight: 700; margin-top: 0.7mm; }
                .po-print-totals { width: 100%; border-collapse: collapse; }
                .po-print-totals td {
                    border-bottom: 0.4pt solid #999;
                    padding: 1.05mm 2.1mm;
                    font-size: 9pt;
                }
                .po-print-totals td.lbl { text-align: right; font-weight: 700; }
                .po-print-totals td.val { text-align: right; width: 30mm; font-weight: 700; }
                .po-print-totals tr.grand td {
                    background: #dcfce7;
                    font-size: 10.5pt;
                    font-weight: 800;
                    border-bottom: none;
                }
                .po-print-close {
                    display: grid;
                    grid-template-columns: 1.35fr 0.65fr;
                    gap: 3mm;
                    margin-top: 2.2mm;
                }
                .po-print-terms ol { margin: 0.7mm 0 0; padding-left: 5.2mm; font-size: 8.25pt; line-height: 1.32; list-style: decimal !important; }
                .po-print-terms li { display: list-item !important; list-style: decimal !important; }
                .po-print-sign {
                    border: 1px solid #111;
                    min-height: 30mm;
                    display: flex;
                    flex-direction: column;
                }
                .po-print-sign-head {
                    background: #f8fafc;
                    border-bottom: 1px solid #111;
                    text-align: center;
                    font-size: 8.5pt;
                    font-weight: 800;
                    padding: 1.1mm;
                }
                .po-print-sign-body {
                    flex: 1;
                    display: flex;
                    flex-direction: column;
                    align-items: center;
                    justify-content: flex-end;
                    padding: 1.6mm 2mm 1.6mm;
                    text-align: center;
                }
                .po-print-sign-body img { max-height: 14mm; max-width: 42mm; object-fit: contain; margin-bottom: 1mm; }
                .po-print-sign-name { font-size: 9pt; font-weight: 800; text-transform: uppercase; }
                .po-print-sign-line {
                    width: 44mm;
                    border-top: 1px solid #111;
                    margin-top: 1mm;
                    padding-top: 0.6mm;
                    font-size: 8pt;
                    font-weight: 800;
                }
                .po-print-footer {
                    margin-top: auto;
                    padding-top: 1.6mm;
                    border-top: 1px solid #111;
                    display: flex;
                    justify-content: space-between;
                    font-size: 8.5pt;
                    font-weight: 700;
                }
                @media print {
                    @page { size: A4 portrait; margin: 0; }
                    html, body {
                        margin: 0 !important;
                        padding: 0 !important;
                        width: 210mm !important;
                        height: auto !important;
                        overflow: visible !important;
                        background: #fff !important;
                        zoom: 1 !important;
                        transform: none !important;
                    }
                    body.po-print-active > #root,
                    body > #root {
                        display: none !important;
                    }
                    .po-print-root {
                        display: block !important;
                        position: static !important;
                        left: auto !important;
                        top: auto !important;
                        width: 210mm !important;
                        max-width: 210mm !important;
                        margin: 0 !important;
                        padding: 0 !important;
                        background: #fff !important;
                        zoom: 1 !important;
                        transform: none !important;
                    }
                    .po-print-page {
                        width: 210mm !important;
                        height: 285mm !important;
                        min-height: 285mm !important;
                        max-height: 285mm !important;
                        margin: 0 !important;
                        page-break-after: always;
                        break-after: page;
                        box-shadow: none !important;
                    }
                    .po-print-page-last {
                        page-break-after: auto !important;
                        break-after: auto !important;
                    }
                    .po-print-items th { background: #dbeafe !important; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
                    .po-print-totals tr.grand td { background: #dcfce7 !important; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
                    .po-print-sign-head { background: #f8fafc !important; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
                }
            `}</style>

            {pages.map((pageItems, pageIdx) => {
                const isFirst = pageIdx === 0;
                const isLast = pageIdx === pages.length - 1;
                const serialStart = poPrintSerialStart(pages, pageIdx);
                return (
                    <div className={`po-print-page${isLast ? ' po-print-page-last' : ''}`} key={`po-print-${pageIdx}`}>
                        <div className={`po-print-header${isFirst ? '' : ' compact'}`}>
                            <div className="po-print-logo">
                                {logo.src ? (
                                    <img src={logo.src} alt={logo.alt} onError={logo.onError} />
                                ) : null}
                            </div>
                            <div className="po-print-company">
                                <div className="po-print-company-name">{company.companyName || 'JSK URJA'}</div>
                                {isFirst ? (
                                    <div className="po-print-company-meta">
                                        {company.address ? <div>{company.address}</div> : null}
                                        {(company.city || company.state || company.pincode) ? (
                                            <div>{[company.city, company.state].filter(Boolean).join(', ')}{company.pincode ? ` - ${company.pincode}` : ''}</div>
                                        ) : null}
                                        <div>
                                            {company.phone ? `Phone: ${company.phone}` : ''}
                                            {company.phone && company.email ? ' | ' : ''}
                                            {company.email ? `Email: ${company.email}` : ''}
                                        </div>
                                        {company.gstNumber ? <div><strong>GSTIN: {company.gstNumber}</strong></div> : null}
                                        {company.panNumber ? <div><strong>PAN: {company.panNumber}</strong></div> : null}
                                    </div>
                                ) : (
                                    <div className="po-print-company-meta">
                                        {po.poNumber}
                                        {company.gstNumber ? ` | GSTIN: ${company.gstNumber}` : ''}
                                    </div>
                                )}
                            </div>
                            <div className="po-print-doc">
                                <h1>PURCHASE ORDER</h1>
                                <div className="po-print-doc-no">{po.poNumber}</div>
                                <table>
                                    <tbody>
                                        <tr><td className="lbl">PO Date</td><td>{fmtPoDate(po.poDate)}</td></tr>
                                        <tr><td className="lbl">Due Date</td><td>{fmtPoDate(po.expectedDeliveryDate)}</td></tr>
                                    </tbody>
                                </table>
                            </div>
                        </div>

                        {isFirst ? (
                            <>
                                <div className="po-print-parties">
                                    <div className="po-print-party">
                                        <div className="po-print-party-label">Vendor / Supplier</div>
                                        <div className="po-print-party-name">{supplierName}</div>
                                        {supplierAddress ? <div className="po-print-party-line">{supplierAddress}</div> : null}
                                        {supplierGst ? <div className="po-print-party-line"><strong>GSTIN:</strong> {supplierGst}</div> : null}
                                        {supplierState ? <div className="po-print-party-line"><strong>State:</strong> {supplierState}</div> : null}
                                        {supplierContact ? <div className="po-print-party-line"><strong>Contact:</strong> {supplierContact}</div> : null}
                                    </div>
                                    <div className="po-print-party">
                                        <div className="po-print-party-label">Deliver To / Ship To</div>
                                        <div className="po-print-party-name">{company.companyName || 'JSK URJA'}</div>
                                        {shipAddress ? <div className="po-print-party-line">{shipAddress}</div> : null}
                                        {!shipAddress && company.address ? <div className="po-print-party-line">{company.address}</div> : null}
                                        {!shipAddress && (company.city || company.state) ? (
                                            <div className="po-print-party-line">{[company.city, company.state].filter(Boolean).join(', ')}{company.pincode ? ` - ${company.pincode}` : ''}</div>
                                        ) : null}
                                        {po.deliveryFacility ? <div className="po-print-party-line"><strong>Facility:</strong> {po.deliveryFacility}</div> : null}
                                        {(company.contactNumber || company.phone) ? (
                                            <div className="po-print-party-line"><strong>Contact:</strong> {company.contactNumber || company.phone}</div>
                                        ) : null}
                                    </div>
                                </div>
                                <div className="po-print-dispatch">
                                    <MetaCell label="Mode of Dispatch" value={po.dispatchMode || 'By Road'} />
                                    <MetaCell label="Terms of Payment" value={po.paymentTerms || '—'} />
                                    <MetaCell label="Expected Delivery" value={expectedDelivery} />
                                    <MetaCell label="Transporter" value={po.transporterName} />
                                    <MetaCell label="Vehicle" value={po.vehicleNo} />
                                    <MetaCell label="LR No." value={po.lrNumber} />
                                    <MetaCell label="Warehouse" value={po.warehouse} />
                                </div>
                            </>
                        ) : null}

                        <ItemTable items={pageItems} serialStart={serialStart} />
                        {!isLast ? <div className="po-print-continued">Continued on next page...</div> : null}

                        {isLast ? (
                            <>
                                <div className="po-print-summary">
                                    <div className="po-print-words">
                                        <div className="po-print-words-label">Amount in words</div>
                                        <div className="po-print-words-text">{numberToWords(amounts.grandTotal)}</div>
                                        {po.remarks ? (
                                            <div style={{ marginTop: '1.5mm' }}>
                                                <div className="po-print-words-label">Remarks</div>
                                                <div className="po-print-party-line">{po.remarks}</div>
                                            </div>
                                        ) : null}
                                    </div>
                                    <table className="po-print-totals">
                                        <tbody>
                                            <tr><td className="lbl">Total Taxable</td><td className="val">{fmtPoMoney(amounts.itemTaxable)}</td></tr>
                                            <tr><td className="lbl">Freight / Shipping</td><td className="val">{fmtPoMoney(amounts.freight)}</td></tr>
                                            <tr><td className="lbl">Taxable Amount</td><td className="val">{fmtPoMoney(amounts.totalTaxable)}</td></tr>
                                            {amounts.isIGST ? (
                                                <tr><td className="lbl">IGST @ {amounts.taxPercent}%</td><td className="val">{fmtPoMoney(amounts.totalTax)}</td></tr>
                                            ) : (
                                                <>
                                                    <tr><td className="lbl">CGST @ {amounts.taxPercent / 2}%</td><td className="val">{fmtPoMoney(amounts.totalTax / 2)}</td></tr>
                                                    <tr><td className="lbl">SGST @ {amounts.taxPercent / 2}%</td><td className="val">{fmtPoMoney(amounts.totalTax / 2)}</td></tr>
                                                </>
                                            )}
                                            <tr className="grand"><td className="lbl">Grand Total</td><td className="val">₹{fmtPoMoney(amounts.grandTotal)}</td></tr>
                                        </tbody>
                                    </table>
                                </div>
                                <div className="po-print-close">
                                    <div className="po-print-terms">
                                        <div className="po-print-terms-title">Terms and Conditions</div>
                                        <ol>
                                            {TERMS.map((line) => <li key={line}>{line}</li>)}
                                        </ol>
                                    </div>
                                    <div className="po-print-sign">
                                        <div className="po-print-sign-head">For {company.companyName || 'JSK URJA'}</div>
                                        <div className="po-print-sign-body">
                                            {signatureUrl ? <img src={signatureUrl} alt="Authorized signature" /> : null}
                                            <div className="po-print-sign-name">{signName}</div>
                                            {signMobile ? <div style={{ fontSize: '8.5pt' }}>Mob: {signMobile}</div> : null}
                                            <div className="po-print-sign-line">AUTHORIZED SIGNATORY</div>
                                        </div>
                                    </div>
                                </div>
                            </>
                        ) : null}

                        <div className="po-print-footer">
                            <span>{po.poNumber}</span>
                            <span>{company.companyName || 'JSK URJA'}</span>
                            <span>Page {pageIdx + 1} of {pages.length}</span>
                        </div>
                    </div>
                );
            })}
        </div>
    );

    if (typeof document === 'undefined') return documentNode;
    return createPortal(documentNode, document.body);
}
