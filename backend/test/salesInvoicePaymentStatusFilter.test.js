/**
 * Payment Status multi-select filter — list query parsing only.
 * Does not touch settlement / GST / numbering.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const ALLOWED = new Set(['Unpaid', 'Partially Paid', 'Paid', 'Cancelled']);

/** Mirror of getSalesInvoices paymentStatus query handling. */
function buildPaymentStatusClause(paymentStatus) {
    if (!paymentStatus) return undefined;
    const rawStatuses = Array.isArray(paymentStatus) ? paymentStatus : String(paymentStatus).split(',');
    const statuses = [...new Set(rawStatuses.map((s) => String(s || '').trim()).filter((s) => ALLOWED.has(s)))];
    if (statuses.length === 1) return statuses[0];
    if (statuses.length > 1) return { $in: statuses };
    return undefined;
}

describe('Sales Invoice paymentStatus multi-select filter', () => {
    it('1. single Unpaid → exact match', () => {
        assert.equal(buildPaymentStatusClause('Unpaid'), 'Unpaid');
    });

    it('2. single Partially Paid → exact match', () => {
        assert.equal(buildPaymentStatusClause('Partially Paid'), 'Partially Paid');
    });

    it('3. Unpaid + Partially Paid → $in OR', () => {
        assert.deepEqual(buildPaymentStatusClause('Unpaid,Partially Paid'), {
            $in: ['Unpaid', 'Partially Paid'],
        });
    });

    it('4. Paid + Cancelled → $in OR', () => {
        assert.deepEqual(buildPaymentStatusClause('Paid,Cancelled'), {
            $in: ['Paid', 'Cancelled'],
        });
    });

    it('5. empty / missing → no paymentStatus clause (All)', () => {
        assert.equal(buildPaymentStatusClause(undefined), undefined);
        assert.equal(buildPaymentStatusClause(''), undefined);
        assert.equal(buildPaymentStatusClause(' , '), undefined);
    });

    it('6. rejects unknown values; keeps allowed only', () => {
        assert.equal(buildPaymentStatusClause('Bogus'), undefined);
        assert.deepEqual(buildPaymentStatusClause('Unpaid,Bogus,Paid'), { $in: ['Unpaid', 'Paid'] });
    });

    it('controller list query uses $in for multi paymentStatus', () => {
        const src = fs.readFileSync(
            path.join(__dirname, '../src/controllers/salesInvoice.controller.js'),
            'utf8',
        );
        assert.match(src, /filter\.paymentStatus = \{ \$in: statuses \}/);
        assert.match(src, /String\(paymentStatus\)\.split\(','\)/);
    });
});
