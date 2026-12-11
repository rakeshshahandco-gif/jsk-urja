/**
 * Admin Password Reset & Session Security — Automated Test Suite (Tests 1–12).
 * Uses isolated in-memory fixture users and pure security modules; NEVER touches any real DB user.
 * Run: node --test backend/test/adminPasswordResetSecurity.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';

import {
    validateStrongPassword,
    sanitizeSecurityAuditMeta,
    isAllowedDuringForcePasswordChange,
} from '../src/utils/passwordPolicy.util.js';
import { isJwtSessionValid } from '../src/utils/salesHardening.util.js';
import { generateToken } from '../src/controllers/auth.controller.js';
import { authorize } from '../src/middlewares/auth.middleware.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const backendSrc = path.join(__dirname, '../src');
const frontendSrc = path.join(__dirname, '../../src');

const readBackend = (rel) => fs.readFileSync(path.join(backendSrc, rel), 'utf8');
const readFrontend = (rel) => fs.readFileSync(path.join(frontendSrc, rel), 'utf8');

const JWT_SECRET = process.env.JWT_SECRET || 'secret123';

describe('Admin Password Reset & Session Security (Tests 1–12)', () => {
    it('1. Staff cannot reset another user password (authorize middleware + route guard)', () => {
        const userRoutes = readBackend('routes/v1/user.routes.js');
        const adminGuardPos = userRoutes.indexOf("router.use(authorize('superadmin', 'admin'))");
        const resetPos = userRoutes.indexOf("router.post('/:id/reset-password'");
        const invPos = userRoutes.indexOf("router.post('/:id/invalidate-sessions'");
        const invAllPos = userRoutes.indexOf("router.post('/invalidate-all-sessions'");
        assert.ok(adminGuardPos > 0, 'admin authorize guard must exist');
        assert.ok(resetPos > adminGuardPos, 'reset-password must be protected by admin authorize');
        assert.ok(invPos > adminGuardPos, 'invalidate-sessions must be protected by admin authorize');
        assert.ok(invAllPos > adminGuardPos, 'invalidate-all-sessions must be protected by admin authorize');

        // Direct authorize middleware execution with a staff user must throw 403
        const guard = authorize('superadmin', 'admin');
        assert.throws(
            () => guard({ user: { roleName: 'staff', role: { name: 'Staff' } } }, {}, () => {}),
            (err) => err.statusCode === 403
        );
        // Admin passes
        let passed = false;
        guard({ user: { roleName: 'admin', role: { name: 'Admin' } } }, {}, () => { passed = true; });
        assert.equal(passed, true);
    });

    it('2–4. Admin password reset hashes temp password, rejects old password, accepts temp password', async () => {
        const oldPlain = 'OldPass@2025';
        const tempPlain = 'TempReset#987';
        const fixtureUser = {
            _id: 'fixture-target-1',
            username: 'fixture_staff',
            roleName: 'staff',
            password: await bcrypt.hash(oldPlain, 10),
            tokenVersion: 0,
            forcePasswordChange: false,
            passwordChangedAt: null,
        };

        assert.equal(validateStrongPassword('weak', { username: fixtureUser.username }).ok, false);
        assert.equal(validateStrongPassword(tempPlain, { username: fixtureUser.username }).ok, true);

        // Simulate resetUserPassword mutation
        const now = new Date();
        fixtureUser.password = await bcrypt.hash(tempPlain, 10);
        fixtureUser.passwordChangedAt = now;
        fixtureUser.forcePasswordChange = true;
        fixtureUser.tokenVersion += 1;

        // 3. Old password stops working
        assert.equal(await bcrypt.compare(oldPlain, fixtureUser.password), false);
        // 4. Temporary password works
        assert.equal(await bcrypt.compare(tempPlain, fixtureUser.password), true);

        // Verify controller requires admin password verification + bcrypt.hash
        const userCtrl = readBackend('controllers/user.controller.js');
        assert.match(userCtrl, /export const resetUserPassword/);
        assert.match(userCtrl, /actingAdmin\.comparePassword\(adminPassword/);
        assert.match(userCtrl, /bcrypt\.hash\(newPassword,\s*12\)/);
    });

    it('5–6. Existing JWT becomes invalid immediately while other users remain logged in', () => {
        const targetUser = { _id: 'fixture-u1', roleName: 'staff', tokenVersion: 0, passwordChangedAt: null };
        const otherUser = { _id: 'fixture-u2', roleName: 'staff', tokenVersion: 0, passwordChangedAt: null };

        const targetOldToken = jwt.verify(generateToken(targetUser._id, targetUser.roleName, 0), JWT_SECRET);
        const otherToken = jwt.verify(generateToken(otherUser._id, otherUser.roleName, 0), JWT_SECRET);

        assert.equal(isJwtSessionValid(targetOldToken, targetUser), true);
        assert.equal(isJwtSessionValid(otherToken, otherUser), true);

        // Reset target user only
        targetUser.tokenVersion += 1;
        targetUser.passwordChangedAt = new Date();

        // 5. Target's old JWT is rejected immediately
        assert.equal(isJwtSessionValid(targetOldToken, targetUser), false);
        // 6. Other user remains logged in
        assert.equal(isJwtSessionValid(otherToken, otherUser), true);
    });

    it('7. Force Logout invalidates only selected user sessions without changing password', async () => {
        const userA = { _id: 'uA', password: await bcrypt.hash('KeepMe#123', 10), tokenVersion: 2, passwordChangedAt: null };
        const userB = { _id: 'uB', password: await bcrypt.hash('Other#123', 10), tokenVersion: 1, passwordChangedAt: null };
        const tokA = jwt.verify(generateToken(userA._id, 'staff', userA.tokenVersion), JWT_SECRET);
        const tokB = jwt.verify(generateToken(userB._id, 'staff', userB.tokenVersion), JWT_SECRET);

        // Force logout userA only
        userA.tokenVersion += 1;

        assert.equal(isJwtSessionValid(tokA, userA), false);
        assert.equal(isJwtSessionValid(tokB, userB), true);
        assert.equal(await bcrypt.compare('KeepMe#123', userA.password), true);

        const userCtrl = readBackend('controllers/user.controller.js');
        const invStart = userCtrl.indexOf('export const invalidateUserSessions');
        const invEnd = userCtrl.indexOf('export const invalidateAllSessions');
        const invFn = userCtrl.slice(invStart, invEnd);
        assert.match(invFn, /\$inc:\s*\{\s*tokenVersion:\s*1\s*\}/);
        assert.doesNotMatch(invFn, /password\s*:/);
        assert.match(invFn, /USER_SESSIONS_INVALIDATED/);
    });

    it('8. Forced-password-change user cannot enter CRM APIs or UI routes', () => {
        // Backend allowlist allows ONLY auth/me, auth/logout, auth/change-password
        assert.equal(isAllowedDuringForcePasswordChange('/api/v1/auth/me'), true);
        assert.equal(isAllowedDuringForcePasswordChange('/api/v1/auth/logout'), true);
        assert.equal(isAllowedDuringForcePasswordChange('/api/v1/auth/change-password'), true);
        assert.equal(isAllowedDuringForcePasswordChange('/api/v1/sales-invoices'), false);
        assert.equal(isAllowedDuringForcePasswordChange('/api/v1/sales-orders'), false);
        assert.equal(isAllowedDuringForcePasswordChange('/api/v1/customers'), false);
        assert.equal(isAllowedDuringForcePasswordChange('/api/v1/users'), false);

        const authMw = readBackend('middlewares/auth.middleware.js');
        assert.match(authMw, /req\.user\.forcePasswordChange === true && !isAllowedDuringForcePasswordChange/);
        assert.match(authMw, /FORCE_PASSWORD_CHANGE_REQUIRED/);

        // Frontend ProtectedRoute redirects strictly to /change-password BEFORE superadmin bypass
        const protectedRoute = readFrontend('components/auth/ProtectedRoute.jsx');
        const gatePos = protectedRoute.indexOf('user?.forcePasswordChange === true && !allowForcePasswordChange');
        const bypassPos = protectedRoute.indexOf("userRole === 'superadmin'");
        assert.ok(gatePos > 0 && gatePos < bypassPos, 'forcePasswordChange gate must run before superadmin bypass');
        assert.match(protectedRoute, /Navigate to="\/change-password"/);
    });

    it('9–10. User sets private new password, old temp password stops working, fresh JWT works', async () => {
        const tempPlain = 'TempReset#987';
        const privatePlain = 'MyPrivate!456';
        const user = {
            _id: 'fixture-u9',
            username: 'fixture_emp',
            roleName: 'staff',
            password: await bcrypt.hash(tempPlain, 10),
            forcePasswordChange: true,
            tokenVersion: 1,
            passwordChangedAt: new Date(Date.now() - 5000),
        };
        const tempToken = jwt.verify(generateToken(user._id, user.roleName, user.tokenVersion), JWT_SECRET);

        // Cannot reuse temporary password
        assert.equal(
            validateStrongPassword(tempPlain, { username: user.username, currentPassword: tempPlain }).ok,
            false
        );
        // Valid strong private password
        assert.equal(
            validateStrongPassword(privatePlain, { username: user.username, currentPassword: tempPlain }).ok,
            true
        );

        // Simulate changeOwnPassword
        user.password = await bcrypt.hash(privatePlain, 10);
        user.forcePasswordChange = false;
        user.passwordChangedAt = new Date(Date.now() - 1000);
        user.tokenVersion += 1;
        const freshToken = jwt.verify(generateToken(user._id, user.roleName, user.tokenVersion), JWT_SECRET);

        // 9. New private password works + fresh token is valid + forcePasswordChange cleared
        assert.equal(await bcrypt.compare(privatePlain, user.password), true);
        assert.equal(user.forcePasswordChange, false);
        assert.equal(isJwtSessionValid(freshToken, user), true);
        // 10. Old temporary password and old temp session stop working
        assert.equal(await bcrypt.compare(tempPlain, user.password), false);
        assert.equal(isJwtSessionValid(tempToken, user), false);

        const authCtrl = readBackend('controllers/auth.controller.js');
        assert.match(authCtrl, /export const changeOwnPassword/);
        assert.match(authCtrl, /forcePasswordChange:\s*false/);
        assert.match(authCtrl, /\$inc:\s*\{\s*tokenVersion:\s*1\s*\}/);
    });

    it('11. Audit metadata contains NO plain-text password or secret fields', () => {
        const cleaned = sanitizeSecurityAuditMeta({
            event: 'USER_PASSWORD_RESET',
            targetUserId: 'u1',
            targetUsername: 'fixture_staff',
            resetByAdminId: 'admin1',
            password: 'LEAK',
            newPassword: 'LEAK',
            confirmPassword: 'LEAK',
            temporaryPassword: 'LEAK',
            adminPassword: 'LEAK',
            token: 'LEAK',
            nested: { currentPassword: 'LEAK', ipAddress: '103.1.2.3' },
        });
        const serialized = JSON.stringify(cleaned);
        assert.doesNotMatch(serialized, /LEAK/);
        assert.equal(cleaned.targetUsername, 'fixture_staff');
        assert.equal(cleaned.nested.ipAddress, '103.1.2.3');

        const userCtrl = readBackend('controllers/user.controller.js');
        const resetStart = userCtrl.indexOf('export const resetUserPassword');
        const resetEnd = userCtrl.indexOf('export const invalidateUserSessions');
        const resetFn = userCtrl.slice(resetStart, resetEnd);
        assert.match(resetFn, /USER_PASSWORD_RESET/);
        assert.match(resetFn, /sanitizeSecurityAuditMeta/);
        assert.doesNotMatch(resetFn, /description:.*newPassword/);
    });

    it('12. Reset password NEVER modifies role, permissions, or company access', () => {
        const userCtrl = readBackend('controllers/user.controller.js');
        const resetStart = userCtrl.indexOf('export const resetUserPassword');
        const resetEnd = userCtrl.indexOf('export const invalidateUserSessions');
        const resetFn = userCtrl.slice(resetStart, resetEnd);

        // Extract the exact $set block passed to findByIdAndUpdate
        const setMatch = resetFn.match(/\$set:\s*\{([\s\S]*?)\}/);
        assert.ok(setMatch, 'resetUserPassword must use explicit $set');
        const setBlock = setMatch[1];
        assert.match(setBlock, /password:\s*hashedPassword/);
        assert.match(setBlock, /passwordChangedAt:\s*now/);
        assert.match(setBlock, /forcePasswordChange:\s*shouldForceChange/);
        assert.doesNotMatch(setBlock, /role|permission|company|financialYear|dataScope|isActive/i);

        // Frontend modal includes all required UI controls & never displays existing password
        const modal = readFrontend('features/users/components/ResetPasswordModal.jsx');
        assert.match(modal, /RESET PASSWORD & LOG OUT ALL SESSIONS/);
        assert.match(modal, /Force user to change password at next login/);
        assert.match(modal, /New Temporary Password/);
        assert.match(modal, /Confirm Temporary Password/);
        assert.doesNotMatch(modal, /targetUser\.password/);
    });
});
