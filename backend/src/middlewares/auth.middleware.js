import jwt from 'jsonwebtoken';
import { User } from '../models/user.model.js';
import { ApiError } from '../utils/ApiError.js';
import { asyncHandler } from '../utils/asyncHandler.js';
import { isJwtSessionValid } from '../utils/salesHardening.util.js';
import { isAllowedDuringForcePasswordChange } from '../utils/passwordPolicy.util.js';

export const protect = asyncHandler(async (req, res, next) => {
    let token;

    if (
        req.headers.authorization &&
        req.headers.authorization.startsWith('Bearer')
    ) {
        try {
            token = req.headers.authorization.split(' ')[1];

            const decoded = jwt.verify(token, process.env.JWT_SECRET || 'secret123');

            req.user = await User.findById(decoded.id)
                .populate('role')
                .populate('department')
                .select('-password');

            if (!req.user) {
                throw new ApiError(401, 'Not authorized, user not found');
            }

            if (!req.user.isActive) {
                throw new ApiError(403, 'User account is deactivated');
            }

            if (!isJwtSessionValid(decoded, req.user)) {
                throw new ApiError(401, 'Session expired or invalidated. Please log in again.');
            }

            if (req.user.forcePasswordChange === true && !isAllowedDuringForcePasswordChange(req.originalUrl)) {
                const err = new ApiError(403, 'Password change required before accessing CRM. Please update your password.');
                err.code = 'FORCE_PASSWORD_CHANGE_REQUIRED';
                throw err;
            }

            next();
        } catch (error) {
            if (error instanceof ApiError) throw error;
            console.error(error);
            throw new ApiError(401, 'Not authorized, token failed');
        }
    }

    if (!token) {
        throw new ApiError(401, 'Not authorized, no token');
    }
});

export const authorize = (...roles) => {
    return (req, res, next) => {
        // Prefer denormalized roleName; populated Role.name may be "Admin" while enum is "admin"
        const raw = req.user.roleName || req.user.role?.name || '';
        const roleName = String(raw).trim().toLowerCase();
        const allowed = roles.map((r) => String(r).trim().toLowerCase());
        if (!allowed.includes(roleName)) {
            throw new ApiError(403, `User role ${raw || 'unknown'} is not authorized to access this route`);
        }
        next();
    };
};

import { checkUserPermission } from '../utils/permissionUtils.js';

export const checkPermission = (requiredPermission) => {
    return (req, res, next) => {
        if (checkUserPermission(req.user, requiredPermission)) {
            return next();
        }
        
        throw new ApiError(403, `Permission denied: ${requiredPermission} required`);
    };
};
