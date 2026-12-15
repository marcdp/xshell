using DProjects.XShell.Configuration;
using DProjects.XShell.Middlewares;
using DProjects.XShell.Services;
using System.Net;
using System.Collections.Specialized;
using System.Text.Json;
using System.Text;

using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.TestHost;

namespace DProjects.XShell.Test {

    // Exercises host routing, application fallback, and generated bootstrap resources.
    public sealed class XShellHostingTests {

        // inner classes
        private sealed class HostingApplication : IAsyncDisposable {
            private readonly WebApplication mApp;
            private readonly string mTempPath;

            private HostingApplication(WebApplication app, string tempPath) {
                mApp = app;
                mTempPath = tempPath;
                Client = app.GetTestClient();
            }

            public HttpClient Client { get; }

            public static async Task<HostingApplication> StartAsync(string appBasePath = "/app", string[]? unhandledPrefixes = null, string[]? repositories = null,
                Action<WebApplication>? configureEndpoints = null, bool enableTemp = false, Dictionary<string, string>? startupParams = null,
                Dictionary<string, JsonElement>? xshell = null, string environment = "Development") {
                // Start the start async and return the result to the test.
                var tempPath = Path.Combine(Path.GetTempPath(), "DProjects.XShell.Test", Guid.NewGuid().ToString("N"));
                var builder = WebApplication.CreateBuilder(new WebApplicationOptions { EnvironmentName = environment });
                builder.WebHost.UseTestServer();
                var middleware = new List<ServerConfiguration.Middleware>();
                if (appBasePath.Length == 0 || (appBasePath.StartsWith('/') && !appBasePath.EndsWith('/'))) {
                    middleware.Add(new ServerConfiguration.Middleware {
                        Handler = typeof(DevRepositoryMiddleware).FullName!,
                        Path = appBasePath + "/_repositories/xshell-dev",
                        Options = JsonSerializer.SerializeToElement(new { directory = BootstrapFilesBuilder.GetResourcePath(true) })
                    });
                }
                middleware.Add(new ServerConfiguration.Middleware {
                    Handler = typeof(AppMiddleware).FullName!,
                    Path = appBasePath,
                    Options = JsonSerializer.SerializeToElement(new {
                        root = "module:x-demo:0.9.0",
                        @params = startupParams ?? new(), xshell = xshell ?? new(),
                        repositories = repositories ?? [appBasePath + "/_repositories/xshell-dev/index.json"],
                        unhandledPrefixes = unhandledPrefixes ?? new AppMiddleware.Options().UnhandledPrefixes
                    })
                });
                builder.AddXShell(new ServerConfiguration {
                    Middlewares = [.. middleware],
                    Endpoints = enableTemp ? [new ServerConfiguration.Endpoint {
                        Handler = typeof(Endpoints.TempEndpoint).FullName!,
                        Path = "/temp",
                        Options = JsonSerializer.SerializeToElement(new { directory = tempPath })
                    }] : []
                });
                var app = builder.Build();
                try {
                    configureEndpoints?.Invoke(app);
                    app.UseXShell();
                    await app.StartAsync(TestContext.Current.CancellationToken);
                    return new HostingApplication(app, tempPath);
                } catch {
                    await app.DisposeAsync();
                    if (Directory.Exists(tempPath)) Directory.Delete(tempPath, recursive: true);
                    throw;
                }
            }
            public async ValueTask DisposeAsync() {
                // Complete asynchronous cleanup after the fixture's work has finished.
                Client.Dispose();
                await mApp.DisposeAsync();
                if (Directory.Exists(mTempPath)) Directory.Delete(mTempPath, recursive: true);
            }
        }

