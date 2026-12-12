using System.Text.Json;
using DProjects.XShell.Configuration;
using DProjects.XShell.Services;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;
using Microsoft.Extensions.DependencyInjection;

namespace DProjects.XShell.Test {

    // Verifies path translation, mount precedence, and restoration of the original request path.
    public sealed class MiddlewareMountTests {

        // inner classes
        public sealed class PathTraceMiddleware(RequestDelegate next, PathTraceMiddleware.Options options) {
            public sealed class Options {
                public string Name { get; init; } = "";
                public bool Stop { get; init; }
                public bool Fail { get; init; }
            }

            public async Task InvokeAsync(HttpContext context) {
                // Observe both sides of the continuation and exercise early exits.
                TracePath(context, options.Name + " before");
                if (options.Fail) throw new InvalidOperationException();
                if (options.Stop) {
                    context.Response.StatusCode = StatusCodes.Status202Accepted;
                    return;
                }
                try {
                    await next(context);
                } finally {
                    TracePath(context, options.Name + " after");
                }
            }
        }

        // methods
        [Theory]
        [InlineData("", "/ordinary", "/gateway", "/ordinary")]
        [InlineData("/", "/ordinary", "/gateway", "/ordinary")]
        [InlineData("/temp", "/temp", "/gateway/temp", "")]
        [InlineData("/temp", "/Temp/", "/gateway/Temp", "/")]
        [InlineData("/filesystems/documents", "/filesystems/documents/file.txt", "/gateway/filesystems/documents", "/file.txt")]
        public async Task Register_ExposesLocalPathsAndPreservesDownstreamRequest(string mountPath, string path, string localBase, string localPath) {
            // Verify that the middleware mount code exposes local paths and preserves downstream request.
            using var services = new ServiceCollection().BuildServiceProvider();
            var app = BuildPipeline(services, Declaration(mountPath, "mounted"));
            var context = CreateRequest(path);

            await app(context);

            Assert.Equal([
                $"mounted before:{localBase}|{localPath}|?key=value",
                $"end:/gateway|{path}|?key=value",
                $"mounted after:{localBase}|{localPath}|?key=value"
            ], context.Response.Headers["X-Path"].ToArray());
            AssertOriginalPaths(context, path);
        }
        [Theory]
        [InlineData("/temporary")]
        [InlineData("/temp-other")]
        [InlineData("/unrelated/temp")]
        public async Task Register_MatchesCompleteSegments(string path) {
            // Verify that the middleware mount code matches complete segments.
            using var services = new ServiceCollection().BuildServiceProvider();
            var app = BuildPipeline(services, Declaration("/temp", "mounted"));
            var context = CreateRequest(path);

            await app(context);

            Assert.Equal([$"end:/gateway|{path}|?key=value"], context.Response.Headers["X-Path"].ToArray());
            AssertOriginalPaths(context, path);
        }
        [Fact]
        public async Task Register_OverlappingAndDuplicateMountsRunInOrderUntilHandled() {
            // Verify that registering overlapping and duplicate mounts run in order until handled.
            using var services = new ServiceCollection().BuildServiceProvider();
            var app = BuildPipeline(services, Declaration("/temp", "first"), Declaration("/temp/files", "second"),
                Declaration("/temp", "third", stop: true), Declaration("/temp/files", "unreached"));
            var context = CreateRequest("/temp/files/item");

            await app(context);

            Assert.Equal([
                "first before:/gateway/temp|/files/item|?key=value",
                "second before:/gateway/temp/files|/item|?key=value",
                "third before:/gateway/temp|/files/item|?key=value",
                "second after:/gateway/temp/files|/item|?key=value",
                "first after:/gateway/temp|/files/item|?key=value"
            ], context.Response.Headers["X-Path"].ToArray());
            Assert.Equal(StatusCodes.Status202Accepted, context.Response.StatusCode);
            AssertOriginalPaths(context, "/temp/files/item");
        }
        [Theory]
        [InlineData(false)]
        [InlineData(true)]
        public async Task Register_RestoresOriginalPathsWhenMiddlewareThrows(bool throwDownstream) {
            // Verify that registration restores original paths when middleware throws.
            using var services = new ServiceCollection().BuildServiceProvider();
            var app = BuildPipeline(services, Declaration("/temp", "first", fail: !throwDownstream),
                Declaration("/temp/files", "second", fail: throwDownstream));
            var context = CreateRequest("/temp/files/item");

            await Assert.ThrowsAsync<InvalidOperationException>(() => app(context));

            AssertOriginalPaths(context, "/temp/files/item");
            if (throwDownstream) {
                Assert.Contains("first after:/gateway/temp|/files/item|?key=value", context.Response.Headers["X-Path"].ToArray());
            }
        }

        // methods private
        private static RequestDelegate BuildPipeline(IServiceProvider services, params ServerConfiguration.Middleware[] declarations) {
            // Exercise the same native middleware registration used by UseXShell.
            var builder = new ApplicationBuilder(services);
            var middleware = MiddlewareRegistration.Prepare(declarations).Registrations;
            for (var index = 0; index < middleware.Length; index++) middleware[index].Register(builder, index);
            builder.Run(context => {
                TracePath(context, "end");
                return Task.CompletedTask;
            });
            return builder.Build();
        }
        private static ServerConfiguration.Middleware Declaration(string path, string name, bool stop = false, bool fail = false) {
            // Build the middleware declaration passed to the test host.
            return new() {
                Handler = typeof(PathTraceMiddleware).AssemblyQualifiedName!,
                Path = path,
                Options = JsonSerializer.SerializeToElement(new { name, stop, fail })
            };
        }
        private static DefaultHttpContext CreateRequest(string path) {
            // Construct a request context with the path exercised by the mount test.
            var context = new DefaultHttpContext();
            context.Request.Path = path;
            context.Request.PathBase = "/gateway";
            context.Request.QueryString = new QueryString("?key=value");
            return context;
        }
        private static void AssertOriginalPaths(HttpContext context, string path) {
            // Check that the middleware mount restores the original request paths.
            Assert.Equal(path, context.Request.Path.Value);
            Assert.Equal("/gateway", context.Request.PathBase.Value);
            Assert.Equal("?key=value", context.Request.QueryString.Value);
            Assert.Empty(context.Items);
        }
        private static void TracePath(HttpContext context, string label) {
            // Record the path observed inside the mount so the test can verify path restoration.
            context.Response.Headers.Append("X-Path", $"{label}:{context.Request.PathBase}|{context.Request.Path}|{context.Request.QueryString}");
        }
    }
}
