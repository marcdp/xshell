using DProjects.XShell.Middlewares;
using System.Net;
using System.Collections.Specialized;
using System.Text.Json;
using System.Text.RegularExpressions;

using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.TestHost;

namespace DProjects.XShell.Test {

    public sealed class XShellHostingTests {

        // methods
        [Fact]
        public async Task AppBasePath_RedirectsToTrailingSlash() {
            await using var host = await HostingApplication.StartAsync();

            using var response = await host.Client.GetAsync("/app", TestContext.Current.CancellationToken);

            Assert.Equal(HttpStatusCode.Redirect, response.StatusCode);
            Assert.Equal("/app/", response.Headers.Location?.OriginalString);
        }
        [Fact]
        public async Task AppBaseRoot_ServesBootstrapHtml() {
            await using var host = await HostingApplication.StartAsync();

            using var response = await host.Client.GetAsync("/app/", TestContext.Current.CancellationToken);

            AssertBootstrap(response, await response.Content.ReadAsStringAsync(TestContext.Current.CancellationToken));
        }
        [Fact]
        public async Task ExplicitIndexAndAppBaseRoot_ServeSameBootstrapHtml() {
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
        [InlineData("/app/_bootstrap/xshell/services/profiles/startup.js", "application/javascript")]
        [InlineData("/app/_bootstrap/xshell/services/profiles/registry.js", "application/javascript")]
        [InlineData("/app/_bootstrap/xshell/services/profiles/id.js", "application/javascript")]
        [InlineData("/app/_bootstrap/xshell/services/profiles/color.js", "application/javascript")]
        [InlineData("/app/_bootstrap/xshell/utils/storage-names.js", "application/javascript")]
        [InlineData("/app/customers/42", "text/html")]
        public async Task GeneratedResponse_HeadHasGetHeadersWithoutBody(string path, string contentType) {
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
        [InlineData("/app/sw.js")]
        [InlineData("/app/_bootstrap/xshell/services/profiles/startup.js")]
        [InlineData("/app/_bootstrap/xshell/services/profiles/registry.js")]
        [InlineData("/app/_bootstrap/xshell/services/profiles/id.js")]
        [InlineData("/app/_bootstrap/xshell/services/profiles/color.js")]
        [InlineData("/app/_bootstrap/xshell/utils/storage-names.js")]
        public async Task DevelopmentBootstrapScripts_DisableCaching(string path) {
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
            await using var host = await HostingApplication.StartAsync();

            using var response = await host.Client.SendAsync(new HttpRequestMessage(new HttpMethod(method), path), TestContext.Current.CancellationToken);

            Assert.Equal(HttpStatusCode.NotFound, response.StatusCode);
            Assert.DoesNotContain("xshell:app.basePath", await response.Content.ReadAsStringAsync(TestContext.Current.CancellationToken));
        }
        [Fact]
        public async Task ServiceWorker_EntryPointIsGenerated() {
            await using var host = await HostingApplication.StartAsync();

            using var response = await host.Client.GetAsync("/app/sw.js", TestContext.Current.CancellationToken);
            var body = await response.Content.ReadAsStringAsync(TestContext.Current.CancellationToken);

            Assert.Equal(HttpStatusCode.OK, response.StatusCode);
            Assert.Equal("application/javascript", response.Content.Headers.ContentType?.MediaType);
            Assert.Contains("self.addEventListener(\"fetch\",", body);
            Assert.DoesNotContain("<!DOCTYPE html>", body, StringComparison.OrdinalIgnoreCase);
        }
        [Theory]
        [InlineData("")]
        [InlineData("/app")]
        public async Task ResourceNamespace_ServesResourceWithoutClaimingAppIndex(string appBasePath) {
            await using var host = await HostingApplication.StartAsync(appBasePath: appBasePath);
            var resourcesBasePath = appBasePath + "/_resources/DProjects.XShell";

            using var response = await host.Client.GetAsync(resourcesBasePath + "/xshell/xshell.js",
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
            // Read the configured repository URL from the generated bootstrap HTML.
            var cancellationToken = TestContext.Current.CancellationToken;
            var repositoryPath = appBasePath + "/_resources/DProjects.XShell/index.json";
            await using var host = await HostingApplication.StartAsync(appBasePath: appBasePath, repositories: [repositoryPath]);
            using var html = await host.Client.GetAsync(appBasePath + "/index.html", cancellationToken);
            var body = await html.Content.ReadAsStringAsync(cancellationToken);
            var configuredUrl = WebUtility.HtmlDecode(Regex.Match(body, "<meta name=\"xshell:app.repository\" content=\"(?<url>[^\"]+)\"").Groups["url"].Value);
            Assert.Equal(repositoryPath, configuredUrl);

            // Follow the repository's module index URL to the development generation.
            var repositoryUrl = new Uri(host.Client.BaseAddress!, configuredUrl);
            using var catalog = await host.Client.GetAsync(repositoryUrl, cancellationToken);
            Assert.Equal(HttpStatusCode.OK, catalog.StatusCode);
            using var repository = JsonDocument.Parse(await catalog.Content.ReadAsStringAsync(cancellationToken));
            var indexUrl = new Uri(repositoryUrl, repository.RootElement.GetProperty("modules").GetProperty("xshell").GetProperty("url").GetString()!);
            using var index = await host.Client.GetAsync(indexUrl, cancellationToken);
            Assert.Equal(HttpStatusCode.OK, index.StatusCode);
            using var descriptor = JsonDocument.Parse(await index.Content.ReadAsStringAsync(cancellationToken));
            Assert.Equal("xshell", descriptor.RootElement.GetProperty("module").GetString());
            var generation = descriptor.RootElement.GetProperty("versions").GetProperty("0.9.0");
            Assert.False(generation.TryGetProperty("hash", out _));
            var manifestPath = generation.GetProperty("url").GetString()!;
            Assert.Equal("0.9.0.dev/manifest.json", manifestPath);

            // Verify that the versioned development route serves the manifest and framework asset.
            var manifestUrl = new Uri(indexUrl, manifestPath);
            using var manifest = await host.Client.GetAsync(manifestUrl, cancellationToken);
            Assert.Equal(HttpStatusCode.OK, manifest.StatusCode);
            using var resource = await host.Client.GetAsync(new Uri(manifestUrl, "xshell.js"), cancellationToken);
            Assert.Equal(HttpStatusCode.OK, resource.StatusCode);
        }
        [Fact]
        public async Task Repository_InvalidRouteIsNotRewritten() {
            const string repositoryUrl = "/prefix/_resources/Other/index.json";
            await using var host = await HostingApplication.StartAsync(appBasePath: "/prefix", repositories: [repositoryUrl]);
            using var html = await host.Client.GetAsync("/prefix/index.html", TestContext.Current.CancellationToken);
            Assert.Contains(repositoryUrl, await html.Content.ReadAsStringAsync(TestContext.Current.CancellationToken));
            using var index = await host.Client.GetAsync(repositoryUrl, TestContext.Current.CancellationToken);
            Assert.Equal(HttpStatusCode.NotFound, index.StatusCode);
        }
        [Theory]
        [InlineData("resources")]
        [InlineData("/prefix/")]
        public async Task InvalidAppBasePath_IsRejected(string appBasePath) {
            var exception = await Assert.ThrowsAsync<DProjects.XShell.Services.ServerConfigurationException>(() =>
                HostingApplication.StartAsync(appBasePath: appBasePath));

            Assert.Contains("middlewares[0].path", exception.Message);
        }
        [Fact]
        public async Task TempRequest_IsHandledBeforeAppBaseRedirect() {
            await using var host = await HostingApplication.StartAsync(enableTemp: true);

            using var response = await host.Client.GetAsync("/temp/missing", TestContext.Current.CancellationToken);

            Assert.Equal(HttpStatusCode.NotFound, response.StatusCode);
            Assert.Null(response.Headers.Location);
        }
        [Theory]
        [InlineData("/app/server/echo")]
        [InlineData("/app/index.html")]
        public async Task RegisteredEndpoint_WinsOverSpaFallback(string path) {
            await using var host = await HostingApplication.StartAsync(configureEndpoints: app => app.MapGet(path, () => "server-response"));

            using var response = await host.Client.GetAsync(path, TestContext.Current.CancellationToken);

            Assert.Equal(HttpStatusCode.OK, response.StatusCode);
            Assert.Equal("server-response", await response.Content.ReadAsStringAsync(TestContext.Current.CancellationToken));
        }
        [Theory]
        [InlineData("/app/action")]
        [InlineData("/app/index.html")]
        public async Task RegisteredPostEndpoint_ExecutesInsideAppBase(string path) {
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
            await using var host = await HostingApplication.StartAsync();

            using var response = await host.Client.GetAsync(path, TestContext.Current.CancellationToken);

            Assert.Equal(HttpStatusCode.NotFound, response.StatusCode);
            Assert.DoesNotContain("xshell:app.basePath", await response.Content.ReadAsStringAsync(TestContext.Current.CancellationToken));
        }
        [Fact]
        public async Task CustomUnhandledPrefix_BypassesSpaFallback() {
            await using var host = await HostingApplication.StartAsync(unhandledPrefixes: ["/server"]);

            using var response = await host.Client.GetAsync("/app/server/missing", TestContext.Current.CancellationToken);
            using var asset = await host.Client.GetAsync("/app/_assets/missing", TestContext.Current.CancellationToken);
            using var api = await host.Client.GetAsync("/app/api/missing", TestContext.Current.CancellationToken);

            Assert.Equal(HttpStatusCode.NotFound, response.StatusCode);
            Assert.DoesNotContain("xshell:app.basePath", await response.Content.ReadAsStringAsync(TestContext.Current.CancellationToken));
            Assert.Equal(HttpStatusCode.NotFound, asset.StatusCode);
            Assert.DoesNotContain("xshell:app.basePath", await asset.Content.ReadAsStringAsync(TestContext.Current.CancellationToken));
            AssertBootstrap(api, await api.Content.ReadAsStringAsync(TestContext.Current.CancellationToken));
        }
        [Fact]
        public async Task RequestOutsideAppBase_FallsThrough() {
            await using var host = await HostingApplication.StartAsync();

            using var response = await host.Client.GetAsync("/outside", TestContext.Current.CancellationToken);

            Assert.Equal(HttpStatusCode.NotFound, response.StatusCode);
            Assert.Null(response.Headers.Location);
        } 
        [Fact]
        public async Task RootMountedApp_ServesSpaAndPreservesUnhandledPaths() {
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
            Assert.DoesNotContain("xshell:app.basePath", await api.Content.ReadAsStringAsync(TestContext.Current.CancellationToken));
        }
        [Fact]
        public async Task RootMountedApp_PostClientRouteDoesNotReceiveSpaFallback() {
            await using var host = await HostingApplication.StartAsync(appBasePath: "");

            using var response = await host.Client.PostAsync("/client-route", null, TestContext.Current.CancellationToken);

            Assert.Equal(HttpStatusCode.NotFound, response.StatusCode);
            Assert.DoesNotContain("xshell:app.basePath", await response.Content.ReadAsStringAsync(TestContext.Current.CancellationToken));
        }
        [Fact]
        public async Task Bootstrap_ReflectsHostingConfiguration() {
            await using var host = await HostingApplication.StartAsync();

            using var response = await host.Client.GetAsync("/app/index.html", TestContext.Current.CancellationToken);
            var body = await response.Content.ReadAsStringAsync(TestContext.Current.CancellationToken);

            AssertBootstrap(response, body);
            Assert.Matches("name=\"xshell:app.basePath\"\\s+content=\"/app\"", body);
            Assert.Matches("name=\"xshell:app.module\"\\s+content=\"module:x-demo:0.9.0\"", body);
            Assert.Matches("name=\"xshell:app.environment\"\\s+content=\"Development\"", body);
            Assert.Contains("src=\"/app/index.js\"", body);
            Assert.Contains("content=\"/app/_resources/DProjects.XShell/index.json\"", body);
        }

        // methods (private)
        private static void AssertBootstrap(HttpResponseMessage response, string body) {
            Assert.Equal(HttpStatusCode.OK, response.StatusCode);
            Assert.Equal("text/html", response.Content.Headers.ContentType?.MediaType);
            Assert.Contains("xshell:app.basePath", body);
            Assert.Contains("/index.js", body);
        }

        // inner classes
        private sealed class HostingApplication : IAsyncDisposable {

            // vars
            private readonly WebApplication mApp;
            private readonly string mTempPath;

            // props
            public HttpClient Client { get; }

            // ctor
            private HostingApplication(WebApplication app, string tempPath) {
                mApp = app;
                mTempPath = tempPath;
                Client = app.GetTestClient();
            }

            // methods
            public static async Task<HostingApplication> StartAsync(string appBasePath = "/app", string[]? unhandledPrefixes = null, string[]? repositories = null,
                Action<WebApplication>? configureEndpoints = null, bool enableTemp = false) {
                var tempPath = Path.Combine(Path.GetTempPath(), "DProjects.XShell.Test", Guid.NewGuid().ToString("N"));
                var builder = WebApplication.CreateBuilder(new WebApplicationOptions { EnvironmentName = "Development" });
                builder.WebHost.UseTestServer();
                var middleware = new List<ServerConfiguration.Middleware>();
                if (appBasePath.Length == 0 || (appBasePath.StartsWith('/') && !appBasePath.EndsWith('/'))) {
                    middleware.Add(new ServerConfiguration.Middleware {
                        Handler = typeof(DevelopmentMiddleware).FullName!,
                        Path = appBasePath + "/_resources/DProjects.XShell",
                        Options = JsonSerializer.SerializeToElement(new { directory = XShellWebMiddleware.GetResourcePath(true) })
                    });
                }
                if (enableTemp) middleware.Add(new ServerConfiguration.Middleware {
                    Handler = typeof(TempMiddleware).FullName!,
                    Path = "/temp",
                    Options = JsonSerializer.SerializeToElement(new { directory = tempPath })
                });
                middleware.Add(new ServerConfiguration.Middleware {
                    Handler = typeof(XShellWebMiddleware).FullName!,
                    Path = appBasePath,
                    Options = JsonSerializer.SerializeToElement(new {
                        module = "module:x-demo:0.9.0",
                        repositories = repositories ?? [appBasePath + "/_resources/DProjects.XShell/index.json"],
                        unhandledPrefixes = unhandledPrefixes ?? new XShellWebMiddleware.Options().UnhandledPrefixes
                    })
                });
                builder.AddXShell(new ServerConfiguration { Middlewares = [.. middleware] });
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
                Client.Dispose();
                await mApp.DisposeAsync();
                if (Directory.Exists(mTempPath)) Directory.Delete(mTempPath, recursive: true);
            }
        }
    }
}
