import { describe, expect, test } from "bun:test";
import type { Post } from "@repo/core";
import { accountProfileKey } from "../algorithm/profile";
import { viewportKey } from "../storage/keys";
import {
  patchViewportSync,
  readViewportSync,
  writeViewportSync,
  patchProfileViewportsSync,
} from "./viewport";
import type { ProfileViewportStore } from "./viewport";

function createStore(
  initial: Record<string, string> = {},
): ProfileViewportStore {
  const values = new Map(Object.entries(initial));
  return {
    getString: (key) => values.get(key),
    set: (key, value) => {
      values.set(key, value);
    },
    remove: (key) => {
      values.delete(key);
    },
    getAllKeys: () => [...values.keys()],
  };
}

function post(id: string, authorId = `author-${id}`): Post {
  return {
    id,
    author: { id: authorId, handle: `@${authorId}` },
    text: `post ${id}`,
    originalText: null,
    category: "food_treaty",
    heat: { score: 0, level: "calm", signals: [] },
    softenedBy: "none",
    createdAt: 1_800_000_000_000,
    reactions: { sip: 0, melt: 0, drift: 0 },
    viewerReaction: null,
    topics: [],
    remote: null,
    images: [],
    raw: false,
    hidden: false,
  };
}

describe("viewport persistence", () => {
  test("caps each profile/cup window at twenty wire posts", () => {
    const store = createStore();
    const profile = accountProfileKey("u-viewport");
    const posts = Array.from({ length: 25 }, (_, index) => post(`p-${index}`));

    writeViewportSync(store, profile, "cup-daily", posts);

    expect(readViewportSync(store, profile, "cup-daily")).toEqual(
      posts.slice(0, 20),
    );
    expect(
      readViewportSync(store, accountProfileKey("other"), "cup-daily"),
    ).toEqual([]);
    expect(readViewportSync(store, profile, "cup-evening")).toEqual([]);
  });

  test("patches only withdrawn post and author ids while preserving the rest", () => {
    const store = createStore();
    const profile = accountProfileKey("u-patch");
    const posts = [
      post("keep"),
      post("withdraw-post"),
      post("withdraw-author", "blocked-author"),
      post("also-keep"),
    ];
    writeViewportSync(store, profile, "cup", posts);

    const patched = patchViewportSync(store, profile, "cup", {
      postIds: ["withdraw-post"],
      authorIds: ["blocked-author"],
    });

    expect(patched).toEqual([posts[0]!, posts[3]!]);
    expect(readViewportSync(store, profile, "cup")).toEqual([
      posts[0]!,
      posts[3]!,
    ]);
  });

  test("malformed stored JSON is discarded without crashing", () => {
    const profile = accountProfileKey("u-malformed");
    const key = viewportKey(profile, "cup");
    const store = createStore({ [key]: "[not-json" });

    expect(readViewportSync(store, profile, "cup")).toEqual([]);
    expect(store.getString(key)).toBeUndefined();
  });

  test("patches every cup in one profile without touching another profile", () => {
    const store = createStore();
    const profile = accountProfileKey("u-all-cups");
    const other = accountProfileKey("u-other");
    writeViewportSync(store, profile, "daily", [post("withdraw")]);
    writeViewportSync(store, profile, "evening", [post("withdraw")]);
    writeViewportSync(store, other, "daily", [post("withdraw")]);

    patchProfileViewportsSync(store, profile, { postIds: ["withdraw"] });

    expect(readViewportSync(store, profile, "daily")).toEqual([]);
    expect(readViewportSync(store, profile, "evening")).toEqual([]);
    expect(readViewportSync(store, other, "daily")).toHaveLength(1);
  });
});
