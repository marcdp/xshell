using System.Net;
using System.Security.Claims;
using System.Text.Json;
using DProjects.Factories;
using DProjects.Fs;
using DProjects.Fs.Http;
using DProjects.XShell.Middlewares;
using DProjects.XShell.Services;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.TestHost;
using Microsoft.Extensions.DependencyInjection;

namespace DProjects.XShell.Test {

    public sealed class FilesystemShareMiddlewareTests {

        [Theory]
        [InlineData("readOnly", FilesystemHttpMiddleware.Modes.ReadOnly)]
        [InlineData("readWrite", FilesystemHttpMiddleware.Modes.ReadWrite)]
        [InlineData("writeOnly", FilesystemHttpMiddleware.Modes.WriteOnly)]
        public void Deserialize_BindsTheSupportedModeNames(string mode, FilesystemHttpMiddleware.Modes expected) {
            var json = JsonSerializer.SerializeToElement(new { filesystemUrl = "mem:", mode });
            var options = (FilesystemShareMiddleware.Options)ServerConfigurationLoader.Deserialize(json, typeof(FilesystemShareMiddleware.Options));

            Assert.Equal(expected, options.Mode);
            Assert.Equal("/", options.FilesystemPath);
            Assert.Empty(options.UrlPath);
        }

        [Theory]
        [InlineData("""{"mode":"ReadWrite"}""", "mode")]
        [InlineData("""{"mode":"readWrite, readOnly"}""", "mode")]
        [InlineData("""{"mode":1}""", "mode")]
        [InlineData("""{"other":"private-marker"}""", "other")]
        public void Prepare_RejectsInvalidFilesystemOptions(string options, string property) {
            var exception = Assert.Throws<ServerConfigurationException>(() => MiddlewareRegistration.Prepare([
                new Extensions.MiddlewareConfig {
                    Implementation = typeof(FilesystemShareMiddleware).AssemblyQualifiedName!,
                    Path = "/shares",
                    Options = JsonSerializer.Deserialize<JsonElement>(options)
                }
            ]));

            Assert.Contains($"middlewares[0].options.{property}", exception.Message);
            Assert.DoesNotContain("private-marker", exception.Message);
        }

        [Fact]
        public async Task UseXShell_PreservesAuthorizationPoliciesAndTheUpstreamPathBase() {
            // Supply test identities upstream of the real filesystem authorization middleware.
            var builder = WebApplication.CreateBuilder(new WebApplicationOptions { EnvironmentName = "Development" });
            builder.WebHost.UseTestServer();
            builder.Services.AddAuthorization(options => options.AddPolicy("Documents", policy => policy.RequireClaim("scope", "read")));
            builder.Services.AddFactoryByUrl<IFilesystem>(options => options.AddFactory<FilesystemMemFactory>());
            await using var app = builder.Build();
            app.UsePathBase("/gateway");
            app.Use(async (context, next) => {
                var identity = context.Request.Query["identity"].ToString();
                if (identity.Length > 0) {
                    context.User = new ClaimsPrincipal(new ClaimsIdentity([new Claim("scope", identity)], "test"));
                }
                await next();
            });
            app.UseXShell(new Extensions.Configuration {
                App = new Extensions.AppConfig { Module = "module:x-demo:0.9.0" },
                Middlewares = [new Extensions.MiddlewareConfig {
                    Implementation = typeof(FilesystemShareMiddleware).FullName!,
                    Path = "/shares/documents",
                    Options = JsonSerializer.SerializeToElement(new { filesystemUrl = "mem:", authorizationPolicy = "Documents" })
                }]
            });
            var token = TestContext.Current.CancellationToken;
            await app.StartAsync(token);
            using var client = app.GetTestClient();

            using var anonymous = await client.GetAsync("/gateway/shares/documents", token);
            using var denied = await client.GetAsync("/gateway/shares/documents?identity=other", token);
            using var authorized = await client.GetAsync("/gateway/shares/documents?identity=read", token);

            Assert.Equal(HttpStatusCode.Unauthorized, anonymous.StatusCode);
            Assert.Equal(HttpStatusCode.Forbidden, denied.StatusCode);
            Assert.Equal(HttpStatusCode.OK, authorized.StatusCode);
            Assert.Equal("/gateway/shares/documents", Assert.Single(authorized.Headers.GetValues(FilesystemHttp.HEADER_FS_PATH_PREFIX)));
        }
    }
}
