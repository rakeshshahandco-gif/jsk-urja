import React from 'react';
import { documentLogoImgProps } from '@/config/documentBranding';
import {
    bomItemCode,
    bomItemName,
    bomItemUom,
    fmtBomDate,
    fmtBomMoney,
    paginateBomPrintItems,
} from './bomPrintUtils';

function Header({ bom, company, includeCost, compact }) {
    const product = bom.finishedProductId && typeof bom.finishedProductId === 'object'
        ? bom.finishedProductId
        : { itemName: bom.finishedProductName, itemCode: bom.finishedProductCode, uom: bom.finishedProductUom };
    const logo = documentLogoImgProps({ ...company, logoHeight: compact ? 32 : 48 });
    return (
        <>
            <div className={`bom-print-header${compact ? ' compact' : ''}`}>
                <div className="bom-print-logo">
                    {logo?.src ? (
                        <img
                            {...logo}
                            style={{ ...logo.style, maxWidth: compact ? '14mm' : '18mm', maxHeight: compact ? '10mm' : '14mm', width: 'auto', height: 'auto', objectFit: 'contain' }}
                            alt="Company logo"
                        />
                    ) : null}
                </div>
                <div>
                    <div className="bom-print-company-name">{company.companyName || ''}</div>
                    {compact ? (
                        <div className="bom-print-company-meta">{company.gstNumber ? `GSTIN: ${company.gstNumber}` : ''}</div>
                    ) : (
                        <div className="bom-print-company-meta">
                            {company.address ? <div>{company.address}</div> : null}
                            <div>{[company.city, company.state].filter(Boolean).join(', ')}{company.pincode ? ` - ${company.pincode}` : ''}</div>
                            <div>
                                {company.phone ? `Phone: ${company.phone}` : ''}
                                {company.phone && company.email ? ' | ' : ''}
                                {company.email ? `Email: ${company.email}` : ''}
                            </div>
                            {company.gstNumber ? <div><strong>GSTIN: {company.gstNumber}</strong></div> : null}
                        </div>
                    )}
                </div>
                <div className="bom-print-doc">
                    <h1>BILL OF MATERIAL</h1>
                    <div className="bom-print-otype">{includeCost ? 'COSTING BOM' : 'PRODUCTION BOM'}</div>
                    <div className="bom-print-bno">{bom.bomNumber || ''}</div>
                    <div>Version: {bom.version || '—'}</div>
                </div>
            </div>
            <div className="bom-print-meta">
                <div>
                    <span>Finished Product</span>
                    <strong>{product.itemName || '—'}</strong>
                    <em>{product.itemCode || '—'}</em>
                </div>
                <div><span>Version</span><strong>{bom.version || '—'}</strong></div>
                <div><span>Revision Date</span><strong>{fmtBomDate(bom.revisionDate)}</strong></div>
                <div><span>Status</span><strong>{bom.status || '—'}</strong></div>
                <div><span>Prod. Qty</span><strong>{bom.productionQuantity} {product.uom || 'NOS'}</strong></div>
                <div><span>BOM Type</span><strong>{bom.bomType || '—'}</strong></div>
            </div>
        </>
    );
}

function ItemRows({ items, serialStart, includeCost, sectionCount }) {
    let lastSection = null;
    return items.map((it, i) => {
        const no = Number(it.sectionNo) || 1;
        const showSection = sectionCount > 1 && no !== lastSection;
        lastSection = no;
        return (
            <React.Fragment key={`${serialStart + i}-${bomItemCode(it)}`}>
                {showSection ? (
                    <tr className="bom-print-sec">
                        <td colSpan={includeCost ? 11 : 8}>Section {no}: {it.sectionName || `Section ${no}`}</td>
                    </tr>
                ) : null}
                <tr>
                    <td className="ctr">{serialStart + i + 1}</td>
                    <td className="code">{bomItemCode(it)}</td>
                    <td>{bomItemName(it)}</td>
                    <td className="ctr">{it.componentType || '—'}</td>
                    <td className="num">{it.quantity}</td>
                    <td className="ctr">{bomItemUom(it)}</td>
                    {includeCost ? <td className="num">{fmtBomMoney(it.rate)}</td> : null}
                    {includeCost ? <td className="num">{fmtBomMoney(it.totalCost)}</td> : null}
                    <td className="ctr">{it.points || 0}</td>
                    {includeCost ? <td className="num">{fmtBomMoney(it.pointsLabourCost)}</td> : null}
                    <td>{it.remarks || ''}</td>
                </tr>
            </React.Fragment>
        );
    });
}

