using System.Net;
using System.Net.Http.Json;
using System.Security.Claims;
using System.Text;
using System.Text.Json;
using DProjects.Factories;
using DProjects.Fs;
using DProjects.Fs.Http;
using DProjects.XShell.Configuration;
using DProjects.XShell.Services;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.TestHost;
using Microsoft.Extensions.DependencyInjection;

namespace DProjects.XShell.Test {

    // Verifies filesystem mount option binding and preservation of host path and authorization settings.
    public sealed class FilesystemHttpMiddlewareTests {

        // fields
        private const string Handler = "DProjects.Fs.Http.FilesystemHttpMiddleware, DProjects.Fs.Http";

        // methods
        [Theory]
        [InlineData(null, FilesystemHttpMiddleware.Modes.ReadOnly)]
        [InlineData("readOnly", FilesystemHttpMiddleware.Modes.ReadOnly)]
        [InlineData("readWrite", FilesystemHttpMiddleware.Modes.ReadWrite)]
        [InlineData("writeOnly", FilesystemHttpMiddleware.Modes.WriteOnly)]
        [InlineData("ReadWrite", FilesystemHttpMiddleware.Modes.ReadWrite)]
        [InlineData("WRITEONLY", FilesystemHttpMiddleware.Modes.WriteOnly)]
        public void Deserialize_BindsTheSupportedModeNames(string? mode, FilesystemHttpMiddleware.Modes expected) {
            // Bind the options class used by the dependency's native constructor.
            var json = mode == null ? JsonSerializer.SerializeToElement(new { filesystemUrl = "mem:" }) :
                JsonSerializer.SerializeToElement(new { filesystemUrl = "mem:", mode });
            var options = (FilesystemHttpMiddleware.Options)ServerConfigurationLoader.Deserialize(json, typeof(FilesystemHttpMiddleware.Options));

            Assert.Equal(expected, options.Mode);
            Assert.Equal("/", options.FilesystemPath);
        }
        [Theory]
        [InlineData("""{"mode":"readOnly, writeOnly"}""", "mode")]
        [InlineData("""{"mode":"readWrite, writeOnly"}""", "mode")]
        [InlineData("""{"mode":"private-marker"}""", "mode")]
        [InlineData("""{"mode":1}""", "mode")]
        [InlineData("""{"mode":"1"}""", "mode")]
        [InlineData("""{"other":"private-marker"}""", "other")]
        [InlineData("""{"urlPath":""}""", "urlPath")]
        public void Prepare_RejectsInvalidFilesystemOptions(string options, string property) {
            // Verify that the filesystem HTTP middleware code rejects invalid filesystem options.
            var exception = Assert.Throws<ServerConfigurationException>(() => MiddlewareRegistration.Prepare([
                new ServerConfiguration.Middleware {
                    Handler = Handler,
                    Path = "/filesystems",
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
            builder.AddXShell(new ServerConfiguration {
                Middlewares = [new ServerConfiguration.Middleware {
                    Handler = Handler,
                    Path = "/filesystems/documents",
                    Options = JsonSerializer.SerializeToElement(new { filesystemUrl = "mem:", mode = "readWrite", authorizationPolicy = "Documents" })
                }]
            });
            await using var app = builder.Build();
            app.UsePathBase("/gateway");
            app.Use(async (context, next) => {
                var identity = context.Request.Query["identity"].ToString();
                if (identity.Length > 0) {
                    context.User = new ClaimsPrincipal(new ClaimsIdentity([new Claim("scope", identity)], "test"));
                }
                await next();
            });
            app.UseXShell();
            var token = TestContext.Current.CancellationToken;
            await app.StartAsync(token);
            using var client = app.GetTestClient();

            using var anonymous = await client.GetAsync("/gateway/filesystems/documents", token);
            using var denied = await client.GetAsync("/gateway/filesystems/documents?identity=other", token);
            using var authorized = await client.GetAsync("/gateway/filesystems/documents?identity=read", token);

            Assert.Equal(HttpStatusCode.Unauthorized, anonymous.StatusCode);
            Assert.Equal(HttpStatusCode.Forbidden, denied.StatusCode);
            Assert.Equal(HttpStatusCode.OK, authorized.StatusCode);
            Assert.Equal("/gateway/filesystems/documents", Assert.Single(authorized.Headers.GetValues(FilesystemHttp.HEADER_FS_PATH_PREFIX)));

            // Exercise metadata through the directly registered middleware and the DI-created provider.
            const string directory = "/gateway/filesystems/documents/reports?identity=read";
            using var contents = new StringContent("", Encoding.UTF8, FilesystemHttp.MIMETYPE_FS_ENTRY_DIRECTORY);
            using var created = await client.PutAsync(directory, contents, token);
            Assert.Equal(HttpStatusCode.Created, created.StatusCode);
            using var patch = JsonContent.Create(new FilesystemHttp.PatchRequest { Metadata = new Dictionary<string, string> { ["scope"] = "documents" } });
            using var updated = await client.PatchAsync(directory, patch, token);
            Assert.Equal(HttpStatusCode.OK, updated.StatusCode);
            using var metadata = new HttpRequestMessage(HttpMethod.Get, directory);
            metadata.Headers.Accept.ParseAdd(FilesystemHttp.MIMETYPE_FS_METADATA);
            using var response = await client.SendAsync(metadata, token);
            Assert.Equal(HttpStatusCode.OK, response.StatusCode);
            Assert.Equal("documents", (await response.Content.ReadFromJsonAsync<Dictionary<string, string>>(token))!["scope"]);
        }
    }
}
