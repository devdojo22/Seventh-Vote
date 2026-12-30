import { z } from 'zod';
import { withAccessToken } from '@/features/auth/auth-session';
import { apiRequest } from '@/lib/api/http';
import { OFFICES, type OfficerTerm } from './council-leadership';

const OFFICERS = '/api/council-officers';

const officerSchema = z.object({
  id: z.string(),
  office: z.enum(OFFICES),
  memberId: z.string(),
  memberName: z.string(),
  memberArchived: z.boolean().default(false),
  title: z.string(),
  startDate: z.string().nullable(),
  endDate: z.string().nullable(),
  sourceLabel: z.string(),
  sourceUrl: z.string(),
});

type OfficerResponse = z.infer<typeof officerSchema>;

export type OfficerTermInput = Omit<OfficerTerm, 'id' | 'memberName' | 'memberArchived'>;

const toTerm = (o: OfficerResponse): OfficerTerm => ({
  id: o.id,
  office: o.office,
  memberId: o.memberId,
  memberName: o.memberName,
  memberArchived: o.memberArchived,
  title: o.title,
  start: o.startDate,
  end: o.endDate,
  sourceLabel: o.sourceLabel,
  sourceUrl: o.sourceUrl,
});

const toBody = (t: OfficerTermInput) => ({
  office: t.office,
  memberId: t.memberId,
  title: t.title,
  startDate: t.start,
  endDate: t.end,
  sourceLabel: t.sourceLabel,
  sourceUrl: t.sourceUrl,
});

const officerPath = (id: string) => `${OFFICERS}/${encodeURIComponent(id)}`;

export function listOfficers(): Promise<OfficerTerm[]> {
  return withAccessToken((bearer) =>
    apiRequest(OFFICERS, { method: 'GET', bearer, schema: z.array(officerSchema) }),
  ).then((list) => list.map(toTerm));
}

export function createOfficer(term: OfficerTermInput): Promise<OfficerTerm> {
  return withAccessToken((bearer) =>
    apiRequest(OFFICERS, { method: 'POST', bearer, body: toBody(term), schema: officerSchema }),
  ).then(toTerm);
}

export function updateOfficer(id: string, term: OfficerTermInput): Promise<OfficerTerm> {
  return withAccessToken((bearer) =>
    apiRequest(officerPath(id), {
      method: 'PUT',
      bearer,
      body: toBody(term),
      schema: officerSchema,
    }),
  ).then(toTerm);
}

export function deleteOfficer(id: string): Promise<void> {
  return withAccessToken((bearer) =>
    apiRequest(officerPath(id), { method: 'DELETE', bearer, schema: z.undefined() }),
  );
}
