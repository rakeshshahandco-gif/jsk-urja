import bcrypt from 'bcryptjs';
import { User } from '../models/user.model.js';
import { AuditLog } from '../models/auditLog.model.js';
import { ApiError } from '../utils/ApiError.js';
import { asyncHandler } from '../utils/asyncHandler.js';
import { ApiResponse } from '../utils/ApiResponse.js';
import { syncPermissionsWithRegistry } from '../utils/permission.utils.js';
import { UserActivityLog } from '../models/userActivityLog.model.js';
import { extractClientIp, extractUserAgent } from '../utils/clientIp.util.js';
import { validateStrongPassword, sanitizeSecurityAuditMeta } from '../utils/passwordPolicy.util.js';
import jwt from 'jsonwebtoken';

// roleName + tokenVersion (tv) embedded in JWT for session invalidation after password change
export const generateToken = (id, roleName = '', tokenVersion = 0) => {
    return jwt.sign({ id, roleName, tv: Number(tokenVersion) || 0 }, process.env.JWT_SECRET || 'secret123', {
        expiresIn: '30d'
    });
};

export const logActivity = async ({ userId, companyId, username, action, module = 'auth', description = '', req }) => {
    try {
        await UserActivityLog.create({
            userId,
            companyId: companyId || null,
            username,
            action,
            module,
            description,
            ipAddress: extractClientIp(req),
            userAgent: extractUserAgent(req),
        });
    } catch (_) {
        // non-blocking — never crash main flow
    }
};

export const register = asyncHandler(async (req, res) => {
    const { name, username, email, password, role, permissions } = req.body;

    const userExists = await User.findOne({ $or: [{ email }, { username }] });

    if (userExists) {
        throw new ApiError(400, 'AUTH_CTRL: User already exists');
    }

    const user = await User.create({
        name,
        username,
        email,
        mobile: req.body.mobile,
        password,
        role: role || 'viewer',
        permissions: permissions || []
    });

    if (user) {
        res.status(201).json(
            new ApiResponse(201, {
                _id: user._id,
                name: user.name,
                username: user.username,
                email: user.email,
                role: user.role,
                permissions: user.permissions,
                token: generateToken(user._id)
            }, 'User registered successfully')
        );
    } else {
        throw new ApiError(400, 'Invalid user data');
    }
});

export const login = asyncHandler(async (req, res) => {
    const { username, password } = req.body;

    // Allow login with email or username
    const user = await User.findOne({
        $or: [{ email: username }, { username: username }]
    }).select('+password');

    if (!user) {
        throw new ApiError(401, 'Invalid credentials');
    }

    // Check if user is active
    if (!user.isActive) {
        throw new ApiError(403, 'Your account has been deactivated. Please contact admin.');
    }

    const isMatch = await user.comparePassword(password, user.password);

    if (!isMatch) {
        throw new ApiError(401, 'Invalid credentials');
    }

    const loginFilter = {
        $or: [{ email: username }, { username: username }],
    };

    // updateOne avoids user.save() which fails when restore left a broken/missing _id on the doc
    await User.updateOne(loginFilter, { $set: { lastLogin: new Date() } });

    let userId = user._id;
    if (!userId) {
        const raw = await User.collection.findOne(loginFilter, { projection: { _id: 1 } });
        userId = raw?._id;
    }
    if (!userId) {
        throw new ApiError(
            500,
            'User account has no valid id in the database after restore. Run repair: node scripts/repairRestoreFromZip.mjs "path-to-your-backup.zip"'
        );
    }

    const populatedUser = await User.findById(userId).populate('role', 'name');
    if (!populatedUser) {
        throw new ApiError(
            500,
            'Could not load user profile. Re-import the backup ZIP using repairRestoreFromZip.mjs'
        );
    }

    const finalUserData = populatedUser.toObject();
    delete finalUserData.password;
    
    // Sync permissions for the user
    const isFullAccess = finalUserData.roleName?.toLowerCase().includes('admin') || 
                        (populatedUser.role && populatedUser.role.isSystemRole);
                        
    if (finalUserData.role) {
        finalUserData.role.permissions = syncPermissionsWithRegistry(
            finalUserData.role.permissions || {}, 
            isFullAccess
        );
    }
    
    // Also sync user-level additionalPermissions
    finalUserData.additionalPermissions = syncPermissionsWithRegistry(
        finalUserData.additionalPermissions || {},
        false // Individual overrides shouldn't default to true even for admins
    );

    const roleName = finalUserData.roleName || finalUserData.role?.name || '';
    logActivity({ userId: user._id, username: user.username, action: 'login', description: 'User logged in', req });

    res.status(200).json(
        new ApiResponse(200, {
            ...finalUserData,
            token: generateToken(user._id, roleName, populatedUser.tokenVersion || 0)
        }, 'Login successful')
    );
});

