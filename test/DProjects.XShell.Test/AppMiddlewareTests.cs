using System.Text.Json;
using DProjects.XShell.Middlewares;
using DProjects.XShell.Configuration;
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
        public void AddXShell_RejectsUnknownApplicationOptions(string property, string json) {
            // Verify that AddXShell rejects unknown application options.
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
        [InlineData("""{"repositories":["/repository/index.json"]}""", "options.module")]
        [InlineData("""{"module":"sensitive","repositories":["/repository/index.json"]}""", "options.module")]
        [InlineData("""{"module":"module:x-demo:0.9.0"}""", "options.repositories")]
        [InlineData("""{"module":"module:x-demo:0.9.0","repositories":[]}""", "options.repositories")]
        [InlineData("""{"module":"module:x-demo:0.9.0","repositories":[" "]}""", "options.repositories")]
        [InlineData("""{"module":"module:x-demo:0.9.0","repositories":["file:///sensitive/index.json"]}""", "options.repositories[0]")]
        [InlineData("""{"module":"module:x-demo:0.9.0","repositories":["/repository/index.json"],"client":{"app.environment":"sensitive"}}""", "options.client")]
        [InlineData("""{"module":"module:x-demo:0.9.0","repositories":["/repository/index.json"],"client":{"app.params.mode":"sensitive"}}""", "options.client")]
        [InlineData("""{"module":"module:x-demo:0.9.0","repositories":["/repository/index.json"],"client":{"services.temp.options.providers.default.options.url":{"constructor":"sensitive"}}}""", "options.client")]
        [InlineData("""{"module":"module:x-demo:0.9.0","repositories":["/repository/index.json"],"client":{"services.temp.options":{},"services.temp.options.providers.default.options.url":"/other"}}""", "overlaps")]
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
        [InlineData("services.navigation.options.mode", "\"hash\"")]
        [InlineData("services.menus.options.definitions.global.label", "\"Application menu\"")]
        public async Task UseXShell_PublishesOrdinaryClientOptions(string path, string value) {
            // Verify that UseXShell publishes ordinary client options.
            var builder = WebApplication.CreateBuilder(new WebApplicationOptions { EnvironmentName = "Development" });
            builder.WebHost.UseTestServer();
            builder.AddXShell(new ServerConfiguration {
                Middlewares = [Declaration("/", "module:x-demo:0.9.0", "/repository/index.json",
                    new Dictionary<string, JsonElement> { [path] = JsonSerializer.Deserialize<JsonElement>(value) })]
            });
            await using var app = builder.Build();
            app.UseXShell();
            var token = TestContext.Current.CancellationToken;
            await app.StartAsync(token);
            using var client = app.GetTestClient();
            using var index = JsonDocument.Parse(await client.GetByteArrayAsync("/index.json", token));

            Assert.Equal(value, index.RootElement.GetProperty("client").GetProperty(path).GetRawText());
        }
        [Theory]
        [InlineData(true)]
        [InlineData(false)]
        public async Task UseXShell_SharesAMountAndUsesItsOwnContributionSnapshot(bool registerUnrelatedFirst) {
            // Verify that UseXShell shares amount and uses its own contribution snapshot.
            var builder = WebApplication.CreateBuilder(new WebApplicationOptions { EnvironmentName = "Development" });
            builder.WebHost.UseTestServer();
            IReadOnlyDictionary<string, JsonElement> unrelated = new Dictionary<string, JsonElement> {
                ["example.path"] = JsonSerializer.SerializeToElement("unrelated")
            };
            if (registerUnrelatedFirst) builder.Services.AddSingleton(unrelated);
            builder.AddXShell(new ServerConfiguration {
                Middlewares = [
                    new ServerConfiguration.Middleware {
                        Handler = typeof(MiddlewareClientConfigurationTests.LifecyclePublisher).AssemblyQualifiedName!,
                        Path = "/site",
                        Options = JsonSerializer.SerializeToElement(new { key = "example.path" })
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
            using var response = await client.GetAsync("/site/index.json", token);
            using var index = JsonDocument.Parse(await response.Content.ReadAsByteArrayAsync(token));

            Assert.Equal("1", Assert.Single(response.Headers.GetValues("X-Contribution-Calls")));
            Assert.Equal("/site", index.RootElement.GetProperty("client").GetProperty("example.path").GetString());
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
                        new Dictionary<string, JsonElement> { ["services.navigation.options.mode"] = JsonSerializer.SerializeToElement("hash") }),
                    Declaration("/portal", "module:x-portal:1.0.0", "/repositories/portal/index.json",
                        new Dictionary<string, JsonElement> { ["services.navigation.options.mode"] = JsonSerializer.SerializeToElement("history") })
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
            using var adminIndex = JsonDocument.Parse(await client.GetByteArrayAsync("/gateway/apps/admin/index.json", token));
            using var portalIndex = JsonDocument.Parse(await client.GetByteArrayAsync("/gateway/portal/index.json", token));
            Assert.Equal("module:x-admin:1.0.0", adminIndex.RootElement.GetProperty("module").GetString());
            Assert.Equal("/repositories/admin/index.json", adminIndex.RootElement.GetProperty("repositories")[0].GetString());
            Assert.Equal("hash", adminIndex.RootElement.GetProperty("client").GetProperty("services.navigation.options.mode").GetString());
            Assert.Equal("module:x-portal:1.0.0", portalIndex.RootElement.GetProperty("module").GetString());
            Assert.Equal("/repositories/portal/index.json", portalIndex.RootElement.GetProperty("repositories")[0].GetString());
            Assert.Equal("history", portalIndex.RootElement.GetProperty("client").GetProperty("services.navigation.options.mode").GetString());
            using var outside = await client.GetAsync("/gateway/apps/admin-other", token);
            Assert.Equal(404, (int)outside.StatusCode);
        }
        [Fact]
        public async Task UseXShell_RejectsConfigurationInTheBundledBootstrapTree() {
            // Verify that UseXShell rejects configuration in the bundled bootstrap tree.
            var builder = WebApplication.CreateBuilder(new WebApplicationOptions { EnvironmentName = "Development" });
            builder.WebHost.UseTestServer();
            var path = Path.Combine(AppMiddleware.GetResourcePath(true), "bootstrap", "index.html");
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
        private static ServerConfiguration.Middleware Declaration(string path, string module, string repositoryUrl, Dictionary<string, JsonElement> client) {
            // Build the middleware declaration passed to the test host.
            return new() {
                Handler = typeof(AppMiddleware).FullName!,
                Path = path,
                Options = JsonSerializer.SerializeToElement(new { module, repositories = new[] { repositoryUrl }, client })
            };
        }
    }
}
