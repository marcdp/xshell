import assert from "node:assert/strict";
import test from "node:test";

import {combineUrls, indexedDBName, normalizeUrlPrefix} from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/utils/urls.js";

test("URL prefixes normalize and encode with hyphen path separators", () => {
    // Cover root, trailing-slash, nested, escaped, and complete URL inputs with one shared convention.
    for (const value of ["", "/"]) assert.equal(normalizeUrlPrefix(value), "/");
    for (const value of ["/admin", "/admin/"]) assert.equal(normalizeUrlPrefix(value), "/admin/");
    assert.equal(normalizeUrlPrefix("/company/admin/"), "/company/admin/");
    assert.equal(normalizeUrlPrefix("/company%20name/admin%2Ftools"), "/company%20name/admin%2Ftools/");
    assert.equal(normalizeUrlPrefix("https://example.test/projects/?view=all#summary"), "/projects/");
    assert.equal(indexedDBName("preferences", "/"), "xshell-preferences");
    assert.equal(indexedDBName("preferences", "/company/admin"), "company-admin-xshell-preferences");
    assert.equal(indexedDBName("preferences", "/company-admin"), "company%2Dadmin-xshell-preferences");
    assert.equal(indexedDBName("vault", "/encoded%20path"), "encoded%2520path-xshell-vault");
    assert.equal(indexedDBName("vault", "/company//admin"), "company-%2F-admin-xshell-vault");
    for (const prefix of ["", "/", "/admin/", "/company//admin/"]) {
        const name = indexedDBName("vault", prefix);
        assert.equal(name.startsWith("-"), false);
        assert.equal(name.includes("--"), false);
    }
});

test("combineUrls preserves URI scheme-qualified targets", () => {
    for (const target of ["https://example.test/foo", "mailto:test@example.com", "data:text/plain,test", "custom:resource"]) {
        assert.equal(combineUrls("/pages/current.js", target), target);
    }
});

test("IndexedDB names append profile slugs without changing the mount namespace", () => {
    for (const [service, path, profile, expected] of [
        ["preferences", "/", "default", "xshell-preferences"],
        ["preferences", "/", "work", "xshell-preferences@work"],
        ["vault", "/", "default", "xshell-vault"],
        ["vault", "/", "work", "xshell-vault@work"],
        ["logs", "/", "development", "xshell-logs@development"],
        ["x-identity", "/", "customer-a", "xshell-x-identity@customer-a"],
        ["preferences", "/admin/", "work", "admin-xshell-preferences@work"],
        ["vault", "/admin", "work", "admin-xshell-vault@work"],
        ["logs", "https://example.test/admin/?view=all", "work", "admin-xshell-logs@work"],
        ["x-identity", "/admin/", "customer-a", "admin-xshell-x-identity@customer-a"],
        ["vault", "/a@b", "work", "a%40b-xshell-vault@work"],
        ["vault", "/a%40b", "work", "a%2540b-xshell-vault@work"],
        ["profiles", "/", undefined, "xshell-profiles"],
        ["profiles", "/admin/", undefined, "admin-xshell-profiles"]
    ]) assert.equal(indexedDBName(service, path, profile), expected);
});

test("IndexedDB service names cannot disguise a profile suffix or application mount", () => {
    for (const service of ["vault@work", "xshell-vault", "vault-xshell-vault", "", " ", 42]) {
        assert.throws(() => indexedDBName(service, "/"), /Database service/);
        assert.throws(() => indexedDBName(service, "/", "work"), /Database service/);
    }
    assert.equal(indexedDBName("logs:custom", "/"), "xshell-logs:custom");
});

test("combineUrls resolves colons in query and fragment references relatively", () => {
    assert.equal(combineUrls("/pages/current.js", "details?time=10:30"), "/pages/details?time=10:30");
    assert.equal(combineUrls("/pages/current.js", "details#section:advanced"), "/pages/details#section:advanced");
});
