// The Candidate API's wire contract.
//
// Two of these tests are not about shapes at all. §4.1 is a promise that the
// server never receives the recipe, the embeddings or the behaviour — and a
// promise kept by "we just ignore that field" is not kept, because ignoring is
// invisible and one route reading it later breaks nothing that fails. So the
// forbidden-field test asserts *rejection*, and the cap tests assert that the
// per-lane and total limits are two limits rather than one written twice.

import {
  CANDIDATE_EXCLUDE_MAX,
  CANDIDATE_INVALIDATIONS_MAX,
  CANDIDATE_NEED_PER_LANE_MAX,
  CANDIDATE_NEED_TOTAL_MAX,
  CandidateRequestSchema,
  CandidateResponseSchema,
  FORBIDDEN_CANDIDATE_REQUEST_FIELDS,
} from '../src/schemas';
import { describe, expect, test } from 'bun:test';
import * as v from 'valibot';

const post = (id: string, overrides: Record<string, unknown> = {}) => ({
  id,
  author: { id: 'u_8d9b9551', handle: '軟爛的水豚#3a1f' },
  text: '今天的滷肉飯有點鹹，但還是吃完了',
  originalText: null,
  category: 'food_treaty',
  heat: { score: 0.08, level: 'calm', signals: [] },
  softenedBy: 'none',
  createdAt: 1785916800000,
  reactions: { sip: 0, melt: 0, drift: 0 },
  viewerReaction: null,
  topics: [],
  remote: null,
  images: [],
  raw: false,
  hidden: false,
  ...overrides,
});

const response = (overrides: Record<string, unknown> = {}) => ({
  candidates: [{ post: post('0000000001-aaaa'), deliveryReasons: [{ kind: 'explore' }] }],
  cursor: { following: 'f1', channels: null, explore: 'e1', policy: 'p1' },
  exhausted: { following: false, channels: true, explore: false },
  coveredSince: {
    following: 1785000000000,
    channels: null,
    explore: 1785000000000,
  },
  invalidations: { postIds: [], authorIds: [], resetReservoir: false },
  mode: 'normal',
  generatedAt: 1785916800000,
  ...overrides,
});

describe('CandidateRequestSchema — need caps', () => {
  test('accepts a lane at exactly the per-lane cap', () => {
    const parsed = v.parse(CandidateRequestSchema, {
      need: { following: CANDIDATE_NEED_PER_LANE_MAX, channels: 0, explore: 0 },
    });
    expect(parsed.need.following).toBe(CANDIDATE_NEED_PER_LANE_MAX);
  });

  test('rejects a lane one over the per-lane cap', () => {
    const over = {
      need: {
        following: CANDIDATE_NEED_PER_LANE_MAX + 1,
        channels: 0,
        explore: 0,
      },
    };
    expect(v.safeParse(CandidateRequestSchema, over).success).toBe(false);
  });

  test('rejects a total over the cap even when every lane is legal', () => {
    // 40 + 40 + 40 is three legal lanes and an illegal request. If the two caps
    // were the same limit written twice, this would pass.
    const perLaneLegal = {
      need: {
        following: CANDIDATE_NEED_PER_LANE_MAX,
        channels: CANDIDATE_NEED_PER_LANE_MAX,
        explore: CANDIDATE_NEED_PER_LANE_MAX,
      },
    };
    expect(CANDIDATE_NEED_PER_LANE_MAX * 3).toBeGreaterThan(CANDIDATE_NEED_TOTAL_MAX);
    expect(v.safeParse(CandidateRequestSchema, perLaneLegal).success).toBe(false);
  });

  test('accepts a total at exactly the cap', () => {
    const exact = { need: { following: 30, channels: 30, explore: 30 } };
    expect(30 * 3).toBe(CANDIDATE_NEED_TOTAL_MAX);
    expect(v.safeParse(CandidateRequestSchema, exact).success).toBe(true);
  });

  test('rejects a negative or fractional need rather than rounding it', () => {
    expect(v.safeParse(CandidateRequestSchema, { need: { following: -1 } }).success).toBe(false);
    expect(v.safeParse(CandidateRequestSchema, { need: { following: 12.5 } }).success).toBe(false);
  });

  test('defaults an empty request to asking for nothing, not for the maximum', () => {
    // Under-serving is the safe failure. A client that forgot to say what it
    // wants gets nothing back, the same way `includeRaw` defaults to false.
    const parsed = v.parse(CandidateRequestSchema, {});
    expect(parsed.need).toEqual({ following: 0, channels: 0, explore: 0 });
    expect(parsed.cursor).toEqual({
      following: null,
      channels: null,
      explore: null,
      policy: null,
    });
    expect(parsed.exclude).toEqual([]);
  });

  test('carries all four cursors, policy included', () => {
    const parsed = v.parse(CandidateRequestSchema, {
      cursor: { following: 'f1', channels: null, explore: 'e1', policy: 'p1' },
      need: { following: 10, channels: 10, explore: 10 },
    });
    expect(parsed.cursor.policy).toBe('p1');
    expect(parsed.cursor.channels).toBeNull();
  });

  test('rejects an empty opaque cursor instead of treating it as a first sync', () => {
    expect(
      v.safeParse(CandidateRequestSchema, {
        cursor: { policy: '' },
      }).success
    ).toBe(false);
  });
});

