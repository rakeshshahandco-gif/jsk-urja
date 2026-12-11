import mongoose from 'mongoose';
import bcrypt from 'bcryptjs';

const userSchema = new mongoose.Schema({
    name: {
        type: String,
        required: [true, 'Name is required'],
        trim: true
    },
    username: {
        type: String,
        required: [true, 'Username is required'],
        unique: true,
        trim: true,
        lowercase: true
    },
    email: {
        type: String,
        unique: true,
        trim: true,
        lowercase: true,
        sparse: true, // Allow null/missing and still be unique
        match: [/^\S+@\S+\.\S+$/, 'Please try a valid email address']
    },
    mobile: {
        type: String,
        trim: true
    },
    password: {
        type: String,
        required: [true, 'Password is required'],
        minlength: [6, 'Password must be at least 6 characters long'],
        select: false // Do not return password by default
    },
    // New Fields for User Management Module
    role: {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'Role'
    },
    roleName: { // Denormalized for quick access
        type: String,
        enum: ['superadmin', 'admin', 'manager', 'staff', 'viewer', 'accounts', 'sales', 'purchase', 'inventory', 'production', 'service', 'rd_manager', 'hardware_dev', 'firmware_dev', 'testing_eng', 'qa_head', 'management_viewer'],
        default: 'viewer'
    },
    department: {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'Department'
    },
    employeeCode: {
        type: String,
        trim: true
    },
    designation: {
        type: String,
        trim: true
    },
    reportingManager: {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'User'
    },
    joiningDate: {
        type: Date
    },
    profilePhoto: {
        type: String
    },
    allowLogin: {
        type: Boolean,
        default: true
    },
    forcePasswordChange: {
        type: Boolean,
        default: false
    },
    passwordExpiryDays: {
        type: Number,
        default: 90
    },
    /** Incremented on password reset or admin session invalidation to reject prior JWTs. */
    tokenVersion: {
        type: Number,
        default: 0
    },
    /** Timestamp of last password change; tokens issued earlier are rejected. */
    passwordChangedAt: {
        type: Date,
        default: null
    },
    dataScope: {
        type: String,
        enum: ['All', 'Own', 'Department', 'Assigned'],
        default: 'Own'
    },
    approvalLimit: {
        type: Number,
        default: 0
    },
    additionalPermissions: {
        type: Object,
        default: {}
    },
    isActive: {
        type: Boolean,
        default: true
    },
    /** Companies this user may access (when companyAccessConfigured is true). */
    assignedCompanyIds: [{
        type: mongoose.Schema.Types.ObjectId,
        ref: 'Company',
    }],
    /** When false (default), legacy access to all companies — JSK unchanged. */
    companyAccessConfigured: {
        type: Boolean,
        default: false,
    },
    lastLogin: {
        type: Date,
        default: null
    },
    notificationPreferences: {
        inApp: { type: Boolean, default: true },
        desktop: { type: Boolean, default: true },
        sound: { type: Boolean, default: true },
        taskAlerts: { type: Boolean, default: true },
        messageAlerts: { type: Boolean, default: true },
        reminderAlerts: { type: Boolean, default: true }
    }
}, {
    timestamps: true,
    disableTenant: true,
});

// hash password before saving
userSchema.pre('save', async function (next) {
    if (!this.isModified('password')) return next();
    this.password = await bcrypt.hash(this.password, 12);
    if (!this.isNew) {
        this.passwordChangedAt = new Date();
        this.tokenVersion = (Number(this.tokenVersion) || 0) + 1;
    }
    next();
});

// method to compare password
userSchema.methods.comparePassword = async function (candidatePassword, userPassword) {
    return await bcrypt.compare(candidatePassword, userPassword);
};

const User = mongoose.model('User', userSchema);

export { User };