        // methods
        [Fact]
        public async Task AppBasePath_RedirectsToTrailingSlash() {
            // Verify that app base path redirects to trailing slash.
            await using var host = await HostingApplication.StartAsync();

            using var response = await host.Client.GetAsync("/app", TestContext.Current.CancellationToken);

            Assert.Equal(HttpStatusCode.Redirect, response.StatusCode);
            Assert.Equal("/app/", response.Headers.Location?.OriginalString);
        }
        [Fact]
        public async Task AppBaseRoot_ServesBootstrapHtml() {
            // Verify that app base root serves bootstrap HTML.
            await using var host = await HostingApplication.StartAsync();

            using var response = await host.Client.GetAsync("/app/", TestContext.Current.CancellationToken);

            AssertBootstrap(response, await response.Content.ReadAsStringAsync(TestContext.Current.CancellationToken));
        }
        [Fact]
        public async Task ExplicitIndexAndAppBaseRoot_ServeSameBootstrapHtml() {
            // Compare the bootstrap served at the application root with the explicit index response.
            await using var host = await HostingApplication.StartAsync();

            using var root = await host.Client.GetAsync("/app/", TestContext.Current.CancellationToken);
            using var index = await host.Client.GetAsync("/app/index.html", TestContext.Current.CancellationToken);
            var rootBody = await root.Content.ReadAsStringAsync(TestContext.Current.CancellationToken);
            var indexBody = await index.Content.ReadAsStringAsync(TestContext.Current.CancellationToken);

            AssertBootstrap(root, rootBody);
            AssertBootstrap(index, indexBody);
            Assert.Equal(rootBody, indexBody);
        }
        [Fact]
        public async Task ClientRoute_WithOrWithoutQuery_FallsBackToIndex() {
            // Verify that client route with or without query falls back to index.
            await using var host = await HostingApplication.StartAsync();

            using var index = await host.Client.GetAsync("/app/index.html", TestContext.Current.CancellationToken);
            using var route = await host.Client.GetAsync("/app/customers/42", TestContext.Current.CancellationToken);
            using var queriedRoute = await host.Client.GetAsync("/app/customers/42?tab=details", TestContext.Current.CancellationToken);
            var indexBody = await index.Content.ReadAsStringAsync(TestContext.Current.CancellationToken);
            var routeBody = await route.Content.ReadAsStringAsync(TestContext.Current.CancellationToken);
            var queriedBody = await queriedRoute.Content.ReadAsStringAsync(TestContext.Current.CancellationToken);

            AssertBootstrap(route, routeBody);
            AssertBootstrap(queriedRoute, queriedBody);
            Assert.Equal(indexBody, routeBody);
            Assert.Equal(routeBody, queriedBody);
        }
        [Theory]
        [InlineData("")]
        [InlineData("/prefix")]
        public async Task GlobalPageUrl_FallsBackToIndex(string appBasePath) {
            // A global Page URL names an asset but uses the same bootstrap as an Area route.
            await using var host = await HostingApplication.StartAsync(appBasePath: appBasePath);
            using var index = await host.Client.GetAsync(appBasePath + "/index.html", TestContext.Current.CancellationToken);
            using var page = await host.Client.GetAsync(
                appBasePath + "/global/_assets/x-filesystem/0.9.0.dev/pages/explorer.js?src=named%3Aopfs", TestContext.Current.CancellationToken);
            var body = await page.Content.ReadAsStringAsync(TestContext.Current.CancellationToken);
            AssertBootstrap(page, body);
            Assert.Equal(await index.Content.ReadAsStringAsync(TestContext.Current.CancellationToken), body);
        }
        [Theory]
        [InlineData("/app/index.html", "text/html")]
        [InlineData("/app/index.js", "application/javascript")]
        [InlineData("/app/sw.js", "application/javascript")]
        [InlineData("/app/customers/42", "text/html")]
        public async Task GeneratedResponse_HeadHasGetHeadersWithoutBody(string path, string contentType) {
            // Verify that generated response HEAD has GET headers without body.
            await using var host = await HostingApplication.StartAsync();

            using var get = await host.Client.GetAsync(path, TestContext.Current.CancellationToken);
            using var head = await host.Client.SendAsync(new HttpRequestMessage(HttpMethod.Head, path), TestContext.Current.CancellationToken);
            var getBytes = await get.Content.ReadAsByteArrayAsync(TestContext.Current.CancellationToken);
            var headBytes = await head.Content.ReadAsByteArrayAsync(TestContext.Current.CancellationToken);

            Assert.Equal(HttpStatusCode.OK, get.StatusCode);
            Assert.NotEmpty(getBytes);
            Assert.Equal(contentType, get.Content.Headers.ContentType?.MediaType);
            Assert.Equal(getBytes.Length, get.Content.Headers.ContentLength);
            Assert.Equal(get.StatusCode, head.StatusCode);
            Assert.Equal(get.Content.Headers.ContentType, head.Content.Headers.ContentType);
            Assert.Equal(getBytes.Length, head.Content.Headers.ContentLength);
            Assert.Empty(headBytes);
        }
        [Theory]
        [InlineData("/app/index.js")]
        public async Task DevelopmentBootstrapScripts_DisableCaching(string path) {
            // Verify that development bootstrap scripts disable caching.
            await using var host = await HostingApplication.StartAsync();

            using var get = await host.Client.GetAsync(path, TestContext.Current.CancellationToken);
            using var head = await host.Client.SendAsync(new HttpRequestMessage(HttpMethod.Head, path), TestContext.Current.CancellationToken);

            Assert.Equal(HttpStatusCode.OK, get.StatusCode);
            Assert.Equal(HttpStatusCode.OK, head.StatusCode);
            Assert.True(get.Headers.CacheControl?.NoStore);
            Assert.True(head.Headers.CacheControl?.NoStore);
        }
        [Theory]
        [InlineData("POST", "/app/customers/42")]
        [InlineData("PUT", "/app/customers/42")]
        [InlineData("POST", "/app/index.html")]
        [InlineData("PUT", "/app/sw.js")]
        public async Task NonRetrievalRequests_DoNotReceiveGeneratedContent(string method, string path) {
            // Verify that non retrieval requests do not receive generated content.
            await using var host = await HostingApplication.StartAsync();

            using var response = await host.Client.SendAsync(new HttpRequestMessage(new HttpMethod(method), path), TestContext.Current.CancellationToken);

            Assert.Equal(HttpStatusCode.NotFound, response.StatusCode);
            Assert.DoesNotContain("type=\"module\" src=", await response.Content.ReadAsStringAsync(TestContext.Current.CancellationToken));
        }
        [Fact]
        public async Task ServiceWorker_EntryPointIsGenerated() {
            // Verify that the application delegate embeds trusted repositories and ignores query inputs when served.
            string[] repositories = ["./repositories/index.json", "/_repositories/xshell-dev/index.json", "https://cdn.example.test/repo/index.json"];
            await using var host = await HostingApplication.StartAsync(repositories: repositories);

            var token = TestContext.Current.CancellationToken;
            using var response = await host.Client.GetAsync("/app/sw.js", token);
            var body = await response.Content.ReadAsStringAsync(token);
            var path = "/app/sw.js?src=https%3A%2F%2Funknown.example%2Fbootstrap%2Fsw.js";
            using var query = await host.Client.GetAsync(path, token);
            using var head = await host.Client.SendAsync(new HttpRequestMessage(HttpMethod.Head, path), token);

            Assert.Equal(HttpStatusCode.OK, response.StatusCode);
            Assert.Equal("application/javascript", response.Content.Headers.ContentType?.MediaType);
            Assert.Contains("importScripts(worker.href)", body);
            Assert.All(repositories, repository => Assert.Contains(repository, body));
            Assert.DoesNotContain("unknown.example", body);
            Assert.Equal(body, await query.Content.ReadAsStringAsync(token));
            Assert.True(response.Headers.CacheControl?.NoCache);
            Assert.Equal(response.Headers.CacheControl, head.Headers.CacheControl);
            Assert.Equal(response.Headers.GetValues("Content-Security-Policy"), head.Headers.GetValues("Content-Security-Policy"));
            Assert.Contains("script-src 'self' https://cdn.example.test", response.Headers.GetValues("Content-Security-Policy").Single());
            Assert.DoesNotContain("<!DOCTYPE html>", body, StringComparison.OrdinalIgnoreCase);
        }
        [Theory]
        [InlineData("")]
        [InlineData("/app")]
        public async Task ResourceNamespace_ServesResourceWithoutClaimingAppIndex(string appBasePath) {
            // Verify that resource namespace serves resource without claiming app index.
            await using var host = await HostingApplication.StartAsync(appBasePath: appBasePath);
            var repositoryBasePath = appBasePath + "/_repositories/xshell-dev";

            using var response = await host.Client.GetAsync(repositoryBasePath + "/xshell/xshell.js",
                TestContext.Current.CancellationToken);
            using var index = await host.Client.GetAsync(appBasePath + "/index.html", TestContext.Current.CancellationToken);

            Assert.Equal(HttpStatusCode.OK, response.StatusCode);
            Assert.True(response.Content.Headers.ContentType?.MediaType is "text/javascript" or "application/javascript");
            AssertBootstrap(index, await index.Content.ReadAsStringAsync(TestContext.Current.CancellationToken));
        }
        [Theory]
        [InlineData("")]
        [InlineData("/prefix")]
        public async Task Repository_ResolvesThroughDevelopmentResourceRoute(string appBasePath) {
            // Read the configured repository URL from the generated Bootstrap.
            var cancellationToken = TestContext.Current.CancellationToken;
            var repositoryPath = appBasePath + "/_repositories/xshell-dev/index.json";
            await using var host = await HostingApplication.StartAsync(appBasePath: appBasePath, repositories: [repositoryPath]);
            using var response = await host.Client.GetAsync(appBasePath + "/index.js", cancellationToken);
            using var application = BootstrapFilesBuilderTests.ReadEmbeddedConfiguration(await response.Content.ReadAsStringAsync(cancellationToken));
            var configuredUrl = application.RootElement.GetProperty("repositories")[0].GetString()!;
            Assert.Equal(repositoryPath, configuredUrl);

            // Follow the repository's selected development generation.
            var repositoryUrl = new Uri(host.Client.BaseAddress!, configuredUrl);
            using var catalog = await host.Client.GetAsync(repositoryUrl, cancellationToken);
            Assert.Equal(HttpStatusCode.OK, catalog.StatusCode);
            using var repository = JsonDocument.Parse(await catalog.Content.ReadAsStringAsync(cancellationToken));
            var generation = repository.RootElement.GetProperty("modules").GetProperty("xshell").GetProperty("versions").GetProperty("0.9.0");
            Assert.Equal(JsonValueKind.Null, generation.GetProperty("files").EnumerateArray().Single(file => file.GetProperty("path").GetString() == "/index.json").GetProperty("hash").ValueKind);
            var indexPath = generation.GetProperty("baseUrl").GetString() + "index.json";
            Assert.Equal("xshell/0.9.0.dev/index.json", indexPath);

            // Verify that the versioned development route serves the module index and framework asset.
            var indexUrl = new Uri(repositoryUrl, indexPath);
            using var moduleIndex = await host.Client.GetAsync(indexUrl, cancellationToken);
            Assert.Equal(HttpStatusCode.OK, moduleIndex.StatusCode);
            using var resource = await host.Client.GetAsync(new Uri(indexUrl, "xshell.js"), cancellationToken);
            Assert.Equal(HttpStatusCode.OK, resource.StatusCode);
        }
        [Theory]
        [InlineData("")]
        [InlineData("/apps/demo")]
        public async Task Repository_ServesVersionedBootstrapAtPhysicalGeneration(string appBasePath) {
            // The repository serves the framework entry as JavaScript for both supported request methods.
            await using var host = await HostingApplication.StartAsync(appBasePath: appBasePath);
            var token = TestContext.Current.CancellationToken;
            var path = appBasePath + "/_repositories/xshell-dev/xshell/0.9.0.dev/bootstrap/index.js";
            using var get = await host.Client.GetAsync(path, token);
            using var head = await host.Client.SendAsync(new HttpRequestMessage(HttpMethod.Head, path), token);

            Assert.Equal(HttpStatusCode.OK, get.StatusCode);
            Assert.Equal(HttpStatusCode.OK, head.StatusCode);
            Assert.Equal("text/javascript", get.Content.Headers.ContentType?.MediaType);
            Assert.Equal(get.Content.Headers.ContentType, head.Content.Headers.ContentType);
            Assert.True(get.Headers.CacheControl?.NoStore);
            Assert.Contains("export const bootstrapVersion = 10", await get.Content.ReadAsStringAsync(token));
            Assert.Empty(await head.Content.ReadAsByteArrayAsync(token));
        }
        [Fact]
        public async Task Repository_InvalidRouteIsNotRewritten() {
            // Verify that repository invalid route is not rewritten.
            const string repositoryUrl = "/prefix/_repositories/other/index.json";
            await using var host = await HostingApplication.StartAsync(appBasePath: "/prefix", repositories: [repositoryUrl]);
            using var response = await host.Client.GetAsync("/prefix/index.js", TestContext.Current.CancellationToken);
            using var startup = BootstrapFilesBuilderTests.ReadEmbeddedConfiguration(await response.Content.ReadAsStringAsync(TestContext.Current.CancellationToken));
            Assert.Equal(repositoryUrl, startup.RootElement.GetProperty("repositories")[0].GetString());
            using var index = await host.Client.GetAsync(repositoryUrl, TestContext.Current.CancellationToken);
            Assert.Equal(HttpStatusCode.NotFound, index.StatusCode);
        }
        [Theory]
        [InlineData("resources")]
        [InlineData("/prefix/")]
        public async Task InvalidAppBasePath_IsRejected(string appBasePath) {
            // Verify that invalid app base path is rejected.
            var exception = await Assert.ThrowsAsync<ServerConfigurationException>(() =>
                HostingApplication.StartAsync(appBasePath: appBasePath));

            Assert.Contains("middlewares[0].path", exception.Message);
        }
        [Fact]
        public async Task TempRequest_IsHandledBeforeAppBaseRedirect() {
            // Verify that temp request is handled before app base redirect.
            await using var host = await HostingApplication.StartAsync(enableTemp: true);

            using var response = await host.Client.GetAsync("/temp/missing", TestContext.Current.CancellationToken);

            Assert.Equal(HttpStatusCode.NotFound, response.StatusCode);
            Assert.Null(response.Headers.Location);
        }
        [Theory]
        [InlineData("/app/server/echo")]
        [InlineData("/app/index.html")]
        public async Task RegisteredEndpoint_WinsOverSpaFallback(string path) {
            // Verify that registered endpoint wins over SPA fallback.
            await using var host = await HostingApplication.StartAsync(configureEndpoints: app => app.MapGet(path, () => "server-response"));

            using var response = await host.Client.GetAsync(path, TestContext.Current.CancellationToken);

            Assert.Equal(HttpStatusCode.OK, response.StatusCode);
            Assert.Equal("server-response", await response.Content.ReadAsStringAsync(TestContext.Current.CancellationToken));
        }
        [Theory]
        [InlineData("/app/action")]
        [InlineData("/app/index.html")]
        public async Task RegisteredPostEndpoint_ExecutesInsideAppBase(string path) {
            // Verify that registered post endpoint executes inside app base.
            await using var host = await HostingApplication.StartAsync(configureEndpoints: app => app.MapPost(path, () => "posted"));

            using var response = await host.Client.PostAsync(path, null, TestContext.Current.CancellationToken);

            Assert.Equal(HttpStatusCode.OK, response.StatusCode);
            Assert.Equal("posted", await response.Content.ReadAsStringAsync(TestContext.Current.CancellationToken));
            if (path == "/app/index.html") {
                using var get = await host.Client.GetAsync(path, TestContext.Current.CancellationToken);
                AssertBootstrap(get, await get.Content.ReadAsStringAsync(TestContext.Current.CancellationToken));
            }
        }
        [Fact]
        public async Task RegisteredApiEndpoint_ExecutesUnderUnhandledPrefix() {
            // Verify that registered API endpoint executes under unhandled prefix.
            await using var host = await HostingApplication.StartAsync(
                configureEndpoints: app => app.MapGet("/app/api/status", () => "api-response"));

            using var response = await host.Client.GetAsync("/app/api/status", TestContext.Current.CancellationToken);

            Assert.Equal(HttpStatusCode.OK, response.StatusCode);
            Assert.Equal("api-response", await response.Content.ReadAsStringAsync(TestContext.Current.CancellationToken));
        }
        [Theory]
        [InlineData("/app/api/missing")]
        [InlineData("/app/API-extra/missing")]
        [InlineData("/app/_internal/missing")]
        public async Task DefaultUnhandledPrefixes_BypassSpaFallback(string path) {
            // Check that default unhandled prefixes remain available to the rest of the host pipeline.
            await using var host = await HostingApplication.StartAsync();

            using var response = await host.Client.GetAsync(path, TestContext.Current.CancellationToken);

            Assert.Equal(HttpStatusCode.NotFound, response.StatusCode);
            Assert.DoesNotContain("type=\"module\" src=", await response.Content.ReadAsStringAsync(TestContext.Current.CancellationToken));
        }
        [Fact]
        public async Task CustomUnhandledPrefix_BypassesSpaFallback() {
            // Verify that custom unhandled prefix bypasses SPA fallback.
            await using var host = await HostingApplication.StartAsync(unhandledPrefixes: ["/server"]);

            using var response = await host.Client.GetAsync("/app/server/missing", TestContext.Current.CancellationToken);
            using var asset = await host.Client.GetAsync("/app/_assets/missing", TestContext.Current.CancellationToken);
            using var api = await host.Client.GetAsync("/app/api/missing", TestContext.Current.CancellationToken);

            Assert.Equal(HttpStatusCode.NotFound, response.StatusCode);
            Assert.DoesNotContain("type=\"module\" src=", await response.Content.ReadAsStringAsync(TestContext.Current.CancellationToken));
            Assert.Equal(HttpStatusCode.NotFound, asset.StatusCode);
            Assert.DoesNotContain("type=\"module\" src=", await asset.Content.ReadAsStringAsync(TestContext.Current.CancellationToken));
            AssertBootstrap(api, await api.Content.ReadAsStringAsync(TestContext.Current.CancellationToken));
        }
        [Fact]
        public async Task RequestOutsideAppBase_FallsThrough() {
            // Verify that request outside app base falls through.
            await using var host = await HostingApplication.StartAsync();

            using var response = await host.Client.GetAsync("/outside", TestContext.Current.CancellationToken);

            Assert.Equal(HttpStatusCode.NotFound, response.StatusCode);
            Assert.Null(response.Headers.Location);
        }
        [Fact]
        public async Task RootMountedApp_ServesSpaAndPreservesUnhandledPaths() {
            // Verify that root mounted app serves SPA and preserves unhandled paths.
            await using var host = await HostingApplication.StartAsync(appBasePath: "");

            using var root = await host.Client.GetAsync("/", TestContext.Current.CancellationToken);
            using var route = await host.Client.GetAsync("/client-route", TestContext.Current.CancellationToken);
            using var temp = await host.Client.GetAsync("/temp/missing", TestContext.Current.CancellationToken);
            using var filesystem = await host.Client.GetAsync("/filesystems/missing.txt", TestContext.Current.CancellationToken);
            using var api = await host.Client.GetAsync("/api/missing", TestContext.Current.CancellationToken);
            var rootBody = await root.Content.ReadAsStringAsync(TestContext.Current.CancellationToken);
            var routeBody = await route.Content.ReadAsStringAsync(TestContext.Current.CancellationToken);

            AssertBootstrap(root, rootBody);
            AssertBootstrap(route, routeBody);
            Assert.Equal(rootBody, routeBody);
            AssertBootstrap(temp, await temp.Content.ReadAsStringAsync(TestContext.Current.CancellationToken));
            AssertBootstrap(filesystem, await filesystem.Content.ReadAsStringAsync(TestContext.Current.CancellationToken));
            Assert.Equal(HttpStatusCode.NotFound, api.StatusCode);
            Assert.DoesNotContain("type=\"module\" src=", await api.Content.ReadAsStringAsync(TestContext.Current.CancellationToken));
        }
        [Fact]
        public async Task RootMountedApp_PostClientRouteDoesNotReceiveSpaFallback() {
            // Verify that root mounted app post client route does not receive SPA fallback.
            await using var host = await HostingApplication.StartAsync(appBasePath: "");

            using var response = await host.Client.PostAsync("/client-route", null, TestContext.Current.CancellationToken);

            Assert.Equal(HttpStatusCode.NotFound, response.StatusCode);
            Assert.DoesNotContain("type=\"module\" src=", await response.Content.ReadAsStringAsync(TestContext.Current.CancellationToken));
        }
        [Theory]
        [InlineData("", "Development")]
        [InlineData("/apps/demo", "Development")]
        [InlineData("", "Production")]
        [InlineData("/apps/demo", "Production")]
        public async Task Bootstrap_ServesUtf8GetAndHeadIndependentlyOfSpaFallback(string mount, string environment) {
            // Request the startup script even when the broad unhandled prefix disables SPA fallback.
            var token = TestContext.Current.CancellationToken;
            string[] repositories = ["./repositories/index.json", "/_repositories/xshell-dev/index.json", "https://cdn.example.test/repo/index.json"];
            await using var host = await HostingApplication.StartAsync(appBasePath: mount, unhandledPrefixes: ["/"], repositories: repositories, enableTemp: true, environment: environment,
                startupParams: new() { ["España"] = "música & + \"quoted\"" },
                xshell: new() {
                    ["services"] = JsonSerializer.SerializeToElement(new {
                        logger = new { options = new { enabled = true, count = 50000, values = new object?[] { null, "true", 1 } } },
                        temp = new { options = new { providers = new { @default = new { options = new { customOption = true } } } } }
                    })
                });

            // GET and HEAD share the same response headers and only GET carries a body.
            using var get = await host.Client.GetAsync(mount + "/index.js", token);
            using var head = await host.Client.SendAsync(new HttpRequestMessage(HttpMethod.Head, mount + "/index.js"), token);
            var bytes = await get.Content.ReadAsByteArrayAsync(token);
            foreach (var response in new[] { get, head }) {
                Assert.Equal(HttpStatusCode.OK, response.StatusCode);
                Assert.Equal("application/javascript", response.Content.Headers.ContentType?.MediaType);
                Assert.Equal(bytes.LongLength, response.Content.Headers.ContentLength);
                Assert.Equal(environment == "Development" ? "no-store" : "no-cache", response.Headers.CacheControl?.ToString());
            }
            Assert.Empty(await head.Content.ReadAsByteArrayAsync(token));

            // Only the browser-facing inputs and merged client contributions are serialized.
            var script = new UTF8Encoding(false, true).GetString(bytes);
            using var document = BootstrapFilesBuilderTests.ReadEmbeddedConfiguration(script);
            var startup = document.RootElement;
            Assert.DoesNotContain("directory", startup.GetRawText());
            Assert.DoesNotContain("DProjects.XShell.Test", startup.GetRawText());
            Assert.Equal(["root", "environment", "repositories", "params", "xshell"], startup.EnumerateObject().Select(property => property.Name));
            Assert.Equal("module:x-demo:0.9.0", startup.GetProperty("root").GetString());
            Assert.Equal(environment, startup.GetProperty("environment").GetString());
            Assert.Equal(repositories, startup.GetProperty("repositories").EnumerateArray().Select(repository => repository.GetString()));
            Assert.Equal("música & + \"quoted\"", startup.GetProperty("params").GetProperty("España").GetString());
            Assert.False(startup.TryGetProperty("client", out _));
            var services = startup.GetProperty("xshell").GetProperty("services");
            var logger = services.GetProperty("logger").GetProperty("options");
            Assert.True(logger.GetProperty("enabled").GetBoolean());
            Assert.Equal(50000, logger.GetProperty("count").GetInt32());
            var values = logger.GetProperty("values").EnumerateArray().ToArray();
            Assert.Equal(3, values.Length);
            Assert.Equal(JsonValueKind.Null, values[0].ValueKind);
            Assert.Equal("true", values[1].GetString());
            Assert.Equal(1, values[2].GetInt32());
            var provider = services.GetProperty("temp").GetProperty("options").GetProperty("providers").GetProperty("default");
            Assert.Equal("esm:x-temp:/providers/temp-http.js", provider.GetProperty("implementation").GetString());
            Assert.Equal("/temp", provider.GetProperty("options").GetProperty("url").GetString());
            Assert.True(provider.GetProperty("options").GetProperty("customOption").GetBoolean());

            // POST retains the host response for an unsupported method.
            using var post = await host.Client.PostAsync(mount + "/index.js", null, token);
            Assert.Equal(HttpStatusCode.NotFound, post.StatusCode);
            using var unhandled = await host.Client.GetAsync(mount + "/index.json", token);
            Assert.Equal(HttpStatusCode.NotFound, unhandled.StatusCode);
        }
        [Fact]
        public async Task Repository_ServesApplicationTemplatesAsFrameworkResources() {
            // Compare the versioned development resources with their source bytes.
            await using var host = await HostingApplication.StartAsync();
            var token = TestContext.Current.CancellationToken;
            var framework = Path.Combine(BootstrapFilesBuilder.GetResourcePath(true), "xshell");
            using var index = JsonDocument.Parse(await File.ReadAllTextAsync(Path.Combine(framework, "index.jsonc"), token),
                new JsonDocumentOptions { CommentHandling = JsonCommentHandling.Skip, AllowTrailingCommas = true });
            var generation = index.RootElement.GetProperty("version").GetString() + ".dev";
            foreach (var name in new[] { "favicon.svg", "index.html", "index.js", "sw.js" }) {
                var expected = await File.ReadAllBytesAsync(Path.Combine(BootstrapFilesBuilder.GetTemplatePath(true), name), token);
                var actual = await host.Client.GetByteArrayAsync($"/app/_repositories/xshell-dev/xshell/{generation}/bootstrap/templates/{name}", token);
                Assert.Equal(expected, actual);
            }
        }
        [Fact]
        public async Task Bootstrap_UsesEmptyObjectsWhenNoParamsOrXShellAreConfigured() {
            // Empty optional values are explicit JSON objects in the generated script.
            var token = TestContext.Current.CancellationToken;
            await using var host = await HostingApplication.StartAsync();
            using var document = BootstrapFilesBuilderTests.ReadEmbeddedConfiguration(await host.Client.GetStringAsync("/app/index.js", token));

            Assert.Equal("{}", document.RootElement.GetProperty("params").GetRawText());
            Assert.Equal("{}", document.RootElement.GetProperty("xshell").GetRawText());
        }
        [Theory]
        [InlineData("/app/index.js")]
        [InlineData("/app/index.json")]
        public async Task Bootstrap_PreservesRegisteredEndpointPrecedence(string path) {
            // Explicit endpoints take precedence over Bootstrap resources and SPA fallback.
            var token = TestContext.Current.CancellationToken;
            await using var host = await HostingApplication.StartAsync(configureEndpoints: app =>
                app.MapGet(path, () => "registered-endpoint"));
            using var response = await host.Client.GetAsync(path, token);

            Assert.Equal("registered-endpoint", await response.Content.ReadAsStringAsync(token));
        }
        [Fact]
        public async Task Bootstrap_UsesMountRelativeAssetsAtDeepNavigationRoutes() {
            // The same HTML loads Bootstrap and favicon from the application mount at every SPA route.
            var token = TestContext.Current.CancellationToken;
            await using var host = await HostingApplication.StartAsync(appBasePath: "/apps/demo");
            using var index = await host.Client.GetAsync("/apps/demo/index.html", token);
            using var route = await host.Client.GetAsync("/apps/demo/orders/details/123", token);
            var body = await route.Content.ReadAsStringAsync(token);

            AssertBootstrap(route, body);
            Assert.Equal(await index.Content.ReadAsStringAsync(token), body);
            Assert.Contains("src=\"/apps/demo/index.js\"", body);
            Assert.Contains("href=\"/apps/demo/favicon.svg\"", body);
        }

        // methods private
        private static void AssertBootstrap(HttpResponseMessage response, string body) {
            // Compare the bootstrap with the behavior expected by the fixture.
            Assert.Equal(HttpStatusCode.OK, response.StatusCode);
            Assert.Equal("text/html", response.Content.Headers.ContentType?.MediaType);
            Assert.DoesNotContain("name=\"xshell:", body);
            Assert.Contains("/index.js", body);
        }
    }
}
