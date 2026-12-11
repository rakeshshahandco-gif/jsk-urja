import React, { useState } from 'react';
import { Eye, EyeOff, KeyRound, ShieldAlert } from 'lucide-react';
import { toast } from 'react-hot-toast';
import { userService } from '@/services/user.service';

const validatePasswordClient = (pwd, username = '') => {
    if (!pwd) return 'Temporary password is required.';
    if (pwd.trim() !== pwd) return 'Password cannot start or end with spaces.';
    if (pwd.length < 8) return 'Password must be at least 8 characters.';
    if (!/[A-Z]/.test(pwd)) return 'Must include at least one uppercase letter (A-Z).';
    if (!/[a-z]/.test(pwd)) return 'Must include at least one lowercase letter (a-z).';
    if (!/[0-9]/.test(pwd)) return 'Must include at least one number (0-9).';
    if (username && pwd.toLowerCase() === String(username).toLowerCase()) {
        return 'Password cannot be the same as the username.';
    }
    return '';
};

export const ResetPasswordModal = ({ targetUser, onClose, onSuccess }) => {
    const [adminPassword, setAdminPassword] = useState('');
    const [newPassword, setNewPassword] = useState('');
    const [confirmPassword, setConfirmPassword] = useState('');
    const [forcePasswordChange, setForcePasswordChange] = useState(true);
    const [showAdminPwd, setShowAdminPwd] = useState(false);
    const [showNewPwd, setShowNewPwd] = useState(false);
    const [showConfirmPwd, setShowConfirmPwd] = useState(false);
    const [submitting, setSubmitting] = useState(false);
    const [error, setError] = useState('');

    if (!targetUser) return null;

    const strengthError = newPassword ? validatePasswordClient(newPassword, targetUser.username) : '';
    const mismatchError = confirmPassword && newPassword !== confirmPassword ? 'Passwords do not match.' : '';

    const canSubmit =
        !submitting &&
        Boolean(adminPassword) &&
        Boolean(newPassword) &&
        Boolean(confirmPassword) &&
        !strengthError &&
        !mismatchError;

    const handleSubmit = async (e) => {
        e.preventDefault();
        if (!canSubmit) return;
        setError('');
        setSubmitting(true);
        try {
            const res = await userService.resetUserPassword(targetUser._id, {
                adminPassword,
                newPassword,
                confirmPassword,
                forcePasswordChange,
            });
            if (res?.success) {
                toast.success(res.message || `Password reset & sessions logged out for ${targetUser.username}`);
                onSuccess?.(res.data);
                onClose?.();
            } else {
                setError(res?.message || 'Failed to reset password.');
            }
        } catch (err) {
            const msg = err?.response?.data?.message || err?.message || 'Failed to reset password.';
            setError(msg);
        } finally {
            setSubmitting(false);
        }
    };

    const inputWrapStyle = { position: 'relative', display: 'flex', alignItems: 'center' };
    const inputStyle = {
        width: '100%',
        padding: '9px 38px 9px 12px',
        border: '1px solid #cbd5e1',
        borderRadius: 8,
        fontSize: 13.5,
        color: '#0f172a',
        boxSizing: 'border-box',
    };
    const eyeBtnStyle = {
        position: 'absolute',
        right: 8,
        border: 'none',
        background: 'transparent',
        color: '#64748b',
        cursor: 'pointer',
        padding: 4,
        display: 'flex',
        alignItems: 'center',
    };

    return (
        <div
            role="presentation"
            onClick={() => !submitting && onClose?.()}
            style={{
                position: 'fixed',
                inset: 0,
                background: 'rgba(15, 23, 42, 0.58)',
                zIndex: 10050,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                padding: 16,
            }}
        >
            <div
                role="dialog"
                aria-modal="true"
                aria-labelledby="reset-password-modal-title"
                onClick={(e) => e.stopPropagation()}
                style={{
                    background: '#fff',
                    borderRadius: 12,
                    width: '100%',
                    maxWidth: 480,
                    boxShadow: '0 24px 60px rgba(0,0,0,0.28)',
                    border: '1px solid #cbd5e1',
                    borderTop: '4px solid #dc2626',
                    overflow: 'hidden',
                }}
            >
                <div
                    style={{
                        padding: '15px 20px',
                        borderBottom: '1px solid #e2e8f0',
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                        background: '#f8fafc',
                    }}
                >
                    <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                        <KeyRound size={20} color="#dc2626" />
                        <div>
                            <h3 id="reset-password-modal-title" style={{ margin: 0, fontSize: 16, fontWeight: 800, color: '#0f172a' }}>
                                Admin Password Reset
                            </h3>
                            <div style={{ fontSize: 12, color: '#64748b' }}>
                                Internal CRM reset — logs out all active sessions immediately
                            </div>
                        </div>
                    </div>
                    <button
                        type="button"
                        disabled={submitting}
                        onClick={() => !submitting && onClose?.()}
                        aria-label="Close"
                        style={{ border: 'none', background: 'transparent', fontSize: 22, color: '#64748b', cursor: 'pointer' }}
                    >
                        ×
                    </button>
                </div>

                <form onSubmit={handleSubmit} style={{ padding: '18px 20px' }}>
                    <div
                        style={{
                            background: '#f8fafc',
                            border: '1px solid #e2e8f0',
                            borderRadius: 8,
                            padding: '10px 14px',
                            marginBottom: 14,
                            fontSize: 13,
                            display: 'grid',
                            gap: 4,
                        }}
                    >
                        <div>
                            <span style={{ color: '#64748b' }}>Name: </span>
                            <strong style={{ color: '#0f172a' }}>{targetUser.name}</strong>
                        </div>
                        <div>
                            <span style={{ color: '#64748b' }}>Username: </span>
                            <strong style={{ color: '#2563eb' }}>{targetUser.username}</strong>
                        </div>
                    </div>

                    {error && (
                        <div
                            style={{
                                background: '#fef2f2',
                                border: '1px solid #fca5a5',
                                color: '#b91c1c',
                                borderRadius: 8,
                                padding: '9px 12px',
                                fontSize: 12.5,
                                fontWeight: 600,
                                marginBottom: 12,
                                display: 'flex',
                                alignItems: 'center',
                                gap: 8,
                            }}
                        >
                            <ShieldAlert size={16} />
                            <span>{error}</span>
                        </div>
                    )}

                    <div style={{ display: 'grid', gap: 12 }}>
                        <div>
                            <label style={{ display: 'block', fontSize: 12.5, fontWeight: 700, color: '#334155', marginBottom: 5 }}>
                                Your Admin Password (Required to authorize) *
                            </label>
                            <div style={inputWrapStyle}>
                                <input
                                    type={showAdminPwd ? 'text' : 'password'}
                                    value={adminPassword}
                                    onChange={(e) => setAdminPassword(e.target.value)}
                                    placeholder="Enter your own Admin password"
                                    autoComplete="current-password"
                                    style={inputStyle}
                                    disabled={submitting}
                                />
                                <button type="button" style={eyeBtnStyle} onClick={() => setShowAdminPwd((v) => !v)} tabIndex={-1}>
                                    {showAdminPwd ? <EyeOff size={16} /> : <Eye size={16} />}
                                </button>
                            </div>
                        </div>

                        <div>
                            <label style={{ display: 'block', fontSize: 12.5, fontWeight: 700, color: '#334155', marginBottom: 5 }}>
                                New Temporary Password *
                            </label>
                            <div style={inputWrapStyle}>
                                <input
                                    type={showNewPwd ? 'text' : 'password'}
                                    value={newPassword}
                                    onChange={(e) => setNewPassword(e.target.value)}
                                    placeholder="Min 8 chars, uppercase, lowercase & number"
                                    autoComplete="new-password"
                                    style={inputStyle}
                                    disabled={submitting}
                                />
                                <button type="button" style={eyeBtnStyle} onClick={() => setShowNewPwd((v) => !v)} tabIndex={-1}>
                                    {showNewPwd ? <EyeOff size={16} /> : <Eye size={16} />}
                                </button>
                            </div>
                            {strengthError && (
                                <div style={{ fontSize: 11.5, color: '#dc2626', marginTop: 4 }}>{strengthError}</div>
                            )}
                        </div>

                        <div>
                            <label style={{ display: 'block', fontSize: 12.5, fontWeight: 700, color: '#334155', marginBottom: 5 }}>
                                Confirm Temporary Password *
                            </label>
                            <div style={inputWrapStyle}>
                                <input
                                    type={showConfirmPwd ? 'text' : 'password'}
                                    value={confirmPassword}
                                    onChange={(e) => setConfirmPassword(e.target.value)}
                                    placeholder="Re-enter temporary password"
                                    autoComplete="new-password"
                                    style={inputStyle}
                                    disabled={submitting}
                                />
                                <button type="button" style={eyeBtnStyle} onClick={() => setShowConfirmPwd((v) => !v)} tabIndex={-1}>
                                    {showConfirmPwd ? <EyeOff size={16} /> : <Eye size={16} />}
                                </button>
                            </div>
                            {mismatchError && (
                                <div style={{ fontSize: 11.5, color: '#dc2626', marginTop: 4 }}>{mismatchError}</div>
                            )}
                        </div>

                        <label
                            style={{
                                display: 'flex',
                                alignItems: 'center',
                                gap: 9,
                                padding: '9px 11px',
                                borderRadius: 8,
                                background: '#fff7ed',
                                border: '1px solid #fdba74',
                                fontSize: 12.5,
                                fontWeight: 600,
                                color: '#7c2d12',
                                cursor: 'pointer',
                                userSelect: 'none',
                            }}
                        >
                            <input
                                type="checkbox"
                                checked={forcePasswordChange}
                                onChange={(e) => setForcePasswordChange(e.target.checked)}
                                disabled={submitting}
                                style={{ width: 16, height: 16 }}
                            />
                            <span>Force user to change password at next login</span>
                        </label>
                    </div>

                    <div
                        style={{
                            display: 'flex',
                            justifyContent: 'flex-end',
                            gap: 10,
                            marginTop: 18,
                            paddingTop: 14,
                            borderTop: '1px solid #e2e8f0',
                        }}
                    >
                        <button
                            type="button"
                            disabled={submitting}
                            onClick={() => !submitting && onClose?.()}
                            style={{
                                padding: '9px 16px',
                                borderRadius: 8,
                                border: '1px solid #cbd5e1',
                                background: '#fff',
                                color: '#334155',
                                fontWeight: 700,
                                fontSize: 13,
                                cursor: submitting ? 'not-allowed' : 'pointer',
                            }}
                        >
                            Cancel
                        </button>
                        <button
                            type="submit"
                            disabled={!canSubmit}
                            style={{
                                padding: '9px 16px',
                                borderRadius: 8,
                                border: 'none',
                                background: !canSubmit ? '#94a3b8' : '#dc2626',
                                color: '#fff',
                                fontWeight: 800,
                                fontSize: 12.5,
                                cursor: !canSubmit ? 'not-allowed' : 'pointer',
                            }}
                        >
                            {submitting ? 'Resetting...' : 'RESET PASSWORD & LOG OUT ALL SESSIONS'}
                        </button>
                    </div>
                </form>
            </div>
        </div>
    );
};
