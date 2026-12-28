import type { Role } from '@/types/access';

export const ROLE_TONES: Record<Role, { dot: string; text: string }> = {
  PRINCIPAL: { dot: 'bg-gold', text: 'text-amber' },
  AFFILIATE: { dot: 'bg-steel', text: 'text-steel' },
};
