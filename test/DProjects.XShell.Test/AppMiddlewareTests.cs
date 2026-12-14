using System.Text.Json;
using DProjects.XShell.Middlewares;
using DProjects.XShell.Configuration;
using DProjects.XShell.Services;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.TestHost;
using Microsoft.Extensions.DependencyInjection;

namespace DProjects.XShell.Test {

    // Verifies application options, bootstrap settings, and isolation between applications sharing a host.
    public sealed class AppMiddlewareTests {

        // methods
        [Theory]
        [InlineData("basePath", "\"sensitive\"")]
        [InlineData("sources", """["/sensitive/index.json"]""")]
        [InlineData("unknown", "\"sensitive\"")]
        [InlineData("xshell", "null")]
        [InlineData("xshell", "[]")]
        public void AddXShell_RejectsUnknownOrInvalidApplicationOptions(string property, string json) {
            // Reject unknown options and require a structured XShell object during binding.
            var builder = WebApplication.CreateBuilder();
            var declaration = new ServerConfiguration.Middleware {
                Handler = typeof(AppMiddleware).FullName!,
                Options = JsonSerializer.SerializeToElement(new Dictionary<string, JsonElement> { [property] = JsonSerializer.Deserialize<JsonElement>(json) })
            };

            var exception = Assert.Throws<ServerConfigurationException>(() =>
                builder.AddXShell(new ServerConfiguration { Middlewares = [declaration] }));

            Assert.Contains($"middlewares[0].options.{property}", exception.Message);
            Assert.DoesNotContain("sensitive", exception.Message);
        }
        [Theory]
        [InlineData("""{"repositories":["/repository/index.json"]}""", "options.root")]
        [InlineData("""{"root":"sensitive","repositories":["/repository/index.json"]}""", "options.root")]
        [InlineData("""{"root":"module:x-demo:0.9.0"}""", "options.repositories")]
        [InlineData("""{"root":"module:x-demo:0.9.0","repositories":[]}""", "options.repositories")]
        [InlineData("""{"root":"module:x-demo:0.9.0","repositories":[" "]}""", "options.repositories")]
        [InlineData("""{"root":"module:x-demo:0.9.0","repositories":["file:///sensitive/index.json"]}""", "options.repositories[0]")]
        [InlineData("""{"root":"module:x-demo:0.9.0","repositories":["/repository/index.json"],"xshell":{"app":{"environment":"sensitive"}}}""", "framework-owned")]
        [InlineData("""{"root":"module:x-demo:0.9.0","repositories":["/repository/index.json"],"xshell":{"type":"sensitive"}}""", "framework-owned")]
        [InlineData("""{"root":"module:x-demo:0.9.0","repositories":["/repository/index.json"],"xshell":{"services":[{"constructor":"sensitive"}]}}""", "safe")]
        public async Task UseXShell_RejectsInvalidApplicationOptionsWithoutEchoingValues(string json, string error) {
            // Verify that UseXShell rejects invalid application options without echoing values.
            var builder = WebApplication.CreateBuilder(new WebApplicationOptions { EnvironmentName = "Development" });
            builder.WebHost.UseTestServer();
            builder.AddXShell(new ServerConfiguration {
                Middlewares = [
                    Declaration("/valid", "module:x-demo:0.9.0", "/repository/index.json", []),
                    new ServerConfiguration.Middleware { Handler = typeof(AppMiddleware).FullName!, Options = JsonSerializer.Deserialize<JsonElement>(json) }
                ]
            });
            await using var app = builder.Build();
            app.UseXShell();

            var exception = await Assert.ThrowsAsync<ServerConfigurationException>(() => app.StartAsync(TestContext.Current.CancellationToken));

            Assert.StartsWith("middlewares[1]:", exception.Message);
            Assert.Contains(error, exception.Message);
            Assert.DoesNotContain("sensitive", exception.Message);
        }
        [Theory]
        [InlineData("")]
        [InlineData("/apps/demo")]
        public async Task UseXShell_PreservesRepositoryReferencesAtTheApplicationMount(string mount) {
            // Verify that the shared builder accepts every valid reference and preserves order and duplicates.
            var references = BootstrapFilesBuilderTests.ReadRepositoryReferences("valid");
            string[] repositories = [.. references, references[0]];
            var builder = WebApplication.CreateBuilder(new WebApplicationOptions { EnvironmentName = "Development" });
            builder.WebHost.UseTestServer();
            builder.AddXShell(new ServerConfiguration {
                Middlewares = [new() {
                    Path = mount,
                    Handler = typeof(AppMiddleware).FullName!,
                    Options = JsonSerializer.SerializeToElement(new { root = "module:x-demo:0.9.0", repositories })
                }]
            });
            await using var app = builder.Build();
            app.UseXShell();
            var token = TestContext.Current.CancellationToken;
            await app.StartAsync(token);
            using var client = app.GetTestClient();
            using var index = BootstrapFilesBuilderTests.ReadEmbeddedConfiguration(await client.GetStringAsync(mount + "/index.js", token));
            Assert.Equal(repositories, index.RootElement.GetProperty("repositories").Deserialize<string[]>()!);
        }
        [Fact]
        public async Task UseXShell_ValidatesBothScriptsAtTheUpstreamPublicMount() {
            // Simulate an upstream host supplying the public prefix before the application middleware runs.
            using var fixture = JsonDocument.Parse(File.ReadAllText(Path.Combine(AppContext.BaseDirectory, "repository-references.json")));
            var token = TestContext.Current.CancellationToken;
            foreach (var scenario in fixture.RootElement.GetProperty("publicMountCases").EnumerateArray()) {
                var pathBase = scenario[0].GetString()!;
                var reference = scenario[1].GetString()!;
                var valid = scenario[2].GetBoolean();
                var builder = WebApplication.CreateBuilder(new WebApplicationOptions { EnvironmentName = "Development" });
                builder.WebHost.UseTestServer();
                builder.AddXShell(new ServerConfiguration { Middlewares = [Declaration("/", "module:x-demo:0.9.0", reference, [])] });
                await using var app = builder.Build();
                app.Use(async (context, next) => {
                    context.Request.PathBase = new Microsoft.AspNetCore.Http.PathString(pathBase);
                    await next(context);
                });
                app.UseXShell();
                await app.StartAsync(token);
                using var client = app.GetTestClient();
                foreach (var script in new[] { "/index.js", "/sw.js" }) {
                    using var response = await client.GetAsync(script, token);
                    var content = await response.Content.ReadAsStringAsync(token);
                    Assert.True((int)response.StatusCode == (valid ? 200 : 500), $"{pathBase} / {reference} / {script}: {response.StatusCode}");
                    if (!valid) Assert.Contains("options.repositories[0]", content);
                    else if (script == "/index.js") {
                        using var index = BootstrapFilesBuilderTests.ReadEmbeddedConfiguration(content);
                        Assert.Equal(reference, index.RootElement.GetProperty("repositories")[0].GetString());
                    } else Assert.Contains(JsonSerializer.Serialize(new[] { reference }), content);
                }
            }
        }
        [Fact]
        public async Task UseXShell_RejectsInvalidRepositoryReferencesAtStartup() {
            // Reject invalid catalogs before the host serves either startup script.
            foreach (var reference in BootstrapFilesBuilderTests.ReadRepositoryReferences("invalid")) {
                var builder = WebApplication.CreateBuilder(new WebApplicationOptions { EnvironmentName = "Development" });
                builder.WebHost.UseTestServer();
                builder.AddXShell(new ServerConfiguration {
                    Middlewares = [Declaration("/apps/demo", "module:x-demo:0.9.0", reference, [])]
                });
                await using var app = builder.Build();
                app.UseXShell();
                var exception = await Assert.ThrowsAsync<ServerConfigurationException>(() => app.StartAsync(TestContext.Current.CancellationToken));
                Assert.Contains("options.repositories[0]", exception.Message);
                Assert.DoesNotContain(reference, exception.Message);
            }
        }
        [Theory]
        [InlineData("""{"module":"sensitive","repositories":["/repository/index.json"]}""")]
        [InlineData("""{"Module":null,"root":"module:x-demo:latest","repositories":["/repository/index.json"]}""")]
        public void AddXShell_RejectsTheOldModuleOptionWithMigrationGuidance(string options) {
            // Reject the obsolete property even if a valid root is also configured.
            var builder = WebApplication.CreateBuilder();
            var exception = Assert.Throws<ServerConfigurationException>(() => builder.AddXShell(new ServerConfiguration {
                Middlewares = [new() {
                    Handler = typeof(AppMiddleware).FullName!,
                    Options = JsonSerializer.Deserialize<JsonElement>(options)
                }]
            }));
            Assert.Contains("options.module has been renamed. Use options.root", exception.Message);
            Assert.DoesNotContain("sensitive", exception.Message);
        }
        [Fact]
        public void AddXShell_RejectsTheOldClientOptionWithMigrationGuidance() {
            // The former option is rejected explicitly instead of binding a compatibility alias.
            var builder = WebApplication.CreateBuilder();
            var exception = Assert.Throws<ServerConfigurationException>(() => builder.AddXShell(new ServerConfiguration {
                Middlewares = [new() {
                    Handler = typeof(AppMiddleware).FullName!,
                    Options = JsonSerializer.Deserialize<JsonElement>("""{"client":{"services.test":"sensitive"}}""")
                }]
            }));
            Assert.Contains("options.client has been removed. Use options.xshell", exception.Message);
            Assert.DoesNotContain("sensitive", exception.ToString());
        }
        [Theory]
        [InlineData("""{"navigation":{"options":{"mode":"hash"}}}""")]
        [InlineData("""{"menus":{"options":{"definitions":{"global":{"label":"Application menu"}}}}}""")]
        public async Task UseXShell_PublishesOrdinaryApplicationConfiguration(string services) {
            // Publish the structured application settings without flattening their member names.
            var builder = WebApplication.CreateBuilder(new WebApplicationOptions { EnvironmentName = "Development" });
            builder.WebHost.UseTestServer();
            var expected = JsonSerializer.Deserialize<JsonElement>(services);
            builder.AddXShell(new ServerConfiguration {
                Middlewares = [Declaration("/", "module:x-demo:0.9.0", "/repository/index.json", new() { ["services"] = expected })]
            });
            await using var app = builder.Build();
            app.UseXShell();
            var token = TestContext.Current.CancellationToken;
            await app.StartAsync(token);
            using var client = app.GetTestClient();
            using var index = BootstrapFilesBuilderTests.ReadEmbeddedConfiguration(await client.GetStringAsync("/index.js", token));
            Assert.Equal("module:x-demo:0.9.0", index.RootElement.GetProperty("root").GetString());

            Assert.True(JsonElement.DeepEquals(expected, index.RootElement.GetProperty("xshell").GetProperty("services")));
            Assert.False(index.RootElement.TryGetProperty("client", out _));
        }
        [Theory]
        [InlineData(true)]
        [InlineData(false)]
        public async Task UseXShell_SharesAMountAndUsesItsOwnContributionSnapshot(bool registerUnrelatedFirst) {
            // Verify that UseXShell shares amount and uses its own contribution snapshot.
            var builder = WebApplication.CreateBuilder(new WebApplicationOptions { EnvironmentName = "Development" });
            builder.WebHost.UseTestServer();
            IReadOnlyDictionary<string, JsonElement> unrelated = new Dictionary<string, JsonElement> {
                ["example"] = JsonSerializer.SerializeToElement(new { path = "unrelated" })
            };
            if (registerUnrelatedFirst) builder.Services.AddSingleton(unrelated);
            builder.AddXShell(new ServerConfiguration {
                Middlewares = [
                    new ServerConfiguration.Middleware {
                        Handler = typeof(MiddlewareXShellConfigurationTests.LifecyclePublisher).AssemblyQualifiedName!,
                        Path = "/site",
                        Options = JsonSerializer.SerializeToElement(new { key = "path" })
                    },
                    Declaration("/site", "module:x-demo:0.9.0", "/repository/index.json", [])
                ]
            });
            if (!registerUnrelatedFirst) builder.Services.AddSingleton(unrelated);
            await using var app = builder.Build();
            app.UseXShell();
            var token = TestContext.Current.CancellationToken;
            await app.StartAsync(token);
            using var client = app.GetTestClient();
            using var response = await client.GetAsync("/site/index.js", token);
            using var index = BootstrapFilesBuilderTests.ReadEmbeddedConfiguration(await response.Content.ReadAsStringAsync(token));

            Assert.Equal("1", Assert.Single(response.Headers.GetValues("X-Contribution-Calls")));
            Assert.Equal("/site", index.RootElement.GetProperty("xshell").GetProperty("example").GetProperty("path").GetString());
            Assert.Same(unrelated, app.Services.GetRequiredService<IReadOnlyDictionary<string, JsonElement>>());
        }
        [Fact]
        public async Task UseXShell_UsesPublicPathBaseAndKeepsApplicationsIndependent() {
            // Verify that UseXShell uses public path base and keeps applications independent.
            var builder = WebApplication.CreateBuilder(new WebApplicationOptions { EnvironmentName = "Development" });
            builder.WebHost.UseTestServer();
            builder.AddXShell(new ServerConfiguration {
                Middlewares = [
                    Declaration("/apps/admin", "module:x-admin:1.0.0", "/repositories/admin/index.json",
                        new Dictionary<string, JsonElement> { ["services"] = JsonSerializer.SerializeToElement(new { navigation = new { options = new { mode = "hash" } } }) }),
                    Declaration("/portal", "module:x-portal:1.0.0", "/repositories/portal/index.json",
                        new Dictionary<string, JsonElement> { ["services"] = JsonSerializer.SerializeToElement(new { navigation = new { options = new { mode = "history" } } }) })
                ]
            });
            await using var app = builder.Build();
            app.UsePathBase("/gateway");
            app.UseXShell();
            var token = TestContext.Current.CancellationToken;
            await app.StartAsync(token);
            using var client = app.GetTestClient();

            using var redirect = await client.GetAsync("/gateway/apps/admin?view=a%2Fb", token);
            Assert.Equal("/gateway/apps/admin/?view=a%2Fb", redirect.Headers.Location?.OriginalString);
            var admin = await client.GetStringAsync("/gateway/apps/admin/route", token);
            var portal = await client.GetStringAsync("/gateway/portal/route", token);
            Assert.Contains("src=\"/gateway/apps/admin/index.js\"", admin);
            Assert.Contains("src=\"/gateway/portal/index.js\"", portal);
            using var adminIndex = BootstrapFilesBuilderTests.ReadEmbeddedConfiguration(await client.GetStringAsync("/gateway/apps/admin/index.js", token));
            using var portalIndex = BootstrapFilesBuilderTests.ReadEmbeddedConfiguration(await client.GetStringAsync("/gateway/portal/index.js", token));
            Assert.Equal("module:x-admin:1.0.0", adminIndex.RootElement.GetProperty("root").GetString());
            Assert.Equal("/repositories/admin/index.json", adminIndex.RootElement.GetProperty("repositories")[0].GetString());
            Assert.Equal("hash", adminIndex.RootElement.GetProperty("xshell").GetProperty("services").GetProperty("navigation").GetProperty("options").GetProperty("mode").GetString());
            Assert.Equal("module:x-portal:1.0.0", portalIndex.RootElement.GetProperty("root").GetString());
            Assert.Equal("/repositories/portal/index.json", portalIndex.RootElement.GetProperty("repositories")[0].GetString());
            Assert.Equal("history", portalIndex.RootElement.GetProperty("xshell").GetProperty("services").GetProperty("navigation").GetProperty("options").GetProperty("mode").GetString());
            using var outside = await client.GetAsync("/gateway/apps/admin-other", token);
            Assert.Equal(404, (int)outside.StatusCode);
        }
        [Fact]
        public async Task UseXShell_RendersTheManifestAtThePublicApplicationMount() {
            // Host a native manifest under an upstream path base and a configured application mount.
            var builder = WebApplication.CreateBuilder(new WebApplicationOptions { EnvironmentName = "Development" });
            builder.WebHost.UseTestServer();
            builder.AddXShell(new ServerConfiguration {
                Middlewares = [new() {
                    Path = "/store",
                    Handler = typeof(AppMiddleware).FullName!,
                    Options = JsonSerializer.Deserialize<JsonElement>("""
                        {"root":"module:shop:1.0.0","repositories":["/repository/index.json"],"description":"Owning Shop",
                         "manifest":{"short_name":"Shop","display":"standalone","icons":[{"src":"https://example.test/shop.png"}]}}
                        """)
                }, Declaration("/other", "module:shop:1.0.0", "/repository/index.json", [])]
            });
            await using var app = builder.Build();
            app.UsePathBase("/edge");
            app.UseXShell();
            var token = TestContext.Current.CancellationToken;
            await app.StartAsync(token);
            using var client = app.GetTestClient();
            Assert.Contains("href=\"/edge/store/manifest.webmanifest\"", await client.GetStringAsync("/edge/store/orders", token));
            Assert.DoesNotContain("rel=\"manifest\"", await client.GetStringAsync("/edge/other/orders", token));
            using var response = await client.GetAsync("/edge/store/manifest.webmanifest", token);
            Assert.Equal("application/manifest+json", response.Content.Headers.ContentType?.MediaType);
            using var manifest = JsonDocument.Parse(await response.Content.ReadAsStringAsync(token));
            foreach (var key in new[] { "id", "start_url", "scope" }) Assert.Equal("/edge/store/", manifest.RootElement.GetProperty(key).GetString());
            Assert.Equal("Owning Shop", manifest.RootElement.GetProperty("name").GetString());
            Assert.Equal("Shop", manifest.RootElement.GetProperty("short_name").GetString());
            using var head = new HttpRequestMessage(HttpMethod.Head, "/edge/store/manifest.webmanifest");
            using var headResponse = await client.SendAsync(head, token);
            Assert.Equal(response.Content.Headers.ContentLength, headResponse.Content.Headers.ContentLength);
            Assert.Empty(await headResponse.Content.ReadAsByteArrayAsync(token));
        }
        [Fact]
        public async Task UseXShell_RejectsConfigurationInTheBundledBootstrapTree() {
            // Verify that UseXShell rejects configuration in the bundled bootstrap tree.
            var builder = WebApplication.CreateBuilder(new WebApplicationOptions { EnvironmentName = "Development" });
            builder.WebHost.UseTestServer();
            var path = Path.Combine(BootstrapFilesBuilder.GetTemplatePath(true), "index.html");
            builder.Services.AddSingleton(new ServerConfigurationContext(path, path));
            builder.AddXShell(new ServerConfiguration {
                Middlewares = [Declaration("/", "module:x-demo:0.9.0", "/repository/index.json", [])]
            });
            await using var app = builder.Build();
            app.UseXShell();

            var error = await Assert.ThrowsAsync<ServerConfigurationException>(() => app.StartAsync(TestContext.Current.CancellationToken));

            Assert.Contains("outside the bundled bootstrap directory", error.Message);
            Assert.DoesNotContain(path, error.Message);
        }

        // methods private
        private static ServerConfiguration.Middleware Declaration(string path, string module, string repositoryUrl, Dictionary<string, JsonElement> xshell) {
            // Build the middleware declaration passed to the test host.
            return new() {
                Handler = typeof(AppMiddleware).FullName!,
                Path = path,
                Options = JsonSerializer.SerializeToElement(new { root = module, repositories = new[] { repositoryUrl }, xshell })
            };
        }
    }
}
