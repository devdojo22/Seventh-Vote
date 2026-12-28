import { create } from 'zustand';
import type { MemberId } from '@/types/member';

export type ToastTone = 'success' | 'error';

export interface ToastMessage {
  message: string;
  tone: ToastTone;
}

const TOAST_DURATION_MS: Record<ToastTone, number> = { success: 1800, error: 6000 };

let toastTimer: number | undefined;

interface AppState {
  toast: ToastMessage | null;
  openMemberId: MemberId | null;
  showToast: (message: string, tone?: ToastTone) => void;
  openMember: (id: MemberId) => void;
  closeMember: () => void;
}

export const useAppStore = create<AppState>()((set, get) => ({
  toast: null,
  openMemberId: null,
  showToast: (message, tone = 'success') => {
    window.clearTimeout(toastTimer);
    const toast = { message, tone };
    set({ toast });
    toastTimer = window.setTimeout(() => {
      if (get().toast === toast) set({ toast: null });
    }, TOAST_DURATION_MS[tone]);
  },
  openMember: (id) => set({ openMemberId: id }),
  closeMember: () => set({ openMemberId: null }),
}));