describe('CandidateRequestSchema — exclude cap', () => {
  const ids = (n: number) => Array.from({ length: n }, (_, i) => `000000000${i}-aaaa`);

  test('accepts exactly the cap', () => {
    const at = { exclude: ids(CANDIDATE_EXCLUDE_MAX) };
    expect(v.safeParse(CandidateRequestSchema, at).success).toBe(true);
  });

  test('rejects one over rather than truncating', () => {
    // Truncating would be the tempting fix and the wrong one: the cap is there
    // so a device cannot hand over an inventory of everything it holds.
    const over = { exclude: ids(CANDIDATE_EXCLUDE_MAX + 1) };
    expect(v.safeParse(CandidateRequestSchema, over).success).toBe(false);
  });

  test('rejects an empty string as a post id', () => {
    expect(v.safeParse(CandidateRequestSchema, { exclude: [''] }).success).toBe(false);
  });
});

describe('CandidateRequestSchema — §4.1 forbidden fields', () => {
  /** Valid on its own — so a rejection below is about the added field, nothing else. */
  const legalRequest = { need: { following: 10, channels: 10, explore: 10 } };

  test('the base request these are added to is itself valid', () => {
    expect(v.safeParse(CandidateRequestSchema, legalRequest).success).toBe(true);
  });

  test.each(FORBIDDEN_CANDIDATE_REQUEST_FIELDS.map((field) => [field]))(
    'rejects a request carrying `%s`',
    (field) => {
      const result = v.safeParse(CandidateRequestSchema, {
        ...legalRequest,
        [field]: 'anything at all',
      });
      expect(result.success).toBe(false);
    }
  );

  test('names the offending key so a client learns which field bounced', () => {
    const result = v.safeParse(CandidateRequestSchema, { cupId: 'cup_daily' });
    expect(result.success).toBe(false);
    expect(result.issues?.some((issue) => issue.path?.at(-1)?.key === 'cupId')).toBe(true);
  });

  test('rejects an unknown key nobody has invented yet', () => {
    // The list documents the boundary; `strictObject` is what holds it. This is
    // the case the list cannot cover.
    const result = v.safeParse(CandidateRequestSchema, {
      moodVector: [0.1, 0.2],
    });
    expect(result.success).toBe(false);
  });

  test('rejects recipe fields smuggled inside cursor or need', () => {
    expect(
      v.safeParse(CandidateRequestSchema, {
        cursor: {
          following: null,
          channels: null,
          explore: null,
          policy: null,
          cupId: 'c1',
        },
      }).success
    ).toBe(false);
    expect(
      v.safeParse(CandidateRequestSchema, {
        need: { following: 10, sweetness: 3 },
      }).success
    ).toBe(false);
  });
});

