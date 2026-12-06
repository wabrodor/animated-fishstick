import { request } from '@/lib/api';

export async function requestPasswordChange(currentPassword: string, newPassword: string) {
  return request<{ success: boolean; mustChangePassword: boolean }>('/me/password', {
    method: 'PATCH', body: JSON.stringify({ currentPassword, newPassword }),
  });
}
