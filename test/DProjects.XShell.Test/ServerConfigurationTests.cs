using System.Text.Json;
using DProjects.Fs.Http;
using DProjects.XShell.Services;

namespace DProjects.XShell.Test {

    public sealed class ServerConfigurationTests {

        [Fact]
        public void Deserialize_BindsCombinedFlagsFromCaseInsensitiveNames() {
            // Exercise the same enum binding with an options type unrelated to filesystem permissions.
            var json = JsonSerializer.SerializeToElement(new { features = "metadata, READ" });
            var options = (EnumOptions)ServerConfigurationLoader.Deserialize(json, typeof(EnumOptions));

            Assert.Equal(Features.Metadata | Features.Read, options.Features);
        }

        [Fact]
        public async Task LoadAsync_ReadsJsoncAndPreservesHostAndClientSettings() {
            // Exercise the file representation of the existing hosting options.
            using var file = new ConfigFile("""
                {
                    // JSONC allows comments and trailing commas.
                    "app": {
                        "module": "module:x-demo:^0.9.0", "basePath": "/demo", "description": "Demo",
                        "params": { "tenant": "North", "mode": "a=b", }, "sources": ["./catalog/index.json", "https://example.test/index.json"],
                    },
                    "server": { "environment": "Custom", "contentSecurityPolicy": "default-src 'none'", "unhandledPrefixes": ["/external/"] },
                    "middlewares": [{
                        "handler": "DProjects.Fs.Http.FilesystemHttpMiddleware, DProjects.Fs.Http",
                        "path": "/demo/documents",
                        "options": {
                            "filesystemUrl": "file:///data/documents", "filesystemPath": "/public/", "mode": "readWrite",
                            "authorizationPolicy": "Docs", "allowAnonymous": true, "allowIfNotModifiedHeader": false, "allowDefaultDocument": true
                        }
                    }],
                    "overrides": { "services.navigation.options.mode": "hash", "services.temp.options.url": "/custom-uploads" },
                }
                """);

            var config = await file.LoadAsync();

            Assert.Equal("module:x-demo:^0.9.0", config.App.Module);
            Assert.Equal("/demo", config.App.BasePath);
            Assert.Equal("Demo", config.App.Description);
            Assert.Equal("North", config.App.Params["tenant"]);
            Assert.Equal("a=b", config.App.Params["mode"]);
            Assert.Equal(["./catalog/index.json", "https://example.test/index.json"], config.App.Sources);
            Assert.Equal("Custom", config.Server.Environment);
            Assert.Equal("default-src 'none'", config.Server.ContentSecurityPolicy);
            Assert.Equal(["/external/"], config.Server.UnhandledPrefixes);
            var declaration = Assert.Single(config.Middlewares);
            var filesystemOptions = (FilesystemHttpMiddleware.Options)ServerConfigurationLoader.Deserialize(declaration.Options, typeof(FilesystemHttpMiddleware.Options));
            Assert.Equal("file:///data/documents", filesystemOptions.FilesystemUrl);
            Assert.Equal("/public/", filesystemOptions.FilesystemPath);
            Assert.Equal("/demo/documents", declaration.Path);
            Assert.Equal(FilesystemHttpMiddleware.Modes.ReadWrite, filesystemOptions.Mode);
            Assert.Equal("Docs", filesystemOptions.AuthorizationPolicy);
            Assert.True(filesystemOptions.AllowAnonymous);
            Assert.False(filesystemOptions.AllowIfNotModifiedHeader);
            Assert.True(filesystemOptions.AllowDefaultDocument);
            Assert.Equal("hash", config.Overrides["services.navigation.options.mode"]);
            Assert.Equal("/custom-uploads", config.Overrides["services.temp.options.url"]);
        }

        [Theory]
        [InlineData("")]
        [InlineData("/demo")]
        public async Task LoadAsync_DerivesDefaults(string basePath) {
            using var file = new ConfigFile($$"""
                { "app": { "module": "module:x-demo:latest", "basePath": "{{basePath}}", "sources": ["./repository/index.json"] } }
                """);

            var config = await file.LoadAsync();

            Assert.Equal(["./repository/index.json"], config.App.Sources);
            Assert.Empty(config.App.Params);
            Assert.Empty(config.App.Description);
            Assert.Null(config.Server.Environment);
            Assert.Equal(new Extensions.ServerConfig().ContentSecurityPolicy, config.Server.ContentSecurityPolicy);
            Assert.Equal(["/_", "/api", "/temp", "/filesystems"], config.Server.UnhandledPrefixes);
            Assert.Empty(config.Middlewares);
            Assert.Empty(config.Overrides);
        }

