using DProjects.XShell.Middlewares;
using System.Reflection;
using System.Net;
using System.Security.Cryptography;
using System.Security.Cryptography.X509Certificates;
using System.Text.Json;
using System.Text.Json.Nodes;

using DProjects.XShell.Services;
using DProjects.XShell.Services.Modules;
using DProjects.XShell.Services.Packaging;

namespace DProjects.XShell.Test {

    // Runs packed applications through the real browser bootstrap and Service Worker.
    public sealed class ProductionRuntimeTests {

        // methods
        [Fact]
        public Task PackedCookbookRunsWithTheRealBootstrapAndServiceWorker() {
            // Launch the packed Cookbook through the real bootstrap and Service Worker.
            return RunProductionRuntimeAsync("cookbook");
        }
        [Fact]
        public Task PackedVersionedBootstrapStartsOnStaticMounts() {
            // Verify physical Bootstrap startup at root, nested and cross-origin mounts.
            return RunProductionRuntimeAsync("bootstrap");
        }
        [Fact]
        public Task PackedVersionedBootstrapVerifiesExecutableIntegrityInFirefox() {
            // Exercise the native Firefox module preload, fresh import and cached-response integrity paths.
            return RunProductionRuntimeAsync("bootstrap-firefox");
        }
        [Fact]
        public Task DevelopmentCookbookUsesTheConfiguredFilesystemEndpoint() {
            // Launch the development Cookbook and use its HTTP provider against the configured filesystem.
            return RunProductionRuntimeAsync("development-filesystem");
        }
        [Fact]
        public Task DevelopmentCookbookUsesNamedTempProviders() {
            // Exercise independent lazy discovery and both native Temp endpoints in the development Cookbook.
            return RunProductionRuntimeAsync("development-temp");
        }
        [Fact]
        public Task DevelopmentAppUsesXWithoutTemp() {
            // Launch a minimal application with the real x module and exercise a button without Temp.
            return RunProductionRuntimeAsync("development-without-temp");
        }
        [Fact]
        public Task PackedCookbookUsesNamedTempProviders() {
            // Load the HTTP provider from verified packed assets and exercise both native Temp endpoints.
            return RunProductionRuntimeAsync("production-temp");
        }
        [Fact]
        public Task AccountsServiceWorksInDevelopmentAndProduction() {
            // Exercise the configured Accounts singleton and Cookbook Page in live and packed applications.
            return RunProductionRuntimeAsync("accounts");
        }
        [Fact]
        public Task PackedModuleIndexesUseNativeFetchIntegrity() {
            // Exercise native Fetch integrity when loading production module indexes.
            return RunProductionRuntimeAsync("module-index-integrity");
        }
        [Fact]
        public Task PackedZipsVerifyNetworkAndCachedBytes() {
            // Exercise ZIP integrity verification for both network and cached bytes.
            return RunProductionRuntimeAsync("zip-integrity");
        }
        [Fact]
        public Task PackedChartsRenderInTheCookbook() {
            // Check that the packaged Cookbook renders its charts in the browser.
            return RunProductionRuntimeAsync("charts");
        }
        [Fact]
        public Task PackedProfilesUseIndependentCompositionsWithOneServiceWorker() {
            // Verify that two profile compositions can share a Service Worker without sharing state.
            return RunProductionRuntimeAsync("profiles");
        }
        [Fact]
        public Task PackedIdentityAndVaultPreferencesUseTheRealRuntime() {
            // Exercise identity and vault preferences through the production browser runtime.
            return RunProductionRuntimeAsync("identity-preferences");
        }
        [Fact]
        public Task PackedIdentityAndVaultPreferencesRenderInFirefox() {
            // Exercise the packaged identity and vault preference pages in Firefox.
            return RunProductionRuntimeAsync("identity-preferences-firefox");
        }
        [Fact]
        public Task PackedFilesystemsUseVaultConnectionReferences() {
            // Verify that packed filesystem configuration resolves credentials through vault references.
            return RunProductionRuntimeAsync("filesystem-authentication");
        }

