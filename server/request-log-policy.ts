/** Answers of these doors carry people's posts, addresses and private rules. Hosting logs are kept and read by others, so only the
 * method, the path and the status are written for them. Express matches paths in any case, and so does this. */
const WITHOUT_BODY = /^\/+api\/+(?:scouts|kong-social|social-hub\/+media)(?:\/|$)/i;
export const logsAnswerBody = (path: string): boolean => !WITHOUT_BODY.test(path);
