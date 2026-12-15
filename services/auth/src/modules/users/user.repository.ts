import type { Membership, PrismaClient, User } from '@prisma/client';

export type UserWithMemberships = User & { memberships: Membership[] };

export interface UserRepository {
  findByEmail(email: string): Promise<User | null>;
  findById(id: string): Promise<User | null>;
  findByIdWithMemberships(id: string): Promise<UserWithMemberships | null>;
}

export class PrismaUserRepository implements UserRepository {
  constructor(private readonly prisma: PrismaClient) {}

  findByEmail(email: string): Promise<User | null> {
    return this.prisma.user.findUnique({ where: { email } });
  }

  findById(id: string): Promise<User | null> {
    return this.prisma.user.findUnique({ where: { id } });
  }

  /** With the memberships a session can be scoped to: those in workspaces that are not archived. */
  findByIdWithMemberships(id: string): Promise<UserWithMemberships | null> {
    return this.prisma.user.findUnique({
      where: { id },
      include: { memberships: { where: { workspace: { archivedAt: null } }, orderBy: { createdAt: 'asc' } } },
    });
  }
}