        // methods private
        private static async Task RunProductionRuntimeAsync(string scenario) {
            // Run a packed repository scenario through the production bootstrap in its native browser.

            // Select the native browser required by the scenario.
            var browser = scenario.EndsWith("-firefox", StringComparison.Ordinal) ? "XSHELL_TEST_FIREFOX" : "XSHELL_TEST_BROWSER";
            Assert.SkipWhen(string.IsNullOrWhiteSpace(Environment.GetEnvironmentVariable(browser)), $"Set {browser} to a browser executable.");
            var token = TestContext.Current.CancellationToken;
            var assembly = typeof(XShellExtensions).Assembly;
            var project = assembly.GetCustomAttributes<AssemblyMetadataAttribute>().Single(item => item.Key == "ProjectDirectory").Value!;
            var resources = Path.Combine(project, "Resources", "DProjects.XShell");
            var harness = Path.GetFullPath(Path.Combine(project, "..", "..", "test", "DProjects.XShell.Client.Test", "helpers", "production-runtime.mjs"));
            var workspace = Directory.CreateTempSubdirectory("xshell-production-runtime-");
            try {
                // Give the browser fixtures a disposable HTTPS identity for executable artifacts.
                await WriteFixtureCertificateAsync(workspace.FullName, token);

                // Read the actual authored identities and dependencies for the browser fixture.
                var moduleIndexes = new List<ModuleIndex.IndexInfo>();
                foreach (var directory in Directory.GetDirectories(resources)) {
                    var moduleIndex = ModuleIndex.FindIndex(directory);
                    if (moduleIndex != null) moduleIndexes.Add(await ModuleIndex.ReadIndexAsync(moduleIndex, token));
                }
                var app = moduleIndexes.Single(module => module.Module == "x-demo");
                var descriptor = ModuleIndex.FindIndex(Path.Combine(resources, app.Module))!;
                using var developmentCatalog = JsonDocument.Parse(await new RepositoryIndexBuilder().BuildAsync(resources, token));
                var dependencies = developmentCatalog.RootElement.GetProperty("modules").GetProperty(app.Module).GetProperty("versions").GetProperty(app.Version).GetProperty("dependencies");
                Assert.Equal(app.Dependencies, dependencies.EnumerateObject().Select(property => new KeyValuePair<string, string>(property.Name, property.Value.GetString()!)));
                using var developmentDescriptor = JsonDocument.Parse(await new DescriptorInventory().CreateJsonAsync(descriptor,  token));
                var developmentPage = developmentDescriptor.RootElement.GetProperty("files")
                    .EnumerateArray().Single(file => file.GetProperty("path").GetString() == "/pages/02-pages/02-html-page.html").GetProperty("resource");
                var expected = Path.Combine(workspace.FullName, "expected.json");
                await File.WriteAllTextAsync(expected, JsonSerializer.Serialize(new { moduleIndexes, catalog = developmentCatalog.RootElement, developmentPage }), token);

                // Let the harness bind ephemeral ports before generating the real host files.
                using var process = NodeTestRuntime.Start(harness, [workspace.FullName, resources, assembly.Location, expected, scenario], redirectInput: true);
                var stderr = process.StandardError.ReadToEndAsync(token);
                try {
                    var origin = await process.StandardOutput.ReadLineAsync(token);
                    Assert.True(origin?.StartsWith("https://127.0.0.1:", StringComparison.Ordinal) == true,
                        origin ?? await stderr);
                    // The static Bootstrap scenarios obtain every application file from CLI-produced archives.
                    (string Name, string BasePath, string RepositoryUrl)[] sites = scenario is "bootstrap" or "bootstrap-firefox" ? [] : [
                        ("root", "", "/repository/index.json"),
                        ("prefix", "/apps/demo", "../../repository/index.json"),
                        ("cross", "", origin + "/repository/index.json")
                    ];
                    foreach (var (name, basePath, repositoryUrl) in sites) {
                        var csp = new AppMiddleware.Options().ContentSecurityPolicy;
                        if (name == "cross") {
                            csp = csp.Replace("connect-src 'self'", $"connect-src 'self' {origin}", StringComparison.Ordinal)
                                .Replace("script-src 'self'", $"script-src 'self' {origin}", StringComparison.Ordinal);
                        }
                        var options = new AppMiddleware.Options {
                            Root = $"module:{app.Module}:{app.Version}", Repositories = [repositoryUrl], ContentSecurityPolicy = csp,
                            Params = new Dictionary<string, string> { ["integration"] = "packed + static" }
                        };
                        var services = new JsonObject {
                            ["temp"] = JsonSerializer.SerializeToNode(new { options = new { providers = new { @default = new {
                                implementation = "esm:x-temp:/providers/temp-http.js", options = new { url = basePath + "/temp" }
                            } } } })
                        };
                        if (scenario == "filesystem-authentication") {
                            services["filesystems"] = JsonSerializer.SerializeToNode(new { options = new { definitions = new { scratch = new { provider = "mem" } } } });
                        }
                        var folder = Path.Combine(workspace.FullName, name);
                        Directory.CreateDirectory(folder);
                        var files = BootstrapFilesBuilder.Load(BootstrapFilesBuilder.GetTemplatePath(false));
                        var application = new BootstrapFilesBuilder.ApplicationConfiguration(options.Root, "Production", options.Repositories,
                            options.Params, new() { ["services"] = services });
                        files["/index.html"] = BootstrapFilesBuilder.RenderIndex(files["/index.html"], options.Description, options.ContentSecurityPolicy, basePath);
                        files["/index.js"] = BootstrapFilesBuilder.RenderBootstrap(files["/index.js"], application);
                        files["/sw.js"] = BootstrapFilesBuilder.RenderWorker(files["/sw.js"], application);
                        foreach (var (path, content) in files) {
                            var target = Path.Combine(folder, path.TrimStart('/'));
                            Directory.CreateDirectory(Path.GetDirectoryName(target)!);
                            await File.WriteAllTextAsync(target, content, token);
                        }
                    }
                    await process.StandardInput.WriteLineAsync("ready");
                    process.StandardInput.Close();
                    var output = await process.StandardOutput.ReadToEndAsync(token);
                    var errors = await stderr;
                    await process.WaitForExitAsync(token);
                    Assert.True(process.ExitCode == 0, output + errors);
                    Assert.Contains(scenario switch {
                        "bootstrap-firefox" => "Verified Firefox Bootstrap executable integrity",
                        "bootstrap" => "Verified the versioned Bootstrap on all static Production mounts",
                        "zip-integrity" => "Verified ZIP integrity in Chromium",
                        "module-index-integrity" => "Verified module index integrity with mixed Production and Development repositories",
                        "charts" => "Verified packed Cookbook charts",
                        "identity-preferences" => "Verified packed Identity and Vault Preferences",
                        "identity-preferences-firefox" => "Verified packed Firefox Identity and Vault Preferences",
                        "filesystem-authentication" => "Verified packed authenticated Filesystems",
                        "development-filesystem" => "Verified the development Cookbook against the filesystem endpoint",
                        "development-temp" => "Verified named Temp providers in the development Cookbook",
                        "development-without-temp" => "Verified the x module starts and renders an interactive button without Temp",
                        "production-temp" => "Verified named Temp providers in the packed Cookbook",
                        "accounts" => "Verified Accounts in Development and Production",
                        "profiles" => "Verified concurrent packed profile compositions",
                        _ => "Verified production browser scenarios"
                    }, output);
                    Console.Write(output);
                } finally {
                    if (!process.HasExited) {
                        process.Kill(entireProcessTree: true);
                        // Cleanup must finish even when the test itself has been cancelled.
                        await process.WaitForExitAsync(CancellationToken.None);
                    }
                }
            } finally {
                workspace.Delete(recursive: true);
            }
        }
        private static async Task WriteFixtureCertificateAsync(string directory, CancellationToken token) {
            // Issue a short-lived certificate for both local browser test hostnames.
            using var key = RSA.Create(2048);
            var request = new CertificateRequest("CN=localhost", key, HashAlgorithmName.SHA256, RSASignaturePadding.Pkcs1);
            var names = new SubjectAlternativeNameBuilder();
            names.AddDnsName("localhost");
            names.AddIpAddress(IPAddress.Loopback);
            request.CertificateExtensions.Add(names.Build());
            using var certificate = request.CreateSelfSigned(DateTimeOffset.UtcNow.AddMinutes(-5), DateTimeOffset.UtcNow.AddDays(1));
            await File.WriteAllTextAsync(Path.Combine(directory, "fixture-cert.pem"), certificate.ExportCertificatePem(), token);
            await File.WriteAllTextAsync(Path.Combine(directory, "fixture-key.pem"), key.ExportPkcs8PrivateKeyPem(), token);
        }
    }
}
