using System.Text.Json;
using DProjects.XShell.Middlewares;
using DProjects.XShell.Services;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.TestHost;
using Microsoft.Extensions.DependencyInjection;

namespace DProjects.XShell.Test {

    public sealed class XShellWebMiddlewareTests {

        [Theory]
        [InlineData("basePath")]
        [InlineData("unknown")]
        public void AddXShell_RejectsUnknownApplicationOptions(string property) {
            var builder = WebApplication.CreateBuilder();
            var declaration = new Extensions.MiddlewareConfig {
                Handler = typeof(XShellWebMiddleware).FullName!,
                Options = JsonSerializer.SerializeToElement(new Dictionary<string, string> { [property] = "sensitive" })
            };

            var exception = Assert.Throws<ServerConfigurationException>(() =>
                builder.AddXShell(new Extensions.Configuration { Middlewares = [declaration] }));

            Assert.Contains($"middlewares[0].options.{property}", exception.Message);
            Assert.DoesNotContain("sensitive", exception.Message);
        }

        [Theory]
        [InlineData("""{"sources":["/repository/index.json"]}""", "options.module")]
        [InlineData("""{"module":"sensitive","sources":["/repository/index.json"]}""", "options.module")]
        [InlineData("""{"module":"module:x-demo:0.9.0"}""", "options.sources")]
        [InlineData("""{"module":"module:x-demo:0.9.0","sources":[]}""", "options.sources")]
        [InlineData("""{"module":"module:x-demo:0.9.0","sources":[" "]}""", "options.sources")]
        [InlineData("""{"module":"module:x-demo:0.9.0","sources":["file:///sensitive/index.json"]}""", "options.sources[0]")]
        [InlineData("""{"module":"module:x-demo:0.9.0","sources":["/repository/index.json"],"client":{"app.environment":"sensitive"}}""", "options.client")]
        [InlineData("""{"module":"module:x-demo:0.9.0","sources":["/repository/index.json"],"client":{"app.params.mode":"sensitive"}}""", "options.client")]
        [InlineData("""{"module":"module:x-demo:0.9.0","sources":["/repository/index.json"],"client":{"services.temp.options.url":{"constructor":"sensitive"}}}""", "options.client")]
        [InlineData("""{"module":"module:x-demo:0.9.0","sources":["/repository/index.json"],"client":{"services.temp.options":{},"services.temp.options.url":"/other"}}""", "overlaps")]
        public async Task UseXShell_RejectsInvalidApplicationOptionsWithoutEchoingValues(string json, string error) {
            var builder = WebApplication.CreateBuilder(new WebApplicationOptions { EnvironmentName = "Development" });
            builder.WebHost.UseTestServer();
            builder.AddXShell(new Extensions.Configuration {
                Middlewares = [new Extensions.MiddlewareConfig { Handler = typeof(XShellWebMiddleware).FullName!, Options = JsonSerializer.Deserialize<JsonElement>(json) }]
            });
            await using var app = builder.Build();
            app.UseXShell();

            var exception = await Assert.ThrowsAsync<ServerConfigurationException>(() => app.StartAsync(TestContext.Current.CancellationToken));

            Assert.Contains(error, exception.Message);
            Assert.DoesNotContain("sensitive", exception.Message);
        }

        [Theory]
        [InlineData("services.navigation.options.mode", "\"hash\"")]
        [InlineData("services.menus.options.definitions.global.label", "\"Application menu\"")]
        public async Task UseXShell_PublishesOrdinaryClientOptions(string path, string value) {
            var builder = WebApplication.CreateBuilder(new WebApplicationOptions { EnvironmentName = "Development" });
            builder.WebHost.UseTestServer();
            builder.AddXShell(new Extensions.Configuration {
                Middlewares = [Declaration("/", "module:x-demo:0.9.0", "/repository/index.json",
                    new Dictionary<string, JsonElement> { [path] = JsonSerializer.Deserialize<JsonElement>(value) })]
            });
            await using var app = builder.Build();
            app.UseXShell();
            var token = TestContext.Current.CancellationToken;
            await app.StartAsync(token);
            using var client = app.GetTestClient();
            var html = await client.GetStringAsync("/", token);

            Assert.Contains($"name=\"xshell:{path}\" content=\"{System.Net.WebUtility.HtmlEncode(value)}\"", html);
        }

        [Fact]
        public async Task UseXShell_UsesPublicPathBaseAndKeepsApplicationsIndependent() {
            var builder = WebApplication.CreateBuilder(new WebApplicationOptions { EnvironmentName = "Development" });
            builder.WebHost.UseTestServer();
            builder.AddXShell(new Extensions.Configuration {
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
            Assert.Contains("content=\"/gateway/apps/admin\"", admin);
            Assert.Contains("src=\"/gateway/apps/admin/index.js\"", admin);
            Assert.Contains("content=\"module:x-admin:1.0.0\"", admin);
            Assert.Contains("content=\"/repositories/admin/index.json\"", admin);
            Assert.Contains("content=\"&quot;hash&quot;\"", admin);
            Assert.Contains("content=\"/gateway/portal\"", portal);
            Assert.Contains("content=\"module:x-portal:1.0.0\"", portal);
            Assert.Contains("content=\"/repositories/portal/index.json\"", portal);
            Assert.Contains("content=\"&quot;history&quot;\"", portal);
            using var outside = await client.GetAsync("/gateway/apps/admin-other", token);
            Assert.Equal(404, (int)outside.StatusCode);
        }

        [Fact]
        public async Task UseXShell_RejectsConfigurationInTheBundledBootstrapTree() {
            var builder = WebApplication.CreateBuilder(new WebApplicationOptions { EnvironmentName = "Development" });
            builder.WebHost.UseTestServer();
            var path = Path.Combine(XShellWebMiddleware.GetResourcePath(true), "bootstrap", "index.html");
            builder.Services.AddSingleton(new ServerConfigurationContext(path, path));
            builder.AddXShell(new Extensions.Configuration {
                Middlewares = [Declaration("/", "module:x-demo:0.9.0", "/repository/index.json", [])]
            });
            await using var app = builder.Build();
            app.UseXShell();

            var error = await Assert.ThrowsAsync<ServerConfigurationException>(() => app.StartAsync(TestContext.Current.CancellationToken));

            Assert.Contains("outside the bundled bootstrap directory", error.Message);
            Assert.DoesNotContain(path, error.Message);
        }

        private static Extensions.MiddlewareConfig Declaration(string path, string module, string source, Dictionary<string, JsonElement> client) => new() {
            Handler = typeof(XShellWebMiddleware).FullName!,
            Path = path,
            Options = JsonSerializer.SerializeToElement(new { module, sources = new[] { source }, client })
        };
    }
}
