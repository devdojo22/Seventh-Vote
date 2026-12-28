import { create } from 'zustand';
import type { MemberId } from '@/types/member';
import type { StanceLabel } from '@/types/simulation';

interface WorkspaceState {
  calls: Partial<Record<MemberId, StanceLabel>>;
  setCall: (memberId: MemberId, stance: StanceLabel | null) => void;
  clearCalls: () => void;
}

export const useWorkspaceStore = create<WorkspaceState>()((set) => ({
  calls: {},
  setCall: (memberId, stance) =>
    set((state) => {
      const calls = { ...state.calls };
      if (stance === null) delete calls[memberId];
      else calls[memberId] = stance;
      return { calls };
    }),
  clearCalls: () => set({ calls: {} }),
}));
