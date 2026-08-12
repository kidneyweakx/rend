import { PostSchema, type Post } from '@repo/core';
import { expect, test } from 'bun:test';
import * as v from 'valibot';

const OLD_WIRE_POST = {
  id: '0000000001-aaaa',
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
  raw: false,
  hidden: false,
};

test('a body from before the field parses, and gets no pictures', () => {
  const parsed = v.parse(PostSchema, OLD_WIRE_POST);
  expect(parsed.images).toEqual([]);
});

test('the output type still requires the field, so the API cannot forget it', () => {
  const post: Post = v.parse(PostSchema, OLD_WIRE_POST);
  // Non-optional in `InferOutput` — this line is the assertion.
  const count: number = post.images.length;
  expect(count).toBe(0);
});
