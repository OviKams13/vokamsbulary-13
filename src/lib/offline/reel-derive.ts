import type { ReelScope, ReelWord, ReelWordData } from "@/lib/reels/data";

import type { CopyPost, OfflineCopy } from "./copy";

/**
 * What the reel player needs, from the offline copy (16.2): the words of a
 * scope the way `listReelWords()` lists them, and the texts of a reel saved on
 * the device, read from the copy so they stay current.
 */

/** The posts of a scope, in reel order. */
function postsOfScope(copy: OfflineCopy, scope: ReelScope): CopyPost[] {
  return copy.posts
    .filter((post) =>
      scope.kind === "post" ? post.id === scope.postId : post.totwNumber === scope.totwNumber,
    )
    .sort((a, b) => a.position - b.position);
}

/** The words of a scope; `ready` here means "on this device". */
export function reelWordsFromCopy(
  copy: OfflineCopy,
  scope: ReelScope,
  onDevice: ReadonlySet<string>,
): ReelWord[] {
  return postsOfScope(copy, scope).flatMap((post) =>
    post.terms.map((term, index) => ({
      termId: term.id,
      postId: post.id,
      totwNumber: post.totwNumber,
      position: post.position,
      wordIndex: index + 1,
      wordCount: post.terms.length,
      headword: term.headword,
      ready: onDevice.has(term.id),
      failed: false,
    })),
  );
}

/**
 * A saved reel with the copy's texts, definition highlights and review colour.
 * What the copy doesn't have (it is older than the reel) stays as saved.
 */
export function withCopyTexts(data: ReelWordData, copy: OfflineCopy): ReelWordData {
  for (const post of copy.posts) {
    const term = post.terms.find((item) => item.id === data.termId);
    if (!term) continue;
    // A copy saved before Phase 15 has no review colour at all.
    const hasReview = post.reviewColor !== undefined;
    return {
      ...data,
      headword: term.headword,
      surface: term.surface,
      post: data.post && {
        text: post.text,
        textFr: post.textFr ?? data.post.textFr,
        themeKey: post.themeKey,
        surfaces: post.terms.map((item) => item.surface),
      },
      en: term.explanation ?? data.en,
      fr: term.french ?? data.fr,
      examples: term.examples ?? data.examples,
      examplesFr: term.examplesFr ?? data.examplesFr,
      reviewColor: hasReview ? (post.reviewColor ?? null) : data.reviewColor,
      reviewChangedAt: hasReview ? (post.reviewChangedAt ?? null) : data.reviewChangedAt,
    };
  }
  return data;
}
