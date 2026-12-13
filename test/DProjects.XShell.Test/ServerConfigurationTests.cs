using DProjects.XShell.Middlewares;
using System.Text.Json;
using DProjects.Fs.Http;
using DProjects.XShell.Configuration;
using DProjects.XShell.Endpoints;
using DProjects.XShell.Services;

namespace DProjects.XShell.Test {

    // Verifies private configuration loading, option binding, environment references, and physical path resolution.
    public sealed class ServerConfigurationTests {

        // inner classes
        private sealed class EnumOptions {
            public Features Features { get; init; }
        }

        private sealed class ConfigFile : IDisposable {
            private readonly string mPath;

            public ConfigFile(string content) {
                Directory = System.IO.Directory.CreateTempSubdirectory("xshell-server-config-").FullName;
                mPath = Path.Combine(Directory, "server.jsonc");
                File.WriteAllText(mPath, content);
            }

            public string Directory { get; }

            public async Task<ServerConfiguration> LoadAsync() {
                // Read the load async from the fixture's output.
                return (await ServerConfigurationLoader.LoadAsync(mPath, TestContext.Current.CancellationToken)).Configuration;
            }
            public void Dispose() {
                // Delete the fixture's temporary files when it leaves scope.
                System.IO.Directory.Delete(Directory, recursive: true);
            }
        }

