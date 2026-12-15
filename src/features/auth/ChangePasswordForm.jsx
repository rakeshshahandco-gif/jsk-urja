import React, { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useForm } from 'react-hook-form';
import { toast } from 'react-hot-toast';
import { Button, Input } from '@/components/ui';
import { useAuth } from '@/hooks/useAuth';
import { authService } from '@/services/auth.service';
import { Lock, Eye, EyeOff, CheckCircle, XCircle } from 'lucide-react';
import styles from './ChangePasswordForm.module.scss';

/**
 * Voluntary self-service Change Password (Profile menu).
 * Distinct from Admin Reset Password and from ForceChangePasswordPage.
 * On success: invalidate sessions via backend tokenVersion bump, then logout → /login.
 */
export const ChangePasswordForm = ({ closeModal }) => {
    const navigate = useNavigate();
    const { user, logout } = useAuth();
    const { register, handleSubmit, watch, formState: { errors } } = useForm();
    const [showPasswords, setShowPasswords] = useState({
        current: false,
        new: false,
        confirm: false,
    });
    const [error, setError] = useState('');
    const [loading, setLoading] = useState(false);

    const newPassword = watch('newPassword', '');
    const confirmPassword = watch('confirmPassword', '');
    const currentPassword = watch('currentPassword', '');

    // Align with backend validateStrongPassword (passwordPolicy.util.js)
    const passwordValidation = {
        minLength: newPassword.length >= 8,
        hasUpper: /[A-Z]/.test(newPassword),
        hasLower: /[a-z]/.test(newPassword),
        hasNumber: /\d/.test(newPassword),
        differentFromCurrent: Boolean(newPassword) && newPassword !== currentPassword,
        matches: Boolean(newPassword) && newPassword === confirmPassword,
    };

    const isPasswordValid = Object.values(passwordValidation).every(Boolean);

    const togglePasswordVisibility = (field) => {
        setShowPasswords((prev) => ({ ...prev, [field]: !prev[field] }));
    };

    const onSubmit = async (data) => {
        setError('');
        setLoading(true);
        try {
            const res = await authService.changePassword({
                currentPassword: data.currentPassword,
                newPassword: data.newPassword,
                confirmPassword: data.confirmPassword,
                persistSession: false,
            });
            if (!res?.success) {
                setError(res?.message || 'Unable to change password.');
                setLoading(false);
                return;
            }

            closeModal?.();
            toast.success('Password changed successfully. Please sign in again with your new password.', {
                duration: 6000,
            });
            await logout();
            navigate('/login', { replace: true });
        } catch (err) {
            setError(err?.response?.data?.message || err?.message || 'Unable to change password.');
            setLoading(false);
        }
    };

    return (
        <div className={styles.container}>
            <form onSubmit={handleSubmit(onSubmit)} className={styles.form}>
                <p style={{ margin: '0 0 12px', fontSize: 12.5, color: '#64748b', lineHeight: 1.45 }}>
                    Signed in as <strong>{user?.name || user?.username}</strong>. After changing your password you will be signed out and must log in again.
                </p>

                {error && (
                    <div className={styles.errorBanner}>
                        <XCircle size={18} />
                        <span>{error}</span>
                    </div>
                )}

                <div className={styles.inputGroup}>
                    <Input
                        label="Current Password"
                        type={showPasswords.current ? 'text' : 'password'}
                        autoComplete="current-password"
                        {...register('currentPassword', { required: 'Current password is required' })}
                        error={errors.currentPassword}
                        startIcon={<Lock size={18} />}
                        endIcon={
                            <button
                                type="button"
                                onClick={() => togglePasswordVisibility('current')}
                                className={styles.toggleButton}
                            >
                                {showPasswords.current ? <EyeOff size={18} /> : <Eye size={18} />}
                            </button>
                        }
                        required
                    />
                </div>

                <div className={styles.inputGroup}>
                    <Input
                        label="New Password"
                        type={showPasswords.new ? 'text' : 'password'}
                        autoComplete="new-password"
                        {...register('newPassword', { required: 'New password is required' })}
                        error={errors.newPassword}
                        startIcon={<Lock size={18} />}
                        endIcon={
                            <button
                                type="button"
                                onClick={() => togglePasswordVisibility('new')}
                                className={styles.toggleButton}
                            >
                                {showPasswords.new ? <EyeOff size={18} /> : <Eye size={18} />}
                            </button>
                        }
                        required
                    />
                </div>

                <div className={styles.inputGroup}>
                    <Input
                        label="Confirm New Password"
                        type={showPasswords.confirm ? 'text' : 'password'}
                        autoComplete="new-password"
                        {...register('confirmPassword', { required: 'Please confirm password' })}
                        error={errors.confirmPassword}
                        startIcon={<Lock size={18} />}
                        endIcon={
                            <button
                                type="button"
                                onClick={() => togglePasswordVisibility('confirm')}
                                className={styles.toggleButton}
                            >
                                {showPasswords.confirm ? <EyeOff size={18} /> : <Eye size={18} />}
                            </button>
                        }
                        required
                    />
                </div>

                {newPassword && (
                    <div className={styles.requirements}>
                        <p className={styles.requirementsTitle}>Password Requirements:</p>
                        <div className={styles.requirement}>
                            {passwordValidation.minLength ? (
                                <CheckCircle size={16} className={styles.valid} />
                            ) : (
                                <XCircle size={16} className={styles.invalid} />
                            )}
                            <span>At least 8 characters</span>
                        </div>
                        <div className={styles.requirement}>
                            {passwordValidation.hasUpper ? (
                                <CheckCircle size={16} className={styles.valid} />
                            ) : (
                                <XCircle size={16} className={styles.invalid} />
                            )}
                            <span>At least 1 uppercase letter</span>
                        </div>
                        <div className={styles.requirement}>
                            {passwordValidation.hasLower ? (
                                <CheckCircle size={16} className={styles.valid} />
                            ) : (
                                <XCircle size={16} className={styles.invalid} />
                            )}
                            <span>At least 1 lowercase letter</span>
                        </div>
                        <div className={styles.requirement}>
                            {passwordValidation.hasNumber ? (
                                <CheckCircle size={16} className={styles.valid} />
                            ) : (
                                <XCircle size={16} className={styles.invalid} />
                            )}
                            <span>At least 1 number</span>
                        </div>
                        <div className={styles.requirement}>
                            {passwordValidation.differentFromCurrent ? (
                                <CheckCircle size={16} className={styles.valid} />
                            ) : (
                                <XCircle size={16} className={styles.invalid} />
                            )}
                            <span>Different from current password</span>
                        </div>
                        {confirmPassword && (
                            <div className={styles.requirement}>
                                {passwordValidation.matches ? (
                                    <CheckCircle size={16} className={styles.valid} />
                                ) : (
                                    <XCircle size={16} className={styles.invalid} />
                                )}
                                <span>Passwords match</span>
                            </div>
                        )}
                    </div>
                )}

                <div className={styles.actions}>
                    <Button type="button" variant="outline" onClick={closeModal} disabled={loading}>
                        Cancel
                    </Button>
                    <Button
                        type="submit"
                        isLoading={loading}
                        disabled={loading || !isPasswordValid}
                    >
                        CHANGE PASSWORD
                    </Button>
                </div>
            </form>
        </div>
    );
};
