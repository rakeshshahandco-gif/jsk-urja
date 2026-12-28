/**
 * A4 HTML for the Raw Material / Finished Goods / Stock Movement Ledger exports (PDF and Print).
 * Page numbers come from the Puppeteer footer template; the in-page script reports
 * data-rows / data-overflow so the caller can verify nothing was clipped or dropped.
 */

const esc = (value) =>
    String(value ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');

export const PAGE_CONTENT_WIDTH_MM = { portrait: 195, landscape: 282 };

/**
 * @param {object} doc
 * @param {{ name: string, logoBase64?: string }} doc.company
 * @param {string} doc.title
 * @param {string} [doc.subtitle]
 * @param {Array<{label: string, value: string}>} doc.meta
 * @param {Array<{label: string, value: string}>} doc.summary
 * @param {string[]} doc.notes
 * @param {Array<{key: string, label: string, numeric: boolean, nowrap?: boolean}>} doc.columns
 * @param {string[][]} doc.rows  pre-formatted cell text, one array per data row
 * @param {string[][]} [doc.leadRows]  rows shown before data (e.g. ledger opening balance)
 * @param {string[][]} [doc.trailRows]  rows shown after data (e.g. ledger period totals)
 * @param {{ orientation: 'portrait'|'landscape', fontPt: number, wrapNumbers?: boolean, breakAnywhere?: boolean }} layout
 */
export function buildStockReportHtml(doc, layout) {
    const widthMm = PAGE_CONTENT_WIDTH_MM[layout.orientation] || PAGE_CONTENT_WIDTH_MM.landscape;
    const fontPt = Number(layout.fontPt) || 8.5;
    const numWrap = layout.wrapNumbers ? 'normal' : 'nowrap';
    const cols = doc.columns || [];

    const cellClass = (col) => (col?.numeric ? 'n' : col?.nowrap ? 'tn' : 't');
    const cell = (text, col) => `<td class="${cellClass(col)}">${esc(text)}</td>`;
    const rowHtml = (cells, cls) => `<tr class="${cls}">${cols.map((c, i) => cell(cells[i], c)).join('')}</tr>`;

    const metaHtml = (doc.meta || [])
        .filter((m) => m && m.value !== undefined && m.value !== null && m.value !== '')
        .map((m) => `<span class="m"><b>${esc(m.label)}:</b> ${esc(m.value)}</span>`)
        .join('');
    const summaryHtml = (doc.summary || [])
        .map((s) => `<div class="s"><div class="sl">${esc(s.label)}</div><div class="sv">${esc(s.value)}</div></div>`)
        .join('');
    const notesHtml = (doc.notes || []).map((n) => `<div class="note">${esc(n)}</div>`).join('');

    const bodyRows = [
        ...(doc.leadRows || []).map((r) => rowHtml(r, 'x lead')),
        ...(doc.rows || []).map((r) => rowHtml(r, 'r')),
        ...(doc.trailRows || []).map((r) => rowHtml(r, 'x trail')),
    ];
    const emptyRow = (doc.rows || []).length === 0
        ? `<tr class="x empty"><td colspan="${Math.max(1, cols.length)}">No records found for the selected filters.</td></tr>`
        : '';

    return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8" />
<title>${esc(doc.title)}</title>
<style>
  @page { size: A4 ${layout.orientation === 'portrait' ? 'portrait' : 'landscape'}; }
  * { box-sizing: border-box; }
  html, body { margin: 0; padding: 0; }
  body { font-family: Arial, Helvetica, sans-serif; color: #111827; font-size: ${fontPt}pt; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  .page { width: ${widthMm}mm; }
  .head { display: flex; align-items: center; gap: 10px; border-bottom: 1.5px solid #1f4e79; padding-bottom: 6px; margin-bottom: 6px; }
  .head img { max-height: 46px; max-width: 120px; object-fit: contain; }
  .co { font-size: ${fontPt + 5}pt; font-weight: 700; color: #1f4e79; }
  .title { font-size: ${fontPt + 3}pt; font-weight: 700; margin-top: 2px; }
  .sub { font-size: ${Math.max(6.5, fontPt - 0.5)}pt; color: #4b5563; margin-top: 1px; }
  .meta { display: flex; flex-wrap: wrap; gap: 3px 14px; margin: 4px 0 6px; font-size: ${Math.max(6.5, fontPt - 0.5)}pt; }
  .meta .m { overflow-wrap: anywhere; }
  .sum { display: flex; flex-wrap: wrap; gap: 6px; margin-bottom: 5px; }
  .s { border: 1px solid #cbd5e1; border-radius: 4px; padding: 3px 8px; }
  .sl { font-size: ${Math.max(6, fontPt - 1.5)}pt; color: #475569; text-transform: uppercase; }
  .sv { font-size: ${fontPt + 1.5}pt; font-weight: 700; }
  .note { font-size: ${Math.max(6, fontPt - 1)}pt; color: #374151; margin-bottom: 3px; font-style: italic; }
  table { width: 100%; border-collapse: collapse; table-layout: auto; margin-top: 4px; }
  thead { display: table-header-group; }
  tr { page-break-inside: avoid; break-inside: avoid; }
  th { background: #1f4e79; color: #fff; font-weight: 700; padding: 3px 4px; border: 0.5px solid #94a3b8; text-align: left; vertical-align: bottom; overflow-wrap: normal; word-break: normal; hyphens: none; }
  th.n { text-align: right; }
  td { padding: 2.5px 4px; border: 0.5px solid #cbd5e1; vertical-align: top; }
  td.t { overflow-wrap: ${layout.breakAnywhere ? 'anywhere' : 'break-word'}; word-break: normal; }
  td.tn { white-space: nowrap; }
  td.n { text-align: right; white-space: ${numWrap}; font-variant-numeric: tabular-nums; }
  tr.r:nth-child(even) td { background: #f8fafc; }
  tr.lead td { background: #eef2f7; font-weight: 700; }
  tr.trail td { background: #e2e8f0; font-weight: 700; }
  tr.empty td { text-align: center; padding: 14px; color: #64748b; }
</style>
</head>
<body>
<div class="page">
  <div class="head">
    ${doc.company?.logoBase64 ? `<img src="${esc(doc.company.logoBase64)}" alt="" />` : ''}
    <div>
      <div class="co">${esc(doc.company?.name || '')}</div>
      <div class="title">${esc(doc.title)}</div>
      ${doc.subtitle ? `<div class="sub">${esc(doc.subtitle)}</div>` : ''}
    </div>
  </div>
  <div class="meta">${metaHtml}</div>
  ${summaryHtml ? `<div class="sum">${summaryHtml}</div>` : ''}
  ${notesHtml}
  <table>
    <thead><tr>${cols.map((c) => `<th class="${c.numeric ? 'n' : 't'}">${esc(c.label)}</th>`).join('')}</tr></thead>
    <tbody>${bodyRows.join('')}${emptyRow}</tbody>
  </table>
</div>
<script>
  (function () {
    var page = document.querySelector('.page');
    var table = document.querySelector('table');
    var overflow = table && page && table.scrollWidth > page.clientWidth + 1 ? 1 : 0;
    var cells = document.querySelectorAll('td, th');
    for (var i = 0; i < cells.length; i++) {
      if (cells[i].scrollWidth > cells[i].clientWidth + 1) overflow++;
    }
    document.body.setAttribute('data-rows', String(document.querySelectorAll('tbody tr.r').length));
    document.body.setAttribute('data-overflow', String(overflow));
    document.body.setAttribute('data-ready', '1');
  })();
</script>
</body>
</html>`;
}

export function buildStockReportFooter({ companyName, title }) {
    const label = esc([companyName, title].filter(Boolean).join(' — '));
    return `<div style="width:100%;font-size:7px;color:#475569;padding:0 7.5mm;display:flex;justify-content:space-between;font-family:Arial,Helvetica,sans-serif;">
<span>${label}</span><span>Page <span class="pageNumber"></span> of <span class="totalPages"></span></span></div>`;
}
