const slug = /^[a-z0-9]+(?:-[a-z0-9]+)*$(?![\s\S])/u;

export function isSlug(value) { return typeof value === "string" && slug.test(value); }