describe('CandidateResponseSchema', () => {
  test('parses a full response', () => {
    const parsed = v.parse(CandidateResponseSchema, response());
    expect(parsed.candidates).toHaveLength(1);
    expect(parsed.mode).toBe('normal');
  });

  test('has no ranker field to claim a ranking that did not happen', () => {
    // §3.1.2. `FeedResponse` has one because that feed really is ranked; this
    // endpoint supplies, so the field is absent rather than set to a lie.
    const parsed = v.parse(CandidateResponseSchema, response());
    expect('ranker' in parsed).toBe(false);
  });

  test('rejects an empty cursor minted by the server', () => {
    expect(
      v.safeParse(
        CandidateResponseSchema,
        response({
          cursor: {
            following: null,
            channels: null,
            explore: null,
            policy: '',
          },
        })
      ).success
    ).toBe(false);
  });

  test('sends one body for a post that arrived down several lanes', () => {
    const multi = response({
      candidates: [
        {
          post: post('0000000001-aaaa'),
          deliveryReasons: [
            { kind: 'following', label: '@someone@example.social' },
            {
              kind: 'subscribed_source',
              sourceId: 'tag:example.social:%E5%92%96%E5%95%A1',
            },
            { kind: 'explore' },
          ],
        },
      ],
    });

    const parsed = v.parse(CandidateResponseSchema, multi);
    expect(parsed.candidates).toHaveLength(1);
    expect(parsed.candidates[0]?.deliveryReasons).toHaveLength(3);
    expect(parsed.candidates[0]?.deliveryReasons.map((reason) => reason.kind)).toEqual([
      'following',
      'subscribed_source',
      'explore',
    ]);
  });

  test('rejects a candidate the server cannot account for', () => {
    const unexplained = response({
      candidates: [{ post: post('0000000001-aaaa'), deliveryReasons: [] }],
    });
    expect(v.safeParse(CandidateResponseSchema, unexplained).success).toBe(false);
  });

  test('rejects a delivery reason missing what identifies it', () => {
    const noLabel = response({
      candidates: [
        {
          post: post('0000000001-aaaa'),
          deliveryReasons: [{ kind: 'following' }],
        },
      ],
    });
    expect(v.safeParse(CandidateResponseSchema, noLabel).success).toBe(false);

    const noSource = response({
      candidates: [
        {
          post: post('0000000001-aaaa'),
          deliveryReasons: [{ kind: 'subscribed_source' }],
        },
      ],
    });
    expect(v.safeParse(CandidateResponseSchema, noSource).success).toBe(false);
  });

  test('rejects a page bigger than the total need cap', () => {
    const tooMany = response({
      candidates: Array.from({ length: CANDIDATE_NEED_TOTAL_MAX + 1 }, (_, i) => ({
        post: post(`000000000${i}-aaaa`),
        deliveryReasons: [{ kind: 'explore' }],
      })),
    });
    expect(v.safeParse(CandidateResponseSchema, tooMany).success).toBe(false);
  });
});

describe('CandidateResponseSchema — coveredSince', () => {
  test('accepts a measured edge and a null one side by side', () => {
    const parsed = v.parse(CandidateResponseSchema, response());
    expect(parsed.coveredSince.following).toBe(1785000000000);
    // Null means "we have not measured the window edge" — not "no limit".
    expect(parsed.coveredSince.channels).toBeNull();
  });

  test('rejects a response with the whole coveredSince block missing', () => {
    const { coveredSince: _dropped, ...withoutCoverage } = response();
    expect(v.safeParse(CandidateResponseSchema, withoutCoverage).success).toBe(false);
  });

  test('rejects a lane that omits its coveredSince', () => {
    // A lane that stops at the hot-window boundary and says nothing is the
    // silent truncation `SearchResponse.coveredSince` was added to prevent.
    // Nullable is allowed; absent is not.
    const missingLane = response({
      coveredSince: { following: 1785000000000, explore: 1785000000000 },
    });
    expect(v.safeParse(CandidateResponseSchema, missingLane).success).toBe(false);
  });

  test('rejects a lane that omits its exhausted flag', () => {
    const missingLane = response({
      exhausted: { following: false, explore: false },
    });
    expect(v.safeParse(CandidateResponseSchema, missingLane).success).toBe(false);
  });
});

