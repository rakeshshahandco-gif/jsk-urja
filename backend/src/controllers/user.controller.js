import httpStatus from 'http-status';
import bcrypt from 'bcryptjs';
import { User } from '../models/user.model.js';
import { Role } from '../models/role.model.js';
import { Department } from '../models/department.model.js';
import { UserActivityLog } from '../models/userActivityLog.model.js';
import { AuditLog } from '../models/auditLog.model.js';
import { ApiError } from '../utils/ApiError.js';
import { ApiResponse } from '../utils/ApiResponse.js';
import { asyncHandler } from '../utils/asyncHandler.js';
import { syncPermissionsWithRegistry } from '../utils/permission.utils.js';
import { extractClientIp, extractUserAgent } from '../utils/clientIp.util.js';
import { validateStrongPassword, sanitizeSecurityAuditMeta } from '../utils/passwordPolicy.util.js';
import {
    mongooseFilterUsersForCompany,
    normalizeUserCompanyAssignment,
    assertActingUserCanManageTargetUser,
    assertRoleAssignmentAllowed,
} from '../services/companyUserAccess.service.js';

// --- ROLE CONTROLLERS ---

export const createRole = asyncHandler(async (req, res) => {
    // Sync permissions with registry to ensure all modules are present even if not sent by UI
    const isFullAccess = req.body.name?.toLowerCase().includes('admin') || req.body.isSystemRole;
    const syncedPermissions = syncPermissionsWithRegistry(req.body.permissions || {}, isFullAccess);
    
    const role = await Role.create({ 
        ...req.body, 
        permissions: syncedPermissions,
        createdBy: req.user.id 
    });
    res.status(httpStatus.CREATED).send(new ApiResponse(httpStatus.CREATED, role, 'Role created successfully'));
});

export const getRoles = asyncHandler(async (req, res) => {
    const roles = await Role.find({ isActive: true });
    const isSuperadmin = String(req.user?.roleName || '').toLowerCase() === 'superadmin';
    
    // Sync each role's permissions with the current registry
    const syncedRoles = roles
        .filter((role) => isSuperadmin || String(role.name || '').toLowerCase() !== 'superadmin')
        .map(role => {
        const roleObj = role.toObject();
        const isFullAccess = roleObj.name?.toLowerCase().includes('admin') || roleObj.isSystemRole;
        roleObj.permissions = syncPermissionsWithRegistry(roleObj.permissions || {}, isFullAccess);
        return roleObj;
    });

    res.send(new ApiResponse(httpStatus.OK, syncedRoles));
});

export const updateRole = asyncHandler(async (req, res) => {
    // Sync permissions before update to ensure data consistency
    if (req.body.permissions) {
        const isFullAccess = req.body.name?.toLowerCase().includes('admin') || req.body.isSystemRole;
        req.body.permissions = syncPermissionsWithRegistry(req.body.permissions, isFullAccess);
    }

    const role = await Role.findByIdAndUpdate(req.params.id, req.body, { new: true });
    if (!role) throw new ApiError(httpStatus.NOT_FOUND, 'Role not found');
    res.send(new ApiResponse(httpStatus.OK, role, 'Role updated successfully'));
});

// --- DEPARTMENT CONTROLLERS ---

export const createDepartment = asyncHandler(async (req, res) => {
    const dept = await Department.create({ ...req.body, createdBy: req.user.id });
    res.status(httpStatus.CREATED).send(new ApiResponse(httpStatus.CREATED, dept, 'Department created successfully'));
});

export const getDepartments = asyncHandler(async (req, res) => {
    const depts = await Department.find({ isActive: true });
    res.send(new ApiResponse(httpStatus.OK, depts));
});

// --- USER CONTROLLERS ---

export const getUsers = asyncHandler(async (req, res) => {
    const companyId = req.companyId || req.query?.companyId;
    const filter = companyId ? mongooseFilterUsersForCompany(companyId) : {};

    const users = await User.find(filter)
        .populate('role')
        .populate('department', 'name')
        .populate('assignedCompanyIds', 'companyName')
        .select('-password');
    
    // Sync permissions for each user's role and additionalPermissions
    const syncedUsers = users.map(user => {
        const userObj = user.toObject();
        if (userObj.role) {
            const isFullAccess = userObj.role.name?.toLowerCase().includes('admin') || userObj.role.isSystemRole;
            userObj.role.permissions = syncPermissionsWithRegistry(userObj.role.permissions || {}, isFullAccess);
        }
        // Also sync user-level additionalPermissions if any
        userObj.additionalPermissions = syncPermissionsWithRegistry(userObj.additionalPermissions || {}, false);
        return userObj;
    });

    res.send(new ApiResponse(httpStatus.OK, syncedUsers));
});