        // methods
        [Theory]
        [InlineData("https://example.test/server.jsonc")]
        [InlineData("file:///etc/server.jsonc")]
        [InlineData("provider+v1.0:server.jsonc")]
        public async Task PhysicalPaths_RejectSchemePrefixes(string path) {
            // Both callers reject schemes while retaining their own diagnostics.
            var fileError = await Assert.ThrowsAsync<ServerConfigurationException>(() =>
                ServerConfigurationLoader.LoadAsync(path, TestContext.Current.CancellationToken));
            Assert.Equal("--config must specify a valid filesystem path.", fileError.Message);

            var directoryError = Assert.Throws<ArgumentException>("directory", () =>
                PhysicalPaths.ResolvePhysicalDirectory(path, Path.GetTempPath()));
            Assert.StartsWith("Expected a physical directory.", directoryError.Message);
        }
        [Theory]
        [InlineData("C:/server.jsonc", true)]
        [InlineData(@"C:\server.jsonc", true)]
        [InlineData("C:server.jsonc", false)]
        public void PhysicalPaths_RecognizeRootedDrivePathsOnlyOnWindows(string path, bool rooted) {
            // Drive-relative paths still match the scheme prefix on Windows.
            Assert.Equal(!(rooted && OperatingSystem.IsWindows()), PhysicalPaths.HasUriScheme(path));
        }
        [Fact]
        public async Task PhysicalPaths_AllowEmbeddedSchemeMarkerOnlyForConfigFilesOnUnix() {
            // Verify that Unix configuration paths can contain a literal colon without treating it as a scheme.
            Assert.SkipWhen(OperatingSystem.IsWindows(), "Windows does not support colons in directory names.");
            using var workspace = new ConfigFile("{}");
            var directory = System.IO.Directory.CreateDirectory(Path.Combine(workspace.Directory, "local:"));
            var file = Path.Combine(directory.FullName, "server.jsonc");
            await File.WriteAllTextAsync(file, "{}", TestContext.Current.CancellationToken);

            // An embedded marker is a valid Unix file path after normalization.
            var (_, context) = await ServerConfigurationLoader.LoadAsync(directory.FullName + "//server.jsonc", TestContext.Current.CancellationToken);
            Assert.Equal(file, context.SelectedPath);
            var directoryError = Assert.Throws<ArgumentException>("directory", () =>
                PhysicalPaths.ResolvePhysicalDirectory(directory.FullName + "//", workspace.Directory));
            Assert.StartsWith("Expected a physical directory.", directoryError.Message);
        }
        [Fact]
        public void Deserialize_BindsCombinedFlagsFromCaseInsensitiveNames() {
            // Exercise the same enum binding with an options type unrelated to filesystem permissions.
            var json = JsonSerializer.SerializeToElement(new { features = "metadata, READ" });
            var options = (EnumOptions)ServerConfigurationLoader.Deserialize(json, typeof(EnumOptions));

            Assert.Equal(Features.Metadata | Features.Read, options.Features);
        }
        [Fact]
        public async Task LoadAsync_ReadsJsoncAndPreservesHostAndXShellSettings() {
            // Exercise the file representation of the existing hosting options.
            using var file = new ConfigFile("""
                {
                    // JSONC allows comments and trailing commas.
                    "server": { "environment": "Custom" },
                    "middlewares": [{
                        "handler": "DProjects.XShell.Middlewares.AppMiddleware",
                        "path": "/demo",
                        "options": {
                            "module": "module:x-demo:^0.9.0", "description": "Demo",
                            "params": { "tenant": "North", "mode": "a=b", },
                            "repositories": ["./catalog/index.json", "https://example.test/index.json"],
                            "contentSecurityPolicy": "default-src 'none'", "unhandledPrefixes": ["/external/"],
                            "xshell": { "services": {
                                "navigation": { "options": { "mode": "hash" } },
                                "temp": { "options": { "providers": { "default": { "options": { "url": "/custom-uploads" } } } } }
                            } }
                        }
                    }],
                    "endpoints": [{
                        "handler": "DProjects.XShell.Endpoints.FilesystemEndpoint",
                        "path": "/demo/documents",
                        "authorization": "Docs", "openApi": true,
                        "options": {
                            "filesystemUrl": "file:///data/documents", "filesystemPath": "/public/", "mode": "readWrite",
                            "allowIfNotModifiedHeader": false, "allowDefaultDocument": true
                        }
                    }],
                }
                """);

            var config = await file.LoadAsync();

            var app = (AppMiddleware.Options)ServerConfigurationLoader.Deserialize(config.Middlewares[0].Options, typeof(AppMiddleware.Options));
            Assert.Equal("module:x-demo:^0.9.0", app.Module);
            Assert.Equal("/demo", config.Middlewares[0].Path);
            Assert.Equal("Demo", app.Description);
            Assert.Equal("North", app.Params["tenant"]);
            Assert.Equal("a=b", app.Params["mode"]);
            Assert.Equal(["./catalog/index.json", "https://example.test/index.json"], app.Repositories);
            Assert.Equal("Custom", config.Server.Environment);
            var services = app.XShell["services"];
            Assert.Equal("hash", services.GetProperty("navigation").GetProperty("options").GetProperty("mode").GetString());
            Assert.Equal("/custom-uploads", services.GetProperty("temp").GetProperty("options").GetProperty("providers")
                .GetProperty("default").GetProperty("options").GetProperty("url").GetString());
            Assert.Equal("default-src 'none'", app.ContentSecurityPolicy);
            Assert.Equal(["/external/"], app.UnhandledPrefixes);
            var declaration = Assert.Single(config.Endpoints);
            var filesystemOptions = (FilesystemEndpoint.Options)ServerConfigurationLoader.Deserialize(declaration.Options, typeof(FilesystemEndpoint.Options));
            Assert.Equal("file:///data/documents", filesystemOptions.FilesystemUrl);
            Assert.Equal("/public/", filesystemOptions.FilesystemPath);
            Assert.Equal("/demo/documents", declaration.Path);
            Assert.Equal(FilesystemHttpEndpoint.Modes.ReadWrite, filesystemOptions.Mode);
            Assert.Equal("Docs", declaration.Authorization);
            Assert.True(declaration.OpenApi);
            Assert.False(filesystemOptions.AllowIfNotModifiedHeader);
            Assert.True(filesystemOptions.AllowDefaultDocument);
        }
        [Fact]
        public async Task LoadAsync_AllowsAnEmptyServerConfiguration() {
            // Verify that the configuration loader allows an empty server configuration.
            using var file = new ConfigFile("{}");
            var config = await file.LoadAsync();
            Assert.Null(config.Server.Environment);
            Assert.Empty(config.Middlewares);
        }
        [Fact]
        public async Task LoadAsync_ExpandsEnvironmentReferencesOnceAsStringData() {
            // Verify that the configuration loader expands environment references once as string data.
            var name = "XSHELL_TEST_" + Guid.NewGuid().ToString("N");
            const string value = "text with \"quotes\" and ${env:OTHER_VARIABLE}";
            Environment.SetEnvironmentVariable(name, value);
            try {
                using var file = new ConfigFile($$"""
                    {

                        "endpoints": [{ "handler": "DProjects.XShell.Endpoints.FilesystemEndpoint", "path": "/filesystems",
                            "options": { "filesystemUrl": "provider:${env:{{name}}}", "filesystemPath": "/" } }]
                    }
                    """);

                var config = await file.LoadAsync();

                var declaration = Assert.Single(config.Endpoints);
                var filesystemOptions = (FilesystemEndpoint.Options)ServerConfigurationLoader.Deserialize(declaration.Options, typeof(FilesystemEndpoint.Options));
                Assert.Equal("provider:" + value, filesystemOptions.FilesystemUrl);
                Assert.Equal(FilesystemHttpEndpoint.Modes.ReadOnly, filesystemOptions.Mode);
                Assert.Null(declaration.Authorization);
                Assert.True(filesystemOptions.AllowIfNotModifiedHeader);
                Assert.False(filesystemOptions.AllowDefaultDocument);
            } finally {
                Environment.SetEnvironmentVariable(name, null);
            }
        }
        [Fact]
        public async Task LoadAsync_IdentifiesMissingEnvironmentVariableAndField() {
            // Verify that the configuration loader identifies missing environment variable and field.
            var name = "XSHELL_TEST_MISSING_" + Guid.NewGuid().ToString("N");
            using var file = new ConfigFile($$"""
                { "server": { "environment": "${env:{{name}}}" } }
                """);

            var exception = await Assert.ThrowsAsync<ServerConfigurationException>(() => file.LoadAsync());

            Assert.Contains("$.server.environment", exception.Message);
            Assert.Contains(name, exception.Message);
        }
        [Theory]
        [InlineData("""{"app":{"module":"sensitive"}}""", "$.app")]
        [InlineData("""{"overrides":{"services.temp.options.providers.default.options.url":"sensitive"}}""", "$.overrides")]
        [InlineData("""{"server":{"contentSecurityPolicy":"sensitive"}}""", "$.server.contentSecurityPolicy")]
        [InlineData("""{"server":{"unhandledPrefixes":["/sensitive"]}}""", "$.server.unhandledPrefixes")]
        [InlineData("{", "Invalid JSONC")]
        [InlineData("{\"app\":{},\"app\":{}}", "duplicate property")]
        [InlineData("[]", "JSON object")]
        [InlineData("{\"shares\":{}}", "$.shares")]
        [InlineData("{\"temp\":{}}", "$.temp")]
        [InlineData("{\"$schema\":\"sensitive\"}", "$.$schema")]
        [InlineData("{\"services\":{}}", "$.services")]
        [InlineData("{\"middlewares\":{}}", "$.middlewares")]
        [InlineData("{\"middlewares\":null}", "$.middlewares")]
        [InlineData("{\"middlewares\":[null]}", "middlewares[0] must be an object")]
        [InlineData("{\"middlewares\":[42]}", "$.middlewares[0]")]
        [InlineData("{\"middlewares\":[{}]}", "middlewares[0].handler")]
        [InlineData("{\"middlewares\":[{\"implementation\":\"Example\"}]}", "$.middlewares[0].implementation")]
        [InlineData("{\"middlewares\":[{\"handler\":\" \"}]}", "middlewares[0].handler")]
        [InlineData("{\"middlewares\":[{\"handler\":42}]}", "$.middlewares[0].handler")]
        [InlineData("{\"middlewares\":[{\"handler\":\"Example\",\"options\":[]} ]}", "middlewares[0].options")]
        [InlineData("{\"middlewares\":[{\"handler\":\"Example\",\"options\":null}]}", "middlewares[0].options")]
        [InlineData("{\"middlewares\":[{\"handler\":\"Example\",\"enabled\":true}]}", "$.middlewares[0].enabled")]
        public async Task Configuration_RejectsInvalidDeclarationsWithoutEchoingValues(string json, string error) {
            // Verify that configuration rejects invalid declarations without echoing values.
            using var file = new ConfigFile(json);

            var exception = await Assert.ThrowsAsync<ServerConfigurationException>(async () =>
                MiddlewareRegistration.Prepare((await file.LoadAsync()).Middlewares));

            Assert.Contains(error, exception.Message);
            Assert.DoesNotContain("sensitive", exception.Message);
        }
        [Fact]
        public async Task LoadAsync_PreservesMiddlewareOrderDuplicatesAndOpaqueOptions() {
            // Declarations are data and can name implementations that are unavailable at runtime.
            using var file = new ConfigFile("""
                {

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
            // Verify that the configuration loader preserves authored middleware paths.
            using var file = new ConfigFile("""
                {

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
        public async Task Configuration_RejectsInvalidMiddlewareMountPaths(string pathJson) {
            // Verify that configuration rejects invalid middleware mount paths.
            using var file = new ConfigFile($$"""
                {

                    "middlewares": [
                        { "handler": "Example" },
                        { "handler": "Example", "path": {{pathJson}} }
                    ]
                }
                """);

            var exception = await Assert.ThrowsAsync<ServerConfigurationException>(async () =>
                MiddlewareRegistration.Prepare((await file.LoadAsync()).Middlewares));

            Assert.Contains("middlewares[1].path", exception.Message);
            Assert.DoesNotContain("sensitive", exception.Message);
        }

        [Flags]
        private enum Features { Read = 1, Metadata = 2 }
    }
}
