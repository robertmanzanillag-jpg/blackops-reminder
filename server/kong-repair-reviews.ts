/** A plain comment takes back neither an approval nor a request for changes. */
export const standingReviews = <T extends { state?: string }>(reviews: readonly T[]): T[] => reviews.filter(review => !["COMMENTED", "PENDING"].includes(review.state ?? ""));