export default function BOMPrintDocument({ bom, company = {}, includeCost = false }) {
    if (!bom) return null;
    const pages = paginateBomPrintItems(bom.components || [], includeCost);
    const sectionCount = parseInt(bom.sectionCount, 10) || 1;
    const processBits = Object.entries(bom.processes || {}).filter(([, v]) => v).map(([k]) => k.replace(/([A-Z])/g, ' $1').trim()).join(', ');
    const labourLabel = bom.totalTextileProcessLabourCost ? 'Process Labour Cost' : 'Labour Cost';
    const labourValue = bom.totalTextileProcessLabourCost || bom.totalPointsLabourCost;

    return (
        <div className="bom-print-root print-view" aria-hidden="true">
            <style>{`
                .bom-print-root { display: none; }
                .bom-print-page {
                    width: 195mm; min-height: 282mm; box-sizing: border-box; background: #fff; color: #000;
                    font-family: Arial, Helvetica, sans-serif; display: flex; flex-direction: column;
                    padding: 0;
                }
                .bom-print-header { display: grid; grid-template-columns: 18mm 1fr 48mm; gap: 3mm; border-bottom: 1.5px solid #000; padding-bottom: 1.6mm; margin-bottom: 1.6mm; }
                .bom-print-header.compact { grid-template-columns: 14mm 1fr 46mm; }
                .bom-print-logo img { max-height: 48px; max-width: 18mm; object-fit: contain; }
                .bom-print-header.compact .bom-print-logo img { max-height: 32px; }
                .bom-print-company-name { font-size: 12pt; font-weight: 800; line-height: 1.15; }
                .bom-print-company-meta { font-size: 7.5pt; line-height: 1.25; margin-top: 0.5mm; }
                .bom-print-doc { text-align: right; font-size: 8pt; }
                .bom-print-doc h1 { margin: 0; font-size: 12pt; }
                .bom-print-otype { font-size: 8pt; font-weight: 800; letter-spacing: 0.04em; margin-top: 0.4mm; }
                .bom-print-bno { font-size: 10pt; font-weight: 800; margin: 0.4mm 0; }
                .bom-print-meta { display: grid; grid-template-columns: 1.6fr repeat(5, 1fr); border: 1px solid #000; margin-bottom: 1.6mm; }
                .bom-print-meta > div { padding: 1mm 1.4mm; border-right: 0.4pt solid #000; font-size: 7.5pt; }
                .bom-print-meta > div:last-child { border-right: none; }
                .bom-print-meta span { display: block; font-size: 6.5pt; font-weight: 800; text-transform: uppercase; color: #334155; }
                .bom-print-meta strong { display: block; font-size: 8pt; }
                .bom-print-meta em { display: block; font-style: normal; font-family: Consolas, monospace; font-size: 7.5pt; }
                .bom-print-items { width: 100%; border-collapse: collapse; table-layout: fixed; }
                .bom-print-items th, .bom-print-items td { border: 0.4pt solid #000; padding: 0.55mm 0.9mm; vertical-align: top; font-size: 7.6pt; overflow-wrap: break-word; word-break: normal; }
                .bom-print-items th { background: #dbeafe; font-size: 7pt; text-align: center; font-weight: 800; }
                .bom-print-items td.ctr { text-align: center; }
                .bom-print-items td.num { text-align: right; }
                .bom-print-items td.code { font-family: Consolas, monospace; font-size: 7pt; }
                .bom-print-items tr { break-inside: avoid; page-break-inside: avoid; }
                .bom-print-sec td { background: #f1f5f9; font-weight: 800; font-size: 7.5pt; }
                .bom-print-continued { font-size: 8pt; font-style: italic; margin-top: 1mm; }
                .bom-print-summary { display: grid; grid-template-columns: 1.15fr 0.85fr; border: 1px solid #000; border-top: none; }
                .bom-print-notes { padding: 1.6mm 2mm; border-right: 1px solid #000; font-size: 8pt; }
                .bom-print-slabel { font-size: 7.5pt; font-weight: 800; text-transform: uppercase; }
                .bom-print-totals { width: 100%; border-collapse: collapse; }
                .bom-print-totals td { border-bottom: 0.4pt solid #999; padding: 1mm 2mm; font-size: 8pt; }
                .bom-print-totals td.lbl { text-align: right; font-weight: 700; }
                .bom-print-totals td.val { text-align: right; width: 28mm; font-weight: 700; }
                .bom-print-totals tr.grand td { background: #dcfce7; font-size: 9.5pt; font-weight: 800; }
                .bom-print-signrow { display: grid; grid-template-columns: 1fr 1fr 1fr; gap: 8mm; margin-top: 8mm; text-align: center; font-size: 8pt; font-weight: 800; }
                .bom-print-signrow div { border-top: 1px solid #000; padding-top: 1mm; }
                .bom-print-close { display: grid; grid-template-columns: 1.2fr 0.8fr; gap: 3mm; margin-top: 2mm; }
                .bom-print-sign { border: 1px solid #000; min-height: 22mm; }
                .bom-print-signhead { border-bottom: 1px solid #000; text-align: center; font-size: 8pt; font-weight: 800; padding: 1mm; }
                .bom-print-signgrid { display: grid; grid-template-columns: 1fr 1fr 1fr; gap: 2mm; padding: 8mm 2mm 2mm; text-align: center; font-size: 7.5pt; font-weight: 800; }
                .bom-print-foot { margin-top: auto; padding-top: 1.4mm; border-top: 1px solid #000; display: flex; justify-content: space-between; font-size: 8pt; font-weight: 700; }
                @media print {
                    @page { size: A4 portrait; margin: 7.5mm; }
                    .bom-print-root, .bom-print-root * { visibility: visible !important; }
                    .bom-print-root { display: block !important; position: absolute; left: 0; top: 0; width: 100%; background: #fff; }
                    .bom-print-page { page-break-after: always; min-height: 282mm; }
                    .bom-print-page:last-of-type { page-break-after: auto; }
                    .bom-print-items th, .bom-print-items td {
                        border: 0.4pt solid #000 !important;
                        padding: 0.55mm 0.9mm !important;
                        font-size: 7.6pt !important;
                        text-transform: none !important;
                        overflow-wrap: break-word !important;
                        word-break: normal !important;
                    }
                    .bom-print-items td.code { font-size: 7pt !important; }
                    .bom-print-items th { background: #dbeafe !important; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
                    .bom-print-totals td { border: none !important; border-bottom: 0.4pt solid #999 !important; padding: 1mm 2mm !important; font-size: 8pt !important; }
                    .bom-print-totals tr.grand td { background: #dcfce7 !important; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
                }
            `}</style>
            {pages.map((pageItems, pageIdx) => {
                const isLast = pageIdx === pages.length - 1;
                const serialStart = pages.slice(0, pageIdx).reduce((sum, page) => sum + page.length, 0);
                return (
                    <div className="bom-print-page" key={`bom-print-${pageIdx}`}>
                        <Header bom={bom} company={company} includeCost={includeCost} compact={pageIdx > 0} />
                        <table className="bom-print-items">
                            <colgroup>
                                {includeCost ? (
                                    <>
                                        <col style={{ width: '4%' }} /><col style={{ width: '13.5%' }} /><col style={{ width: '19.5%' }} /><col style={{ width: '6.5%' }} />
                                        <col style={{ width: '6%' }} /><col style={{ width: '5.5%' }} /><col style={{ width: '8%' }} /><col style={{ width: '10%' }} />
                                        <col style={{ width: '6%' }} /><col style={{ width: '8%' }} /><col style={{ width: '13%' }} />
                                    </>
                                ) : (
                                    <>
                                        <col style={{ width: '5%' }} /><col style={{ width: '16%' }} /><col style={{ width: '31%' }} /><col style={{ width: '9%' }} />
                                        <col style={{ width: '7%' }} /><col style={{ width: '7%' }} /><col style={{ width: '7%' }} /><col style={{ width: '18%' }} />
                                    </>
                                )}
                            </colgroup>
                            <thead>
                                <tr>
                                    <th>Sr</th><th>Item Code</th><th>Item Description</th><th>Type</th>
                                    <th>Qty</th><th>UOM</th>
                                    {includeCost ? <th>Rate</th> : null}
                                    {includeCost ? <th>Material Cost</th> : null}
                                    <th>Points</th>
                                    {includeCost ? <th>Labour</th> : null}
                                    <th>Remarks / PCB Ref</th>
                                </tr>
                            </thead>
                            <tbody>
                                <ItemRows items={pageItems} serialStart={serialStart} includeCost={includeCost} sectionCount={sectionCount} />
                            </tbody>
                        </table>
                        {!isLast ? <div className="bom-print-continued">Continued on next page...</div> : includeCost ? (
                            <>
                                <div className="bom-print-summary">
                                    <div className="bom-print-notes">
                                        {bom.remarks ? <><div className="bom-print-slabel">BOM Remarks</div><div>{bom.remarks}</div></> : null}
                                        {processBits ? <><div className="bom-print-slabel" style={{ marginTop: '1.5mm' }}>Manufacturing Flow</div><div>{processBits}</div></> : null}
                                    </div>
                                    <table className="bom-print-totals">
                                        <tbody>
                                            <tr><td className="lbl">Raw Material Cost</td><td className="val">{fmtBomMoney(bom.totalRawMaterialCost)}</td></tr>
                                            <tr><td className="lbl">{labourLabel}</td><td className="val">{fmtBomMoney(labourValue)}</td></tr>
                                            {bom.totalProcessCost ? <tr><td className="lbl">Process Cost</td><td className="val">{fmtBomMoney(bom.totalProcessCost)}</td></tr> : null}
                                            {bom.overheadCost ? <tr><td className="lbl">Overhead Cost</td><td className="val">{fmtBomMoney(bom.overheadCost)}</td></tr> : null}
                                            {bom.labourCost ? <tr><td className="lbl">Other Labour Cost</td><td className="val">{fmtBomMoney(bom.labourCost)}</td></tr> : null}
                                            <tr className="grand"><td className="lbl">Final Unit Cost</td><td className="val">{fmtBomMoney(bom.finalProductionCostPerUnit)}</td></tr>
                                        </tbody>
                                    </table>
                                </div>
                                <div className="bom-print-signrow"><div>Prepared By</div><div>Production Head</div><div>Authorized By</div></div>
                            </>
                        ) : (
                            <div className="bom-print-close">
                                <div>
                                    {bom.remarks ? <><div className="bom-print-slabel">BOM Remarks</div><div>{bom.remarks}</div></> : null}
                                    {processBits ? <><div className="bom-print-slabel" style={{ marginTop: '1.5mm' }}>Manufacturing Flow</div><div>{processBits}</div></> : null}
                                </div>
                                <div className="bom-print-sign">
                                    <div className="bom-print-signhead">Authorization</div>
                                    <div className="bom-print-signgrid"><div>Prepared By</div><div>Production Head</div><div>Authorized By</div></div>
                                </div>
                            </div>
                        )}
                        <div className="bom-print-foot">
                            <span>{bom.bomNumber}</span>
                            <span>{includeCost ? 'Costing BOM' : 'Production BOM'}</span>
                            <span>Page {pageIdx + 1} of {pages.length}</span>
                        </div>
                    </div>
                );
            })}
        </div>
    );
}