export const createUser = asyncHandler(async (req, res) => {
    const { role } = req.body;
    if (role) {
        const roleDoc = await Role.findById(role);
        if (roleDoc) {
            req.body.roleName = roleDoc.name;
        }
    }
    await assertRoleAssignmentAllowed(req.user, { roleName: req.body.roleName, roleId: role });
    const payload = normalizeUserCompanyAssignment(req.body, {
        activeCompanyId: req.companyId,
        actingUser: req.user,
    });
    const user = await User.create(payload);
    const userResponse = await User.findById(user._id)
        .select('-password')
        .populate('role', 'name')
        .populate('assignedCompanyIds', 'companyName');
    res.status(httpStatus.CREATED).send(new ApiResponse(httpStatus.CREATED, userResponse, 'User created successfully'));
});

export const getUser = asyncHandler(async (req, res) => {
    const user = await User.findById(req.params.id)
        .populate('role')
        .populate('department')
        .populate('reportingManager', 'name')
        .populate('assignedCompanyIds', 'companyName')
        .select('-password');
    if (!user) throw new ApiError(httpStatus.NOT_FOUND, 'User not found');
    await assertActingUserCanManageTargetUser(req.user, user, req.companyId);
    res.send(new ApiResponse(httpStatus.OK, user));
});

export const updateUser = asyncHandler(async (req, res) => {
    const existing = await User.findById(req.params.id);
    if (!existing) throw new ApiError(httpStatus.NOT_FOUND, 'User not found');
    if (String(existing.roleName || '').toLowerCase() === 'superadmin'
        && String(req.user?.roleName || '').toLowerCase() !== 'superadmin') {
        throw new ApiError(httpStatus.FORBIDDEN, 'Only Platform Admin can manage superadmin users');
    }
    await assertActingUserCanManageTargetUser(req.user, existing, req.companyId);

    const { role } = req.body;
    if (role) {
        const roleDoc = await Role.findById(role);
        if (roleDoc) {
            req.body.roleName = roleDoc.name;
        }
    }
    await assertRoleAssignmentAllowed(req.user, { roleName: req.body.roleName, roleId: role });
    const payload = normalizeUserCompanyAssignment(req.body, {
        activeCompanyId: req.companyId,
        actingUser: req.user,
    });
    // Never allow client to spoof tokenVersion directly
    delete payload.tokenVersion;
    if (typeof payload.password === 'string' && payload.password.trim().length > 0) {
        payload.password = await bcrypt.hash(payload.password.trim(), 12);
        payload.passwordChangedAt = new Date();
        payload.tokenVersion = (Number(existing.tokenVersion) || 0) + 1;
    } else {
        delete payload.password;
    }
    const user = await User.findByIdAndUpdate(req.params.id, payload, { new: true })
        .populate('role', 'name')
        .populate('department', 'name')
        .populate('assignedCompanyIds', 'companyName')
        .select('-password');
    if (!user) throw new ApiError(httpStatus.NOT_FOUND, 'User not found');
    res.send(new ApiResponse(httpStatus.OK, user, 'User updated successfully'));
});

/**
 * Admin-controlled password reset for CRM users (no email dependency).
 * - Requires Admin/Superadmin + re-verification of acting Admin's own password.
 * - Hashes new temporary password, sets passwordChangedAt, increments tokenVersion (invalidates all old JWTs),
 *   and sets forcePasswordChange flag.
 * - NEVER modifies role, permissions, company access, FY access, or business data.
 * - NEVER stores or logs plain-text password.
 */
