import type { User } from '@prisma/client';

export function displayName(user: Pick<User, 'firstName' | 'lastName' | 'name'>): string | null {
  const parts = [user.firstName, user.lastName].filter((part): part is string => Boolean(part));
  return parts.length > 0 ? parts.join(' ') : user.name;
}
