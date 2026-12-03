/**
 * WP4 / R6: one deadline per tool call. A slow call answers the agent with a
 * clear error at the deadline instead of hanging for minutes.
 */
import { describe, it, expect } from 'vitest';
import { withDeadline } from '../server.js';

describe('withDeadline', () => {
  it('returns the result when the call is fast', async () => {
    const fast = withDeadline('crismo_x', async () => ({ content: [{ type: 'text', text: 'ok' }] }), 200);
    expect(await fast()).toEqual({ content: [{ type: 'text', text: 'ok' }] });
  });

  it('answers with an error at the deadline, telling the agent to re-read first', async () => {
    const slow = withDeadline('crismo_slow', () => new Promise((r) => setTimeout(() => r('late'), 1000)), 50);
    const t0 = Date.now();
    const out: any = await slow();
    expect(Date.now() - t0).toBeLessThan(500);
    expect(out.isError).toBe(true);
    expect(out.content[0].text).toMatch(/crismo_slow did not finish within/);
    expect(out.content[0].text).toMatch(/read the current state before retrying/);
  });
});