export const resetUserPassword = asyncHandler(async (req, res) => {
    const { newPassword, confirmPassword, forcePasswordChange = true, adminPassword } = req.body || {};

    if (typeof adminPassword !== 'string' || !adminPassword) {
        throw new ApiError(400, 'Please enter your Admin password to authorize this password reset.');
    }

    const actingAdmin = await User.findById(req.user._id).select('+password');
    if (!actingAdmin) {
        throw new ApiError(401, 'Acting admin account not found.');
    }
    const adminPwdOk = await actingAdmin.comparePassword(adminPassword, actingAdmin.password);
    if (!adminPwdOk) {
        throw new ApiError(403, 'Admin password verification failed. Password reset denied.');
    }

    const existing = await User.findById(req.params.id);
    if (!existing) throw new ApiError(httpStatus.NOT_FOUND, 'User not found');

    if (String(existing.roleName || '').toLowerCase() === 'superadmin'
        && String(req.user?.roleName || '').toLowerCase() !== 'superadmin') {
        throw new ApiError(httpStatus.FORBIDDEN, 'Only Platform Admin can reset a superadmin password');
    }
    await assertActingUserCanManageTargetUser(req.user, existing, req.companyId);

    if (typeof confirmPassword === 'string' && newPassword !== confirmPassword) {
        throw new ApiError(httpStatus.BAD_REQUEST, 'New temporary password and confirm password do not match.');
    }

    const strength = validateStrongPassword(newPassword, { username: existing.username });
    if (!strength.ok) {
        throw new ApiError(httpStatus.BAD_REQUEST, strength.message);
    }

    const hashedPassword = await bcrypt.hash(newPassword, 12);
    const now = new Date();
    const shouldForceChange = forcePasswordChange !== false;

    // Atomically update ONLY password & session fields — never touch role, permissions, company access, or business data.
    const updated = await User.findByIdAndUpdate(
        existing._id,
        {
            $set: {
                password: hashedPassword,
                passwordChangedAt: now,
                forcePasswordChange: shouldForceChange,
            },
            $inc: { tokenVersion: 1 },
        },
        { new: true }
    ).select('-password');

    const ipAddress = extractClientIp(req);
    const userAgent = extractUserAgent(req);
    const auditMeta = sanitizeSecurityAuditMeta({
        event: 'USER_PASSWORD_RESET',
        targetUserId: String(existing._id),
        targetUsername: existing.username,
        resetByAdminId: String(req.user._id),
        resetByUsername: req.user.username,
        forcePasswordChange: shouldForceChange,
        timestamp: now.toISOString(),
        requestId: req.headers?.['x-request-id'] || '',
        ipAddress,
        userAgent,
    });

    await UserActivityLog.create({
        userId: req.user._id,
        companyId: req.companyId || null,
        username: req.user.username,
        action: 'USER_PASSWORD_RESET',
        module: 'auth',
        entityType: 'User',
        entityId: existing._id,
        description: `Admin ${req.user.username} reset password and invalidated all sessions for ${existing.username}`,
        ipAddress,
        userAgent,
        meta: auditMeta,
    }).catch(() => {});

    await AuditLog.create({
        user: req.user._id,
        action: 'OTHER',
        module: 'UserManagement',
        resourceId: existing._id,
        description: `USER_PASSWORD_RESET: ${req.user.username} reset password for ${existing.username}`,
        details: auditMeta,
        ipAddress,
        userAgent,
    }).catch(() => {});

    res.send(new ApiResponse(httpStatus.OK, {
        userId: updated._id,
        username: updated.username,
        forcePasswordChange: updated.forcePasswordChange,
        passwordChangedAt: updated.passwordChangedAt,
        tokenVersion: updated.tokenVersion,
    }, `Password reset and all active sessions logged out for ${updated.username}`));
});

/**
 * Invalidate all active JWT sessions for a single user (forces immediate re-login without changing password).
 */
