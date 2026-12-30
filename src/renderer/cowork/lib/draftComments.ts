// Whether the reader of an artifact's review entry is the one to switch its
// draft comments on (enableDraftComments). Absent capabilities mean
// an older server that only speaks the POST, so it goes ahead: assuming
// reviewer there would silently drop the owner's own comments.
export function draftCommentsNeedProvision(review?: { capabilities?: { canEdit?: boolean } | null } | null) {
  const capabilities = review?.capabilities;
  return capabilities ? capabilities.canEdit !== false : true;
}

// Whether a reviewer may comment: only when the artifact is shared with them.
// A server that doesn't say (undefined) predates the check and let every
// reviewer comment.
export function reviewerMayComment(review?: { capabilities?: { canComment?: boolean } | null } | null) {
  return review?.capabilities?.canComment !== false;
}
