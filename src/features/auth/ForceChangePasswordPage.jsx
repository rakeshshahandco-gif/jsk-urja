import React, { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Eye, EyeOff, KeyRound, LogOut, ShieldCheck } from 'lucide-react';
import { toast } from 'react-hot-toast';
import { useAuth } from '@/hooks/useAuth';
import { authService } from '@/services/auth.service';

const validateNewPwd = (pwd, currentPwd, username = '') => {
    if (!pwd) return 'New password is required.';
    if (pwd.trim() !== pwd) return 'Password cannot start or end with spaces.';
    if (pwd.length < 8) return 'Minimum 8 characters required.';
    if (!/[A-Z]/.test(pwd)) return 'Include at least one uppercase letter (A-Z).';
    if (!/[a-z]/.test(pwd)) return 'Include at least one lowercase letter (a-z).';
    if (!/[0-9]/.test(pwd)) return 'Include at least one number (0-9).';
    if (username && pwd.toLowerCase() === String(username).toLowerCase()) {
        return 'New password cannot be the same as your username.';
    }
    if (currentPwd && pwd === currentPwd) {
        return 'New password must be different from your temporary password.';
    }
    return '';
};

export const ForceChangePasswordPage = () => {
    const navigate = useNavigate();
    const { user, logout, completeForcePasswordChange } = useAuth();

    const [currentPassword, setCurrentPassword] = useState('');
    const [newPassword, setNewPassword] = useState('');
    const [confirmPassword, setConfirmPassword] = useState('');
    const [showCur, setShowCur] = useState(false);
    const [showNew, setShowNew] = useState(false);
    const [showConf, setShowConf] = useState(false);
    const [submitting, setSubmitting] = useState(false);
    const [error, setError] = useState('');

    const strengthError = newPassword ? validateNewPwd(newPassword, currentPassword, user?.username) : '';
    const mismatchError = confirmPassword && newPassword !== confirmPassword ? 'Passwords do not match.' : '';

    const canSubmit =
        !submitting &&
        Boolean(currentPassword) &&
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
            const res = await authService.changePassword({
                currentPassword,
                newPassword,
                confirmPassword,
            });
            if (res?.success && res?.data) {
                const { token: freshToken, ...updatedUser } = res.data;
                completeForcePasswordChange(updatedUser, freshToken);
                toast.success('Password updated successfully!');
                navigate('/', { replace: true });
            } else {
                setError(res?.message || 'Unable to update password.');
            }
        } catch (err) {
            setError(err?.response?.data?.message || err?.message || 'Unable to update password.');
        } finally {
            setSubmitting(false);
        }
    };

    const handleSignOut = async () => {
        await logout();
        navigate('/login', { replace: true });
    };

    const inputWrap = { position: 'relative', display: 'flex', alignItems: 'center' };
    const inputStyle = {
        width: '100%',
        padding: '10px 40px 10px 12px',
        border: '1px solid #cbd5e1',
        borderRadius: 8,
        fontSize: 14,
        color: '#0f172a',
        boxSizing: 'border-box',
    };
    const eyeBtn = {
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
            style={{
                minHeight: '100vh',
                background: 'linear-gradient(135deg, #f8fafc 0%, #e2e8f0 100%)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                padding: 20,
                fontFamily: "'Inter', sans-serif",
            }}
        >
            <div
                style={{
                    width: '100%',
                    maxWidth: 460,
                    background: '#fff',
                    borderRadius: 14,
                    boxShadow: '0 20px 50px rgba(15,23,42,0.14)',
                    border: '1px solid #e2e8f0',
                    borderTop: '5px solid #0d9488',
                    overflow: 'hidden',
                }}
            >
                <div style={{ padding: '20px 24px', borderBottom: '1px solid #e2e8f0', background: '#f8fafc' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                        <KeyRound size={22} color="#0d9488" />
                        <div>
                            <h1 style={{ margin: 0, fontSize: 18, fontWeight: 800, color: '#0f172a' }}>
                                Set Your New Private Password
                            </h1>
                            <p style={{ margin: '2px 0 0', fontSize: 12.5, color: '#64748b' }}>
                                Signed in as <strong>{user?.name}</strong> ({user?.username})
                            </p>
                        </div>
                    </div>
                </div>

                <form onSubmit={handleSubmit} style={{ padding: '20px 24px' }}>
                    <div
                        style={{
                            background: '#fff7ed',
                            border: '1px solid #fdba74',
                            color: '#9a3412',
                            borderRadius: 8,
                            padding: '10px 12px',
                            fontSize: 12.5,
                            marginBottom: 16,
                            lineHeight: 1.45,
                        }}
                    >
                        Your password was reset by an Administrator. You must set a private password before accessing the CRM.
                    </div>

                    {error && (
                        <div
                            style={{
                                background: '#fef2f2',
                                border: '1px solid #fca5a5',
                                color: '#b91c1c',
                                borderRadius: 8,
                                padding: '10px 12px',
                                fontSize: 12.5,
                                fontWeight: 600,
                                marginBottom: 14,
                            }}
                        >
                            {error}
                        </div>
                    )}

                    <div style={{ display: 'grid', gap: 14 }}>
                        <div>
                            <label style={{ display: 'block', fontSize: 13, fontWeight: 700, color: '#334155', marginBottom: 5 }}>
                                Current Temporary Password *
                            </label>
                            <div style={inputWrap}>
                                <input
                                    type={showCur ? 'text' : 'password'}
                                    value={currentPassword}
                                    onChange={(e) => setCurrentPassword(e.target.value)}
                                    placeholder="Enter the temporary password given by Admin"
                                    autoComplete="current-password"
                                    style={inputStyle}
                                    disabled={submitting}
                                />
                                <button type="button" style={eyeBtn} onClick={() => setShowCur((v) => !v)} tabIndex={-1}>
                                    {showCur ? <EyeOff size={16} /> : <Eye size={16} />}
                                </button>
                            </div>
                        </div>

                        <div>
                            <label style={{ display: 'block', fontSize: 13, fontWeight: 700, color: '#334155', marginBottom: 5 }}>
                                New Private Password *
                            </label>
                            <div style={inputWrap}>
                                <input
                                    type={showNew ? 'text' : 'password'}
                                    value={newPassword}
                                    onChange={(e) => setNewPassword(e.target.value)}
                                    placeholder="Min 8 chars, uppercase, lowercase & number"
                                    autoComplete="new-password"
                                    style={inputStyle}
                                    disabled={submitting}
                                />
                                <button type="button" style={eyeBtn} onClick={() => setShowNew((v) => !v)} tabIndex={-1}>
                                    {showNew ? <EyeOff size={16} /> : <Eye size={16} />}
                                </button>
                            </div>
                            {strengthError && (
                                <div style={{ fontSize: 11.5, color: '#dc2626', marginTop: 4 }}>{strengthError}</div>
                            )}
                        </div>

                        <div>
                            <label style={{ display: 'block', fontSize: 13, fontWeight: 700, color: '#334155', marginBottom: 5 }}>
                                Confirm New Password *
                            </label>
                            <div style={inputWrap}>
                                <input
                                    type={showConf ? 'text' : 'password'}
                                    value={confirmPassword}
                                    onChange={(e) => setConfirmPassword(e.target.value)}
                                    placeholder="Re-enter your new private password"
                                    autoComplete="new-password"
                                    style={inputStyle}
                                    disabled={submitting}
                                />
                                <button type="button" style={eyeBtn} onClick={() => setShowConf((v) => !v)} tabIndex={-1}>
                                    {showConf ? <EyeOff size={16} /> : <Eye size={16} />}
                                </button>
                            </div>
                            {mismatchError && (
                                <div style={{ fontSize: 11.5, color: '#dc2626', marginTop: 4 }}>{mismatchError}</div>
                            )}
                        </div>
                    </div>

                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: 22, gap: 10 }}>
                        <button
                            type="button"
                            onClick={handleSignOut}
                            disabled={submitting}
                            style={{
                                display: 'inline-flex',
                                alignItems: 'center',
                                gap: 6,
                                padding: '9px 14px',
                                borderRadius: 8,
                                border: '1px solid #cbd5e1',
                                background: '#fff',
                                color: '#475569',
                                fontWeight: 600,
                                fontSize: 13,
                                cursor: 'pointer',
                            }}
                        >
                            <LogOut size={15} /> Sign Out
                        </button>
                        <button
                            type="submit"
                            disabled={!canSubmit}
                            style={{
                                display: 'inline-flex',
                                alignItems: 'center',
                                gap: 7,
                                padding: '10px 18px',
                                borderRadius: 8,
                                border: 'none',
                                background: !canSubmit ? '#94a3b8' : '#0d9488',
                                color: '#fff',
                                fontWeight: 800,
                                fontSize: 13.5,
                                cursor: !canSubmit ? 'not-allowed' : 'pointer',
                            }}
                        >
                            <ShieldCheck size={16} />
                            {submitting ? 'Updating...' : 'Update Password & Continue'}
                        </button>
                    </div>
                </form>
            </div>
        </div>
    );
};