        [Fact]
        public async Task LoadAsync_ExpandsEnvironmentReferencesOnceAsStringData() {
            var name = "XSHELL_TEST_" + Guid.NewGuid().ToString("N");
            const string value = "text with \"quotes\" and ${env:OTHER_VARIABLE}";
            Environment.SetEnvironmentVariable(name, value);
            try {
                using var file = new ConfigFile($$"""
                    {
                        "app": { "module": "module:x-demo:0.9.0", "sources": ["/repository/index.json"] },
                        "middlewares": [{ "handler": "DProjects.Fs.Http.FilesystemHttpMiddleware, DProjects.Fs.Http", "path": "/filesystems",
                            "options": { "filesystemUrl": "provider:${env:{{name}}}", "filesystemPath": "/" } }]
                    }
                    """);

                var config = await file.LoadAsync();

                var declaration = Assert.Single(config.Middlewares);
                var filesystemOptions = (FilesystemHttpMiddleware.Options)ServerConfigurationLoader.Deserialize(declaration.Options, typeof(FilesystemHttpMiddleware.Options));
                Assert.Equal("provider:" + value, filesystemOptions.FilesystemUrl);
                Assert.Equal(FilesystemHttpMiddleware.Modes.ReadOnly, filesystemOptions.Mode);
                Assert.False(filesystemOptions.AllowAnonymous);
                Assert.True(filesystemOptions.AllowIfNotModifiedHeader);
                Assert.False(filesystemOptions.AllowDefaultDocument);
            } finally {
                Environment.SetEnvironmentVariable(name, null);
            }
        }

        [Fact]
        public async Task LoadAsync_IdentifiesMissingEnvironmentVariableAndField() {
            var name = "XSHELL_TEST_MISSING_" + Guid.NewGuid().ToString("N");
            using var file = new ConfigFile($$"""
                { "app": { "module": "${env:{{name}}}" } }
                """);

            var exception = await Assert.ThrowsAsync<ServerConfigurationException>(() => file.LoadAsync());

            Assert.Contains("$.app.module", exception.Message);
            Assert.Contains(name, exception.Message);
        }

        [Theory]
        [InlineData("""{"app":{"module":"module:x-demo:0.9.0"}}""", "app.sources")]
        [InlineData("""{"app":{"module":"module:x-demo:0.9.0","sources":[]}}""", "app.sources")]
        [InlineData("""{"app":{"module":"module:x-demo:0.9.0","sources":["  "]}}""", "app.sources")]
        [InlineData("{", "Invalid JSONC")]
        [InlineData("{\"app\":{},\"app\":{}}", "duplicate property")]
        [InlineData("[]", "JSON object")]
        [InlineData("{}", "app is required")]
        [InlineData("{\"app\":{\"module\":\"module:x-demo:0.9.0\"},\"shares\":{}}", "$.shares")]
        [InlineData("{\"app\":{\"module\":\"module:x-demo:0.9.0\"},\"temp\":{}}", "$.temp")]
        [InlineData("{\"$schema\":\"sensitive\",\"app\":{\"module\":\"module:x-demo:0.9.0\"}}", "$.$schema")]
        [InlineData("{\"app\":{}}", "app.module")]
        [InlineData("{\"app\":{\"module\":\"https://sensitive\"}}", "app.module")]
        [InlineData("{\"app\":{\"module\":\"module:x-demo:0.9.0\",\"typo\":\"sensitive\"}}", "$.app.typo")]
        [InlineData("{\"app\":{\"module\":\"module:x-demo:0.9.0\",\"basePath\":\"/demo/\"}}", "app.basePath")]
        [InlineData("{\"app\":{\"module\":\"module:x-demo:0.9.0\",\"sources\":[\"file:///sensitive/index.json\"]}}", "app.sources[0]")]
        [InlineData("{\"app\":{\"module\":\"module:x-demo:0.9.0\",\"sources\":[\"/repository/index.json\"]},\"overrides\":{\"app.module\":\"sensitive\"}}", "overrides")]
        [InlineData("{\"app\":{\"module\":\"module:x-demo:0.9.0\"},\"services\":{}}", "$.services")]
        [InlineData("{\"app\":{\"module\":\"module:x-demo:0.9.0\"},\"middlewares\":{}}", "$.middlewares")]
        [InlineData("{\"app\":{\"module\":\"module:x-demo:0.9.0\"},\"middlewares\":null}", "$.middlewares")]
        [InlineData("{\"app\":{\"module\":\"module:x-demo:0.9.0\"},\"middlewares\":[null]}", "middlewares[0] must be an object")]
        [InlineData("{\"app\":{\"module\":\"module:x-demo:0.9.0\"},\"middlewares\":[42]}", "$.middlewares[0]")]
        [InlineData("{\"app\":{\"module\":\"module:x-demo:0.9.0\"},\"middlewares\":[{}]}", "middlewares[0].handler")]
        [InlineData("{\"app\":{\"module\":\"module:x-demo:0.9.0\"},\"middlewares\":[{\"implementation\":\"Example\"}]}", "$.middlewares[0].implementation")]
        [InlineData("{\"app\":{\"module\":\"module:x-demo:0.9.0\"},\"middlewares\":[{\"handler\":\" \"}]}", "middlewares[0].handler")]
        [InlineData("{\"app\":{\"module\":\"module:x-demo:0.9.0\"},\"middlewares\":[{\"handler\":42}]}", "$.middlewares[0].handler")]
        [InlineData("{\"app\":{\"module\":\"module:x-demo:0.9.0\"},\"middlewares\":[{\"handler\":\"Example\",\"options\":[]} ]}", "middlewares[0].options")]
        [InlineData("{\"app\":{\"module\":\"module:x-demo:0.9.0\"},\"middlewares\":[{\"handler\":\"Example\",\"options\":null}]}", "middlewares[0].options")]
        [InlineData("{\"app\":{\"module\":\"module:x-demo:0.9.0\"},\"middlewares\":[{\"handler\":\"Example\",\"enabled\":true}]}", "$.middlewares[0].enabled")]
        public async Task LoadAsync_RejectsInvalidConfigurationWithoutEchoingValues(string json, string error) {
            using var file = new ConfigFile(json);

            var exception = await Assert.ThrowsAsync<ServerConfigurationException>(() => file.LoadAsync());

            Assert.Contains(error, exception.Message);
            Assert.DoesNotContain("sensitive", exception.Message);
        }