export const getMe = asyncHandler(async (req, res) => {
    const user = await User.findById(req.user._id).populate('role', 'name');

    if (user) {
        const userData = user.toObject();
        // Ensure roleName is present in response
        userData.roleName = userData.roleName || user.role?.name || '';
        
        // Sync permissions
        const isFullAccess = userData.roleName?.toLowerCase().includes('admin') || 
                            (user.role && user.role.isSystemRole);
                            
        if (userData.role) {
            userData.role.permissions = syncPermissionsWithRegistry(
                userData.role.permissions || {}, 
                isFullAccess
            );
        }
        
        userData.additionalPermissions = syncPermissionsWithRegistry(
            userData.additionalPermissions || {},
            false
        );

        res.status(200).json(
            new ApiResponse(200, userData, 'User profile fetched successfully')
        );
    } else {
        throw new ApiError(404, 'User not found');
    }
});

export const updateNotificationSettings = asyncHandler(async (req, res) => {
    const user = await User.findById(req.user._id);
    if (!user) {
        throw new ApiError(404, 'User not found');
    }

    user.notificationPreferences = {
        ...user.notificationPreferences,
        ...req.body
    };

    await user.save({ validateBeforeSave: false });

    res.status(200).json(
        new ApiResponse(200, user.notificationPreferences, 'Notification preferences updated')
    );
});

/**
 * Authenticated user changes their own password (Profile → Change Password).
 * Reloads user with +password, bcrypt-verifies current password, saves new hash,
 * bumps tokenVersion / passwordChangedAt, issues fresh JWT. Frontend then logs out.
 */
export const changeOwnPassword = asyncHandler(async (req, res) => {
    const { currentPassword, newPassword, confirmPassword } = req.body || {};
    if (req.body?.userId || req.body?.targetUserId || req.params?.id) {
        throw new ApiError(403, 'You can only change your own password.');
    }

    if (typeof currentPassword !== 'string' || !currentPassword) {
        throw new ApiError(400, 'Current password is required.');
    }
    if (typeof newPassword !== 'string' || !newPassword) {
        throw new ApiError(400, 'New password is required.');
    }
    if (typeof confirmPassword !== 'string' || newPassword !== confirmPassword) {
        throw new ApiError(400, 'New password and confirm password do not match.');
    }

    const user = await User.findById(req.user._id).select('+password');
    if (!user) {
        throw new ApiError(404, 'User not found');
    }

    const isCurrentValid = await user.comparePassword(currentPassword, user.password);
    if (!isCurrentValid) {
        throw new ApiError(401, 'Current password is incorrect.');
    }

    const strength = validateStrongPassword(newPassword, {
        username: user.username,
        currentPassword,
    });
    if (!strength.ok) {
        throw new ApiError(400, strength.message);
    }

    const hashedPassword = await bcrypt.hash(newPassword, 12);
    const now = new Date();

    const updated = await User.findByIdAndUpdate(
        user._id,
        {
            $set: {
                password: hashedPassword,
                forcePasswordChange: false,
                passwordChangedAt: now,
            },
            $inc: { tokenVersion: 1 },
        },
        { new: true }
    ).populate('role', 'name');

    const ipAddress = extractClientIp(req);
    const userAgent = extractUserAgent(req);
    const auditMeta = sanitizeSecurityAuditMeta({
        event: 'USER_PASSWORD_CHANGED',
        targetUserId: String(user._id),
        targetUsername: user.username,
        timestamp: now.toISOString(),
        requestId: req.headers?.['x-request-id'] || '',
        ipAddress,
        userAgent,
    });

    await UserActivityLog.create({
        userId: user._id,
        companyId: req.companyId || null,
        username: user.username,
        action: 'USER_PASSWORD_CHANGED',
        module: 'auth',
        entityType: 'User',
        entityId: user._id,
        description: `User ${user.username} changed their password`,
        ipAddress,
        userAgent,
        meta: auditMeta,
    }).catch(() => {});

    await AuditLog.create({
        user: user._id,
        action: 'OTHER',
        module: 'Auth',
        resourceId: user._id,
        description: `USER_PASSWORD_CHANGED: ${user.username} updated password`,
        details: auditMeta,
        ipAddress,
        userAgent,
    }).catch(() => {});

    const userData = updated.toObject();
    delete userData.password;
    const roleName = userData.roleName || updated.role?.name || '';
    const isFullAccess = roleName.toLowerCase().includes('admin') || Boolean(updated.role?.isSystemRole);
    if (userData.role) {
        userData.role.permissions = syncPermissionsWithRegistry(userData.role.permissions || {}, isFullAccess);
    }
    userData.additionalPermissions = syncPermissionsWithRegistry(userData.additionalPermissions || {}, false);

    const freshToken = generateToken(updated._id, roleName, updated.tokenVersion || 0);

    res.status(200).json(
        new ApiResponse(
            200,
            { ...userData, token: freshToken },
            'Password updated successfully. Your session has been refreshed.'
        )
    );
});

export const logout = asyncHandler(async (req, res) => {
    logActivity({
        userId: req.user._id,
        companyId: req.companyId || null,
        username: req.user.username,
        action: 'logout',
        description: 'User logged out',
        req,
    });
    res.status(200).json(new ApiResponse(200, null, 'Logged out successfully'));
});
