// The one place that says which version of Meta's API the hub speaks (Facebook pages, Instagram, their numbers and sign-in).
// v25.0 is available until 29 July 2028 (developers.facebook.com, "Graph API versions"). Before raising it, read the changelog of each
// version in between and run tests/social-hub-meta-version.test.ts. Connected accounts keep their tokens: the version is only in the address.
export const META_VERSION = "v25.0";
export const META_GRAPH = `https://graph.facebook.com/${META_VERSION}`;
export const META_DIALOG = `https://www.facebook.com/${META_VERSION}/dialog/oauth`;
export const META_UPLOAD = `https://rupload.facebook.com/video-upload/${META_VERSION}`;