        [Fact]
        public async Task LoadAsync_PreservesMiddlewareOrderDuplicatesAndOpaqueOptions() {
            // Declarations are data and can name implementations that are unavailable at runtime.
            using var file = new ConfigFile("""
                {
                    "app": { "module": "module:x-demo:0.9.0", "sources": ["/repository/index.json"] },
                    "middlewares": [
                        { "handler": "Example.First", "options": { "path": "./temp", "data": [42, "${env:}"], }, },
                        { "handler": "Example.Second" },
                        { "handler": "Example.First", "options": { "custom": true } },
                    ],
                }
                """);

            var config = await file.LoadAsync();

            Assert.Equal(["Example.First", "Example.Second", "Example.First"], config.Middlewares.Select(item => item.Handler));
            Assert.Equal("./temp", config.Middlewares[0].Options.GetProperty("path").GetString());
            Assert.Equal("${env:}", config.Middlewares[0].Options.GetProperty("data")[1].GetString());
            Assert.Equal("{}", config.Middlewares[1].Options.GetRawText());
            Assert.True(config.Middlewares[2].Options.GetProperty("custom").GetBoolean());
        }

        [Fact]
        public async Task LoadAsync_PreservesAuthoredMiddlewarePaths() {
            using var file = new ConfigFile("""
                {
                    "app": { "module": "module:x-demo:0.9.0", "sources": ["/repository/index.json"] },
                    "middlewares": [
                        { "handler": "Example" },
                        { "handler": "Example", "path": "" },
                        { "handler": "Example", "path": "/" },
                        { "handler": "Example", "path": "/Filesystems/Documents" }
                    ]
                }
                """);

            var config = await file.LoadAsync();

            Assert.Equal(["", "", "/", "/Filesystems/Documents"], config.Middlewares.Select(item => item.Path));
        }

        [Theory]
        [InlineData("\"sensitive-relative\"")]
        [InlineData("\"/temp/\"")]
        [InlineData("\"/temp//data\"")]
        [InlineData("\"//temp\"")]
        [InlineData("\"/temp/./data\"")]
        [InlineData("\"/temp/..\"")]
        [InlineData("\"/temp?q=sensitive\"")]
        [InlineData("\"/temp#sensitive\"")]
        [InlineData("\"/temp\\\\data\"")]
        [InlineData("\"/sensitive data\"")]
        [InlineData("false")]
        [InlineData("null")]
        public async Task LoadAsync_RejectsInvalidMiddlewareMountPaths(string pathJson) {
            using var file = new ConfigFile($$"""
                {
                    "app": { "module": "module:x-demo:0.9.0", "sources": ["/repository/index.json"] },
                    "middlewares": [
                        { "handler": "Example" },
                        { "handler": "Example", "path": {{pathJson}} }
                    ]
                }
                """);

            var exception = await Assert.ThrowsAsync<ServerConfigurationException>(() => file.LoadAsync());

            Assert.Contains("middlewares[1].path", exception.Message);
            Assert.DoesNotContain("sensitive", exception.Message);
        }

        [Fact]
        public async Task LoadAsync_RejectsConfigurationInThePublicResourceTree() {
            var path = Path.Combine(Extensions.GetResourcePath(true), "x-demo", "manifest.jsonc");

            var exception = await Assert.ThrowsAsync<ServerConfigurationException>(() =>
                ServerConfigurationLoader.LoadAsync(path, TestContext.Current.CancellationToken));

            Assert.Contains("outside the public", exception.Message);
        }

        [Flags]
        private enum Features { Read = 1, Metadata = 2 }

        private sealed class EnumOptions {
            public Features Features { get; init; }
        }

        private sealed class ConfigFile : IDisposable {

            public string Directory { get; }
            private readonly string mPath;

            public ConfigFile(string content) {
                Directory = System.IO.Directory.CreateTempSubdirectory("xshell-server-config-").FullName;
                mPath = Path.Combine(Directory, "server.jsonc");
                File.WriteAllText(mPath, content);
            }
            public async Task<Extensions.Configuration> LoadAsync() => (await ServerConfigurationLoader.LoadAsync(mPath, TestContext.Current.CancellationToken)).Configuration;
            public void Dispose() => System.IO.Directory.Delete(Directory, recursive: true);
        }
    }
}