describe('CandidateResponseSchema — invalidations', () => {
  test('carries hidden/deleted posts and blocked authors', () => {
    const parsed = v.parse(
      CandidateResponseSchema,
      response({
        invalidations: {
          postIds: ['0000000009-bbbb'],
          authorIds: ['u_deadbeef'],
          resetReservoir: false,
        },
      })
    );
    expect(parsed.invalidations.postIds).toEqual(['0000000009-bbbb']);
    expect(parsed.invalidations.authorIds).toEqual(['u_deadbeef']);
  });

  test('parses a resetReservoir response with nothing itemised', () => {
    // The policy cursor fell outside the tombstone retention. There is no list
    // to send, and the flag is the whole message.
    const parsed = v.parse(
      CandidateResponseSchema,
      response({
        invalidations: { postIds: [], authorIds: [], resetReservoir: true },
      })
    );
    expect(parsed.invalidations.resetReservoir).toBe(true);
  });

  test('parses a resetReservoir response that also lists what it managed to name', () => {
    // Overflow: more events than can be itemised. The flag supersedes the lists,
    // so a partial list alongside it is advisory rather than a claim to be whole.
    const parsed = v.parse(
      CandidateResponseSchema,
      response({
        invalidations: {
          postIds: Array.from({ length: CANDIDATE_INVALIDATIONS_MAX }, (_, i) => `id-${i}`),
          authorIds: [],
          resetReservoir: true,
        },
      })
    );
    expect(parsed.invalidations.postIds).toHaveLength(CANDIDATE_INVALIDATIONS_MAX);
    expect(parsed.invalidations.resetReservoir).toBe(true);
  });

  test('rejects more itemised invalidations than the reset threshold', () => {
    const over = response({
      invalidations: {
        postIds: Array.from({ length: CANDIDATE_INVALIDATIONS_MAX + 1 }, (_, i) => `id-${i}`),
        authorIds: [],
        resetReservoir: false,
      },
    });
    expect(v.safeParse(CandidateResponseSchema, over).success).toBe(false);
  });

  test('rejects a combined invalidation total over the threshold without a reset', () => {
    const over = response({
      invalidations: {
        postIds: Array.from({ length: CANDIDATE_INVALIDATIONS_MAX }, (_, i) => `post-${i}`),
        authorIds: ['author-over-the-total-cap'],
        resetReservoir: false,
      },
    });
    expect(v.safeParse(CandidateResponseSchema, over).success).toBe(false);
  });

  test('allows advisory lists over the combined threshold when resetting the reservoir', () => {
    const reset = response({
      invalidations: {
        postIds: Array.from({ length: CANDIDATE_INVALIDATIONS_MAX }, (_, i) => `post-${i}`),
        authorIds: ['advisory-author'],
        resetReservoir: true,
      },
    });
    expect(v.safeParse(CandidateResponseSchema, reset).success).toBe(true);
  });

  test('rejects a response with no invalidations block at all', () => {
    const { invalidations: _dropped, ...withoutInvalidations } = response();
    expect(v.safeParse(CandidateResponseSchema, withoutInvalidations).success).toBe(false);
  });
});

describe('CandidateResponseSchema — night mode stays the server’s call', () => {
  test('carries the feed mode', () => {
    const parsed = v.parse(CandidateResponseSchema, response({ mode: 'night_snack' }));
    expect(parsed.mode).toBe('night_snack');
  });

  test('rejects a mode the server does not have', () => {
    expect(v.safeParse(CandidateResponseSchema, response({ mode: 'violent' })).success).toBe(false);
  });
});
