import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { FRACTION_BASES, RECUSAL_MODES, TIE_BREAKS } from '@/features/access/access-api';
import { actionRulesFor } from '@/lib/council-profile';

// The same hand-worked cases the server's vote math is tested against (simulation/tests/test_rule_parity.py).
// The Session form builds its action types here, in the browser, so they must match the server's. (Its threshold
// preview comes from the server since M6; the file's thresholdCases are checked by the server only.)
const CASES_FILE = new URL(
  '../../../../services/api/simulation/tests/rule_parity.json',
  import.meta.url,
);

const ruleBase = { id: z.string(), label: z.string(), verified: z.boolean(), note: z.string() };
const ruleSchema = z.discriminatedUnion('basis', [
  z.object({ ...ruleBase, basis: z.literal('full'), needed: z.number() }),
  z.object({
    ...ruleBase,
    basis: z.literal('present'),
    fraction: z.object({ numerator: z.number(), denominator: z.number() }).optional(),
  }),
  z.object({ ...ruleBase, basis: z.literal('consent') }),
]);

const voteThresholdSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('count'), needed: z.number() }),
  z.object({
    type: z.literal('fraction'),
    numerator: z.number(),
    denominator: z.number(),
    of: z.enum(FRACTION_BASES),
  }),
  z.object({ type: z.literal('present_majority') }),
  z.object({ type: z.literal('consent') }),
]);

const procedureSchema = z.object({ recusal: z.enum(RECUSAL_MODES), tieBreak: z.enum(TIE_BREAKS) });

const casesSchema = z.object({
  ruleCases: z.array(
    z.object({
      name: z.string(),
      seatCount: z.number(),
      voteRules: z
        .object({
          bodySize: z.number(),
          majorityThreshold: z.number(),
          quorum: z.number(),
          ...procedureSchema.shape,
          actions: z.array(
            z.object({
              id: z.string(),
              label: z.string(),
              threshold: voteThresholdSchema,
              note: z.string(),
              verified: z.boolean(),
            }),
          ),
        })
        .nullable(),
      expected: z.array(ruleSchema),
    }),
  ),
});

// Fails, rather than skips, when the file can't be read: a skipped parity test would hide the drift it guards.
const cases = casesSchema.parse(JSON.parse(readFileSync(CASES_FILE, 'utf8')));

describe('vote rule parity with the server', () => {
  it('has cases to check', () => {
    expect(cases.ruleCases.length).toBeGreaterThanOrEqual(4);
  });

  it.each(cases.ruleCases)(
    'builds the action rules: $name',
    ({ voteRules, seatCount, expected }) => {
      expect(actionRulesFor(voteRules, seatCount)).toEqual(expected);
    },
  );
});
