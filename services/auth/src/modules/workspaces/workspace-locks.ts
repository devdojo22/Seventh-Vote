import type { Prisma } from '@prisma/client';

export async function lockWorkspace(tx: Prisma.TransactionClient, workspaceId: string): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`workspace:${workspaceId}`}))`;
}

export class WorkspaceArchived extends Error {
  override readonly name = 'WorkspaceArchived';
}

export async function lockActiveWorkspace(tx: Prisma.TransactionClient, workspaceId: string): Promise<void> {
  await lockWorkspace(tx, workspaceId);
  const workspace = await tx.workspace.findUnique({ where: { id: workspaceId }, select: { archivedAt: true } });
  if (workspace !== null && workspace.archivedAt !== null) throw new WorkspaceArchived('Workspace is archived');
}
