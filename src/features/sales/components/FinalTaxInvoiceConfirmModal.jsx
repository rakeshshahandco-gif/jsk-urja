import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

function fmtCur(n) {
  return `₹${(Number(n) || 0).toLocaleString('en-IN', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

/**
 * Mandatory final transaction confirmation modal before POST /api/v1/sales-invoices.
 * - Cancel receives default focus; Confirm has NO autoFocus.
 * - Enter key is blocked so keyboard presses can never create an invoice.
 * - Escape / backdrop click closes safely (never confirms) when not submitting.
 * - Checkbox must be explicitly checked before Confirm button unlocks.
 * - Remains visible while request is processing; double-click is strictly guarded.
 */
export default function FinalTaxInvoiceConfirmModal({
  open,
  isEstimate = false,
  summary = {},
  submitting = false,
  checkingCreate = false,
  onCancel,
  onConfirm,
}) {
  const [confirmed, setConfirmed] = useState(false);
  const cancelBtnRef = useRef(null);
  const clickLockRef = useRef(false);

  useEffect(() => {
    if (!open) {
      setConfirmed(false);
      clickLockRef.current = false;
      return;
    }
    setConfirmed(false);
    clickLockRef.current = false;
    const t = window.setTimeout(() => cancelBtnRef.current?.focus(), 40);
    return () => window.clearTimeout(t);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const handleKeyDown = (e) => {
      if (e.key === 'Enter') {
        // Hard block: Enter must NEVER trigger invoice creation from this modal.
        e.preventDefault();
        e.stopPropagation();
        return;
      }
      if (e.key === 'Escape' && !submitting && !checkingCreate) {
        e.preventDefault();
        e.stopPropagation();
        onCancel?.();
      }
    };
    window.addEventListener('keydown', handleKeyDown, true);
    return () => window.removeEventListener('keydown', handleKeyDown, true);
  }, [open, submitting, checkingCreate, onCancel]);

  if (!open) return null;

  const busy = Boolean(submitting || checkingCreate);
  const docTypeLabel = isEstimate ? 'ESTIMATE (NON-GST)' : 'TAX INVOICE';
  const checkboxText = isEstimate
    ? 'I confirm that I want to create this Estimate (Non-GST).'
    : 'I confirm that I want to create this Tax Invoice.';
  const confirmBtnText = checkingCreate
    ? 'Checking whether invoice was created...'
    : submitting
    ? (isEstimate ? 'Creating Estimate...' : 'Creating Tax Invoice...')
    : (isEstimate ? 'CONFIRM CREATE ESTIMATE' : 'CONFIRM CREATE TAX INVOICE');

  const handleConfirmClick = () => {
    if (!confirmed || busy || clickLockRef.current) return;
    clickLockRef.current = true;
    onConfirm?.();
  };

  const handleBackdropClick = (e) => {
    if (e.target !== e.currentTarget) return;
    if (busy) return;
    onCancel?.();
  };

  const modal = (
    <div
      role="presentation"
      onClick={handleBackdropClick}
      style={{
        position: 'fixed',
        inset: 0,
        background: 'rgba(15, 23, 42, 0.58)',
        zIndex: 10100,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: 16,
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="final-invoice-confirm-title"
        onClick={(e) => e.stopPropagation()}
        style={{
          background: '#fff',
          borderRadius: 14,
          width: '100%',
          maxWidth: 480,
          boxShadow: '0 24px 60px rgba(0,0,0,0.32)',
          border: '1px solid #cbd5e1',
          borderTop: `5px solid ${isEstimate ? '#d97706' : '#0d9488'}`,
          overflow: 'hidden',
        }}
      >
        <div
          style={{
            padding: '16px 20px',
            borderBottom: '1px solid #e2e8f0',
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            background: '#f8fafc',
          }}
        >
          <div>
            <div style={{ fontSize: 11, fontWeight: 800, color: isEstimate ? '#b45309' : '#0f766e', letterSpacing: '0.06em' }}>
              FINAL TRANSACTION CONFIRMATION
            </div>
            <h3
              id="final-invoice-confirm-title"
              style={{ margin: '2px 0 0', fontSize: 18, fontWeight: 800, color: '#0f172a' }}
            >
              {isEstimate ? 'Confirm Create Estimate' : 'Confirm Create Tax Invoice'}
            </h3>
          </div>
          <button
            type="button"
            disabled={busy}
            onClick={() => !busy && onCancel?.()}
            aria-label="Close"
            style={{
              border: 'none',
              background: 'transparent',
              fontSize: 22,
              cursor: busy ? 'not-allowed' : 'pointer',
              color: '#64748b',
              lineHeight: 1,
            }}
          >
            ×
          </button>
        </div>

        <div style={{ padding: '18px 20px' }}>
          <div
            style={{
              background: '#f8fafc',
              border: '1px solid #e2e8f0',
              borderRadius: 10,
              padding: '12px 14px',
              display: 'grid',
              gap: 8,
              fontSize: 13,
              color: '#334155',
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12 }}>
              <span style={{ color: '#64748b' }}>Document Type</span>
              <span
                style={{
                  fontWeight: 800,
                  fontSize: 11,
                  padding: '2px 8px',
                  borderRadius: 999,
                  background: isEstimate ? '#fef3c7' : '#ccfbf1',
                  color: isEstimate ? '#92400e' : '#0f766e',
                }}
              >
                {docTypeLabel}
              </span>
            </div>
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12 }}>
              <span style={{ color: '#64748b' }}>Customer Name</span>
              <strong style={{ textAlign: 'right', color: '#0f172a' }}>{summary.customerName || '—'}</strong>
            </div>
            {summary.soNumber && (
              <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12 }}>
                <span style={{ color: '#64748b' }}>Sales Order No.</span>
                <strong style={{ color: '#2563eb' }}>{summary.soNumber}</strong>
              </div>
            )}
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12 }}>
              <span style={{ color: '#64748b' }}>Invoice Series</span>
              <strong style={{ color: '#0f172a' }}>{summary.seriesLabel || '—'}</strong>
            </div>
            <div style={{ borderTop: '1px dashed #cbd5e1', margin: '4px 0' }} />
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12 }}>
              <span style={{ color: '#64748b' }}>Taxable Amount</span>
              <span style={{ fontWeight: 600 }}>{fmtCur(summary.taxableAmount)}</span>
            </div>
            {Number(summary.freightAmount || 0) > 0 && (
              <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12 }}>
                <span style={{ color: '#64748b' }}>Freight / Other Charges</span>
                <span style={{ fontWeight: 600 }}>{fmtCur(summary.freightAmount)}</span>
              </div>
            )}
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12 }}>
              <span style={{ color: '#64748b' }}>GST Amount</span>
              <span style={{ fontWeight: 600 }}>
                {summary.gstApplicable === false ? '₹0.00 (Non-GST)' : fmtCur(summary.gstAmount)}
              </span>
            </div>
            <div
              style={{
                borderTop: '2px solid #0f172a',
                paddingTop: 8,
                marginTop: 2,
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                fontSize: 16,
                fontWeight: 800,
                color: '#16a34a',
              }}
            >
              <span>Grand Total</span>
              <span>₹{(Number(summary.grandTotal) || 0).toLocaleString('en-IN')}</span>
            </div>
          </div>

          <label
            style={{
              display: 'flex',
              alignItems: 'flex-start',
              gap: 10,
              marginTop: 16,
              padding: '10px 12px',
              borderRadius: 8,
              background: confirmed ? '#f0fdfa' : '#fff7ed',
              border: `1px solid ${confirmed ? '#5eead4' : '#fdba74'}`,
              cursor: busy ? 'not-allowed' : 'pointer',
              fontSize: 13,
              fontWeight: 700,
              color: '#0f172a',
              userSelect: 'none',
            }}
          >
            <input
              type="checkbox"
              checked={confirmed}
              disabled={busy}
              onChange={(e) => setConfirmed(e.target.checked)}
              style={{ width: 17, height: 17, marginTop: 1, cursor: busy ? 'not-allowed' : 'pointer' }}
            />
            <span>{checkboxText}</span>
          </label>
        </div>

        <div
          style={{
            padding: '12px 20px 16px',
            borderTop: '1px solid #e2e8f0',
            display: 'flex',
            justifyContent: 'flex-end',
            gap: 10,
            background: '#f8fafc',
          }}
        >
          <button
            ref={cancelBtnRef}
            type="button"
            disabled={busy}
            onClick={() => !busy && onCancel?.()}
            style={{
              padding: '9px 16px',
              background: '#fff',
              border: '1px solid #cbd5e1',
              borderRadius: 8,
              fontWeight: 700,
              fontSize: 13,
              cursor: busy ? 'not-allowed' : 'pointer',
              color: '#334155',
            }}
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={!confirmed || busy}
            onClick={handleConfirmClick}
            style={{
              padding: '9px 18px',
              background: !confirmed || busy ? '#94a3b8' : (isEstimate ? '#d97706' : '#0d9488'),
              color: '#fff',
              border: 'none',
              borderRadius: 8,
              fontWeight: 800,
              fontSize: 13,
              cursor: !confirmed || busy ? 'not-allowed' : 'pointer',
              letterSpacing: '0.02em',
            }}
          >
            {confirmBtnText}
          </button>
        </div>
      </div>
    </div>
  );

  return createPortal(modal, document.body);
}
