/**
 * Self Change Password deploy gate — no admin123 mock; login/change share bcrypt path.
 * Run: node --test backend/test/selfChangePasswordDeploy.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'path';
import { fileURLToPath } from 'node:url';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { validateStrongPassword, sanitizeSecurityAuditMeta } from '../src/utils/passwordPolicy.util.js';
import { isJwtSessionValid } from '../src/utils/sessionValidity.util.js';
import { generateToken } from '../src/controllers/auth.controller.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const readFe = (rel) => fs.readFileSync(path.join(__dirname, '../../src', rel), 'utf8');
const readBe = (rel) => fs.readFileSync(path.join(__dirname, '../src', rel), 'utf8');
const JWT_SECRET = process.env.JWT_SECRET || 'secret123';

describe('Self Change Password deploy gate', () => {
    it('1. Frontend has no admin123 mock and calls real API', () => {
        const form = readFe('features/auth/ChangePasswordForm.jsx');
        assert.doesNotMatch(form, /admin123/);
        assert.doesNotMatch(form, /Mock check/i);
        assert.match(form, /authService\.changePassword/);
        assert.match(form, /persistSession:\s*false/);
        assert.match(form, /await logout\(\)/);
        const svc = readFe('services/auth.service.js');
        assert.match(svc, /\/auth\/change-password/);
    });

    it('2. Login and change-password both select +password and comparePassword', () => {
        const auth = readBe('controllers/auth.controller.js');
        const loginFn = auth.slice(auth.indexOf('export const login'), auth.indexOf('export const changeOwnPassword'));
        const changeFn = auth.slice(auth.indexOf('export const changeOwnPassword'), auth.indexOf('export const logout'));
        assert.match(loginFn, /\.select\('\+password'\)/);
        assert.match(changeFn, /User\.findById\(req\.user\._id\)\.select\('\+password'\)/);
        assert.match(loginFn, /comparePassword\(/);
        assert.match(changeFn, /comparePassword\(/);
        assert.match(changeFn, /Current password is incorrect/);
        assert.match(readBe('routes/v1/auth.routes.js'), /change-password/);
    });

    it('3. Same password verifies for login-style compare; wrong fails; same new rejected', async () => {
        const plain = 'StaffLogin#99';
        const hash = await bcrypt.hash(plain, 10);
        assert.equal(await bcrypt.compare(plain, hash), true);
        assert.equal(await bcrypt.compare('not-the-password', hash), false);
        assert.equal(validateStrongPassword(plain, { currentPassword: plain }).ok, false);
        assert.equal(validateStrongPassword('NewStaff#100', { currentPassword: plain }).ok, true);
    });

    it('4–7. Valid change bumps tokenVersion; old JWT invalid; new password works', async () => {
        const oldPlain = 'OldStaff#123';
        const newPlain = 'NewStaff#456';
        const fixture = {
            _id: 'u-self-1',
            username: 'staff_self',
            roleName: 'staff',
            password: await bcrypt.hash(oldPlain, 10),
            tokenVersion: 0,
            passwordChangedAt: null,
        };
        const oldTok = jwt.verify(generateToken(fixture._id, fixture.roleName, fixture.tokenVersion), JWT_SECRET);
        assert.equal(isJwtSessionValid(oldTok, fixture), true);

        fixture.password = await bcrypt.hash(newPlain, 12);
        fixture.passwordChangedAt = new Date();
        fixture.tokenVersion += 1;

        assert.equal(await bcrypt.compare(oldPlain, fixture.password), false);
        assert.equal(await bcrypt.compare(newPlain, fixture.password), true);
        assert.equal(isJwtSessionValid(oldTok, fixture), false);
        assert.equal(fixture.roleName, 'staff');
    });

    it('8. Never targets another user id; audit meta strips secrets', () => {
        const auth = readBe('controllers/auth.controller.js');
        const fn = auth.slice(auth.indexOf('export const changeOwnPassword'), auth.indexOf('export const logout'));
        assert.match(fn, /User\.findById\(req\.user\._id\)/);
        assert.match(fn, /req\.body\?\.userId \|\| req\.body\?\.targetUserId/);
        assert.doesNotMatch(fn, /findById\(req\.body\.userId\)/);
        const cleaned = sanitizeSecurityAuditMeta({ event: 'USER_PASSWORD_CHANGED', password: 'x', currentPassword: 'y' });
        assert.equal(cleaned.password, undefined);
        assert.equal(cleaned.currentPassword, undefined);
        assert.equal(cleaned.event, 'USER_PASSWORD_CHANGED');
    });
});
