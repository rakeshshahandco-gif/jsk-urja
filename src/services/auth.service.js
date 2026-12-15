import api from './api';
import { clearAuthData, saveAuthData } from '@/utils/auth';

export const authService = {
    // Login user
    login: async (username, password) => {
        const { data } = await api.post('/auth/login', { username, password });
        if (data.success && data.data.token) {
            saveAuthData(data.data, data.data.token);
        }
        return data;
    },

    // Register user (Admin only usually, but endpoint exists)
    register: async (userData) => {
        const { data } = await api.post('/auth/register', userData);
        return data;
    },

    // Get current user profile
    getMe: async () => {
        const { data } = await api.get('/auth/me');
        // data = { success: true, data: { ...user }, message: '...' }
        // Return the inner data (actual user) so callers don't have to unwrap
        return data;
    },

    // Logout
    logout: async () => {
        try {
            await api.post('/auth/logout');
        } catch {
            /* ignore network/401 errors on logout */
        } finally {
            clearAuthData();
        }
    },

    // Change own password (voluntary Profile → Change Password).
    // persistSession=false: caller logs out immediately after success.
    changePassword: async ({ currentPassword, newPassword, confirmPassword, persistSession = true }) => {
        const { data } = await api.post('/auth/change-password', {
            currentPassword,
            newPassword,
            confirmPassword,
        });
        if (persistSession && data?.success && data?.data?.token) {
            const { token, ...userData } = data.data;
            saveAuthData(userData, token);
        }
        return data;
    },

    // Update Notification Settings
    updateNotificationSettings: async (settings) => {
        const { data } = await api.put('/auth/notification-settings', settings);
        return data;
    }
};