export const invalidateUserSessions = asyncHandler(async (req, res) => {
    const existing = await User.findById(req.params.id);
    if (!existing) throw new ApiError(httpStatus.NOT_FOUND, 'User not found');
    if (String(existing.roleName || '').toLowerCase() === 'superadmin'
        && String(req.user?.roleName || '').toLowerCase() !== 'superadmin') {
        throw new ApiError(httpStatus.FORBIDDEN, 'Only Platform Admin can invalidate superadmin sessions');
    }
    await assertActingUserCanManageTargetUser(req.user, existing, req.companyId);

    const updated = await User.findByIdAndUpdate(
        req.params.id,
        { $inc: { tokenVersion: 1 } },
        { new: true }
    ).select('-password');

    const ipAddress = extractClientIp(req);
    const userAgent = extractUserAgent(req);
    const auditMeta = sanitizeSecurityAuditMeta({
        event: 'USER_SESSIONS_INVALIDATED',
        targetUserId: String(existing._id),
        targetUsername: existing.username,
        invalidatedByAdminId: String(req.user._id),
        invalidatedByUsername: req.user.username,
        timestamp: new Date().toISOString(),
        requestId: req.headers?.['x-request-id'] || '',
        ipAddress,
        userAgent,
    });

    await UserActivityLog.create({
        userId: req.user._id,
        companyId: req.companyId || null,
        username: req.user.username,
        action: 'USER_SESSIONS_INVALIDATED',
        module: 'auth',
        entityType: 'User',
        entityId: existing._id,
        description: `Force-logged out all sessions for ${existing.username}`,
        ipAddress,
        userAgent,
        meta: auditMeta,
    }).catch(() => {});

    await AuditLog.create({
        user: req.user._id,
        action: 'OTHER',
        module: 'UserManagement',
        resourceId: existing._id,
        description: `USER_SESSIONS_INVALIDATED: ${req.user.username} invalidated sessions for ${existing.username}`,
        details: auditMeta,
        ipAddress,
        userAgent,
    }).catch(() => {});

    res.send(new ApiResponse(httpStatus.OK, {
        userId: updated._id,
        username: updated.username,
        tokenVersion: updated.tokenVersion,
    }, `Active sessions invalidated for ${updated.username}`));
});

/**
 * Global logout — invalidates active JWT sessions for all users in scope (or all users for superadmin).
 * Uses per-user tokenVersion increment — does NOT rotate JWT_SECRET.
 */
export const invalidateAllSessions = asyncHandler(async (req, res) => {
    const isSuperadmin = String(req.user?.roleName || '').toLowerCase() === 'superadmin';
    const filter = isSuperadmin
        ? {}
        : (req.companyId ? mongooseFilterUsersForCompany(req.companyId) : { roleName: { $ne: 'superadmin' } });

    const result = await User.updateMany(filter, { $inc: { tokenVersion: 1 } });

    const ipAddress = extractClientIp(req);
    const userAgent = extractUserAgent(req);
    const auditMeta = sanitizeSecurityAuditMeta({
        event: 'USER_ALL_SESSIONS_INVALIDATED',
        invalidatedByAdminId: String(req.user._id),
        invalidatedByUsername: req.user.username,
        modifiedCount: result.modifiedCount || 0,
        timestamp: new Date().toISOString(),
        requestId: req.headers?.['x-request-id'] || '',
        ipAddress,
        userAgent,
    });

    await UserActivityLog.create({
        userId: req.user._id,
        companyId: req.companyId || null,
        username: req.user.username,
        action: 'USER_ALL_SESSIONS_INVALIDATED',
        module: 'auth',
        description: `Global logout: invalidated active sessions for ${result.modifiedCount || 0} user(s)`,
        ipAddress,
        userAgent,
        meta: auditMeta,
    }).catch(() => {});

    await AuditLog.create({
        user: req.user._id,
        action: 'OTHER',
        module: 'UserManagement',
        description: `USER_ALL_SESSIONS_INVALIDATED: ${req.user.username} invalidated ${result.modifiedCount || 0} user(s)`,
        details: auditMeta,
        ipAddress,
        userAgent,
    }).catch(() => {});

    res.send(new ApiResponse(httpStatus.OK, {
        modifiedCount: result.modifiedCount || 0,
    }, 'All active sessions invalidated. Users must log in again.'));
});

export const deleteUser = asyncHandler(async (req, res) => {
    const existing = await User.findById(req.params.id);
    if (!existing) throw new ApiError(httpStatus.NOT_FOUND, 'User not found');
    if (String(existing.roleName || '').toLowerCase() === 'superadmin'
        && String(req.user?.roleName || '').toLowerCase() !== 'superadmin') {
        throw new ApiError(httpStatus.FORBIDDEN, 'Only Platform Admin can manage superadmin users');
    }
    await assertActingUserCanManageTargetUser(req.user, existing, req.companyId);
    if (req.companyId && existing.companyAccessConfigured === true) {
        const assigned = (existing.assignedCompanyIds || []).map(String);
        if (!assigned.includes(String(req.companyId)) && String(req.user?._id) !== String(existing._id)) {
            throw new ApiError(httpStatus.FORBIDDEN, 'User is not assigned to the active company');
        }
    }
    const user = await User.findByIdAndDelete(req.params.id);
    res.send(new ApiResponse(httpStatus.OK, null, 'User deleted successfully'));
});
