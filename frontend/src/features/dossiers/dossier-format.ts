import { CATEGORY_LABELS } from '@/data/agenda';
import type { CategoryId } from '@/types/simulation';
import type { KeyRecord } from './dossier-api';

export function issueLabel(topic: string): string {
  return Object.hasOwn(CATEGORY_LABELS, topic)
    ? CATEGORY_LABELS[topic as CategoryId]
    : topic.replace(/_/g, ' ');
}

const DAY = new Intl.DateTimeFormat('en-US', {
  month: 'short',
  day: 'numeric',
  year: 'numeric',
  timeZone: 'UTC',
});
const MONTH = new Intl.DateTimeFormat('en-US', {
  month: 'short',
  year: 'numeric',
  timeZone: 'UTC',
});

export function recordDate(record: Pick<KeyRecord, 'date' | 'datePrecision' | 'dateText'>): string {
  if (record.dateText) return record.dateText;
  if (!record.date) return '';
  const date = new Date(`${record.date}T00:00:00Z`);
  switch (record.datePrecision) {
    case 'year':
      return record.date.slice(0, 4);
    case 'month':
      return MONTH.format(date);
    default:
      return DAY.format(date);
  }
}
