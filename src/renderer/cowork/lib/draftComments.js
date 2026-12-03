// Whether the reader of an artifact's review entry is the owner, who switches
// their own comments on (enableDraftComments). A co-member's access comes from
// the sharing rule. Absent capabilities mean an older server: go ahead, or the
// owner's own comments would be silently dropped.
export function draftCommentsNeedProvision(review) {
  const capabilities = review?.capabilities;
  return capabilities ? capabilities.canEdit !== false : true;
}

// Whether a co-member who can open the draft may also comment on it. False for
// one who came through a public link or legacy key; absent on older servers.
export function reviewerCanComment(review) {
  return review?.capabilities?.canComment !== false;
}
