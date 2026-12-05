/**
 * Checks every request Vactory makes to Linear against Linear's live schema, without credentials:
 * Linear validates a query before it checks authentication, so a valid document is answered with
 * an authentication error and an invalid one with a validation error. Nothing is read or changed.
 *
 * Opt-in: `npm run test:integration` (sets FACTORY_INTEGRATION=1). Needs network access.
 */
import { describe, expect, it } from 'vitest';
import { DOCUMENTS } from '../../server/linearClient';

const enabled = process.env.FACTORY_INTEGRATION === '1';

async function ask(query: string) {
  const res = await fetch('https://api.linear.app/graphql', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ query, variables: {} }) });
  return ((await res.json()) as { errors?: { message: string; extensions?: { code?: string } }[] }).errors?.[0];
}

describe.runIf(enabled)('Linear schema', () => {
  it('rejects an invalid document before authentication (so this check means something)', async () => {
    expect((await ask('query Probe { viewer { id notAField } }'))?.extensions?.code).toBe('GRAPHQL_VALIDATION_FAILED');
  });

  for (const [name, query] of Object.entries(DOCUMENTS)) {
    it(`accepts the ${name} document`, async () => {
      const err = await ask(query);
      expect(err?.extensions?.code, err?.message).toBe('AUTHENTICATION_ERROR');
    });
  }
});
