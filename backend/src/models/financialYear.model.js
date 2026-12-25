import mongoose from 'mongoose';
import { parseIndianFYName, parseUtcDateOnly } from '../utils/fyUtils.js';

const financialYearSchema = new mongoose.Schema({
    name: {
        type: String,
        required: true,
        trim: true,
        unique: true, // e.g. "2025-2026" (existing index preserved; no tenancy migration)
    },
    startDate: {
        type: Date,
        required: true,
    },
    endDate: {
        type: Date,
        required: true,
    },
    status: {
        type: String,
        enum: ['Active', 'Closed', 'Archived'],
        default: 'Active',
    },
    isCurrent: {
        type: Boolean,
        default: false,
    },
    remarks: {
        type: String,
        trim: true,
        default: '',
    },
    /**
     * Optional company ownership tag (additive, non-unique).
     * Existing disableTenant:true and global unique index on `name` remain unchanged
     * so legacy shared FY documents without companyId continue working without migration.
     */
    companyId: {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'Company',
        default: null,
    },
    /** Exceptional accounting period governance (distinct from statutory Indian tax FY). */
    isExceptionalPeriod: {
        type: Boolean,
        default: false,
    },
    exceptionJustification: {
        type: String,
        trim: true,
        default: '',
    },
    exceptionEvidenceRef: {
        type: String,
        trim: true,
        default: '',
    },
    exceptionApprovedBy: {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'User',
        default: null,
    },
    exceptionApprovedAt: {
        type: Date,
        default: null,
    },
    /**
     * Statutory Indian tax period bounds (01-04-YYYY to 31-03-(YYYY+1)) kept distinct
     * from exceptional accounting periods so GST/TDS/Income Tax remain statutorily aligned.
     */
    statutoryTaxStartDate: {
        type: Date,
        default: null,
    },
    statutoryTaxEndDate: {
        type: Date,
        default: null,
    },
    createdBy: {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'User',
    },
    updatedBy: {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'User',
        default: null,
    },
    lastChangeReason: {
        type: String,
        trim: true,
        default: '',
    },
}, {
    timestamps: true,
    // FY master is shared (2025-26, 2026-27) — not per-company. Without this,
    // tenant scope hides legacy rows that have no companyId on Render.
    disableTenant: true,
});

// Schema-level date integrity guard (prevents invalid or inverted date ranges on any save path)
financialYearSchema.pre('validate', function (next) {
    const start = parseUtcDateOnly(this.startDate);
    const end = parseUtcDateOnly(this.endDate);
    if (!start) {
        this.invalidate('startDate', 'Start date must be a valid date');
    }
    if (!end) {
        this.invalidate('endDate', 'End date must be a valid date');
    }
    if (start && end && end.date.getTime() <= start.date.getTime()) {
        this.invalidate('endDate', 'End date must be strictly after start date');
    }

    const parsed = parseIndianFYName(this.name);
    if (parsed) {
        if (!this.statutoryTaxStartDate) this.statutoryTaxStartDate = parsed.statutoryStartDate;
        if (!this.statutoryTaxEndDate) this.statutoryTaxEndDate = parsed.statutoryEndDate;
    }
    next();
});

// Ensure only one FY is marked as current at a time within the applicable company scope
financialYearSchema.pre('save', async function (next) {
    if (this.isCurrent) {
        const scopeFilter = this.companyId
            ? { _id: { $ne: this._id }, companyId: this.companyId }
            : { _id: { $ne: this._id }, $or: [{ companyId: null }, { companyId: { $exists: false } }] };
        const session = this.$session();
        const opts = session ? { session } : {};
        await this.constructor.updateMany(scopeFilter, { isCurrent: false }, opts);
    }
    next();
});

const FinancialYear = mongoose.model('FinancialYear', financialYearSchema);

export { FinancialYear };
