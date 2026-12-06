import assert from "node:assert/strict";
import test from "node:test";

import {combineUrls, normalizeUrlPrefix} from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/utils/urls.js";
import {indexedDBName, opfsDirectoryName} from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/utils/storage-names.js";

test("URL prefixes normalize while preserving pathname encoding", () => {
    // Cover root, trailing-slash, nested, escaped, and complete URL inputs with one shared convention.
    for (const value of ["", "/"]) assert.equal(normalizeUrlPrefix(value), "/");
    for (const value of ["/admin", "/admin/"]) assert.equal(normalizeUrlPrefix(value), "/admin/");
    assert.equal(normalizeUrlPrefix("/company/admin/"), "/company/admin/");
    assert.equal(normalizeUrlPrefix("/company%20name/admin%2Ftools"), "/company%20name/admin%2Ftools/");
    assert.equal(normalizeUrlPrefix("https://example.test/projects/?view=all#summary"), "/projects/");
});

test("combineUrls preserves URI scheme-qualified targets", () => {
    for (const target of ["https://example.test/foo", "mailto:test@example.com", "data:text/plain,test", "custom:resource"]) {
        assert.equal(combineUrls("/pages/current.js", target), target);
    }
});

test("IndexedDB names preserve mount paths and append only non-default profile IDs", () => {
    for (const [service, path, profile, expected] of [
        ["preferences", "/", "default", "xshell-preferences"],
        ["preferences", "", undefined, "xshell-preferences"],
        ["preferences", "/", "work", "xshell-preferences@work"],
        ["vault", "/", "default", "xshell-vault"],
        ["vault", "/", "work", "xshell-vault@work"],
        ["logs", "/", "development", "xshell-logs@development"],
        ["preferences", "/admin", undefined, "/admin:xshell-preferences"],
        ["preferences", "/admin/", "default", "/admin:xshell-preferences"],
        ["vault", "/admin", "work", "/admin:xshell-vault@work"],
        ["vault", "/admin/", "work", "/admin:xshell-vault@work"],
        ["logs", "https://example.test/admin/?view=all#summary", "work", "/admin:xshell-logs@work"],
        ["vault", "/apps/demo/", "work", "/apps/demo:xshell-vault@work"],
        ["vault", "/apps-demo/", "work", "/apps-demo:xshell-vault@work"],
        ["vault", "/path/to/root/app/", "work", "/path/to/root/app:xshell-vault@work"],
        ["vault", "/apps//demo/", "work", "/apps//demo:xshell-vault@work"],
        ["profiles", "/", undefined, "xshell-profiles"],
        ["profiles", "/admin/", undefined, "/admin:xshell-profiles"],
        ["profiles", "/apps/demo/", undefined, "/apps/demo:xshell-profiles"]
    ]) assert.equal(indexedDBName(service, path, profile), expected);
});

test("IndexedDB names escape structural characters without collapsing existing URL escapes", () => {
    for (const [path, expected] of [
        ["/a@b", "/a%40b:xshell-vault@work"],
        ["/a%40b", "/a%2540b:xshell-vault@work"],
        ["/a:xshell-vault", "/a%3Axshell-vault:xshell-vault@work"],
        ["/a%3Axshell-vault", "/a%253Axshell-vault:xshell-vault@work"],
        ["/encoded%20path", "/encoded%2520path:xshell-vault@work"],
        ["/apps%2Fdemo", "/apps%252Fdemo:xshell-vault@work"]
    ]) assert.equal(indexedDBName("vault", path, "work"), expected);
});

test("IndexedDB service names cannot disguise a profile suffix or application mount", () => {
    for (const service of ["vault@work", "logs:custom", "/apps:xshell-vault", "apps/demo", "", " ", 42]) {
        assert.throws(() => indexedDBName(service, "/"), /Database service/);
        assert.throws(() => indexedDBName(service, "/", "work"), /Database service/);
    }
    assert.equal(indexedDBName("vault-xshell-vault", "/"), "xshell-vault-xshell-vault");
});

test("OPFS uses a single collision-safe segment scoped by normalized mount and immutable profile ID", () => {
    // Keep normalized aliases equal, while distinguishing encoded separators and namespace delimiters.
    for (const [path, profile, expected] of [
        ["", undefined, "xshell-opfs"],
        ["/", "default", "xshell-opfs"],
        ["/", "work", "xshell-opfs@work"],
        ["/", "development", "xshell-opfs@development"],
        ["/admin/", "default", "%2Fadmin:xshell-opfs"],
        ["/admin", "work", "%2Fadmin:xshell-opfs@work"],
        ["https://example.test/admin/child/../?query#fragment", "work", "%2Fadmin:xshell-opfs@work"],
        ["/apps/demo/", "work", "%2Fapps%2Fdemo:xshell-opfs@work"],
        ["/apps\\demo/", "work", "%2Fapps%2Fdemo:xshell-opfs@work"],
        ["/apps%2Fdemo/", "work", "%2Fapps%252Fdemo:xshell-opfs@work"],
        ["/apps%5Cdemo/", "work", "%2Fapps%255Cdemo:xshell-opfs@work"],
        ["/a:@%/", "work", "%2Fa%3A%40%25:xshell-opfs@work"],
        ["/a%3A%40%25/", "work", "%2Fa%253A%2540%2525:xshell-opfs@work"],
        ["/a*|b", undefined, "%2Fa%2A%7Cb:xshell-opfs"],
        ["/..", undefined, "xshell-opfs"]
    ]) {
        const name = opfsDirectoryName(path, profile);
        assert.equal(name, expected);
        assert.doesNotMatch(name, /[/\\]|^\.{0,2}$/u);
    }
    for (const id of ["Work", "work/..", "..", "a@b", "a:b", "", null]) {
        assert.throws(() => opfsDirectoryName("/", id), /profile ID/i);
    }
});

test("combineUrls resolves colons in query and fragment references relatively", () => {
    assert.equal(combineUrls("/pages/current.js", "details?time=10:30"), "/pages/details?time=10:30");
    assert.equal(combineUrls("/pages/current.js", "details#section:advanced"), "/pages/details#section:advanced");
});
