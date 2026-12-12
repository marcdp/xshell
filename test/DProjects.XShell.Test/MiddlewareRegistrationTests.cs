using System.Text.Json;
using DProjects.XShell.Configuration;
using DProjects.XShell.Services;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.TestHost;
using Microsoft.Extensions.DependencyInjection;

namespace DProjects.XShell.Test {

    public sealed class MiddlewareRegistrationTests {

        // inner classes
        // Test middleware follows the same conventions as an external assembly.
        public sealed class ExampleMiddleware {

            // inner classes
            public sealed class Options {

                // props
                public string Message { get; init; } = "default";
                public string Path { get; init; } = "";
            }

            // fields
            private readonly RequestDelegate mNext;
            private readonly Options mOptions;

            // ctor
            public ExampleMiddleware(RequestDelegate next, Options options, ActivationLog log) {
                mNext = next;
                mOptions = options;
                log.Options.Add(options);
            }

            // methods
            public async Task InvokeAsync(HttpContext context, RequestDependency dependency) {
                // Record request order and short-circuit only when the configured path matches.
                context.Response.Headers.Append("X-Example", mOptions.Message);
                if (context.Request.Path == mOptions.Path) {
                    await context.Response.WriteAsync(mOptions.Message + dependency.Suffix);
                    return;
                }
                await mNext(context);
            }
        }
        public sealed class ActivationLog {

            // props
            public List<ExampleMiddleware.Options> Options { get; } = [];
        }
        public sealed class RequestDependency {

            // props
            public string Suffix => " from DI";
        }
        public sealed class NoOptionsMiddleware(RequestDelegate next) {

            // methods
            public Task Invoke(HttpContext context) {
                context.Response.Headers.Append("X-Example", "no-options");
                return next(context);
            }
        }
        public abstract class AbstractMiddleware;
        public sealed class FactoryMiddleware : IMiddleware {

            // methods
            public Task InvokeAsync(HttpContext context, RequestDelegate next) => next(context);
        }
        public sealed class InvalidInvokeMiddleware {

            // methods
            public ValueTask InvokeAsync(HttpContext context) => ValueTask.CompletedTask;
        }
        public sealed class AmbiguousConstructorMiddleware(RequestDelegate next) {

            // ctor
            public AmbiguousConstructorMiddleware(RequestDelegate next, RequestDependency dependency) : this(next) { }

            // methods
            public Task InvokeAsync(HttpContext context) => next(context);
        }
        public sealed class MismatchedOptionsMiddleware(RequestDelegate next) {

            // inner classes
            public sealed class Options;

            // methods
            public Task InvokeAsync(HttpContext context) => next(context);
        }

        // methods
        [Theory]
        [InlineData("DProjects.XShell.UnknownMiddleware", "could not be resolved")]
        [InlineData("Private.Name, https://example.test/secret.dll", "could not be resolved")]
        public void Prepare_ResolvesUnqualifiedNamesOnlyWithinXShell(string reference, string message) {
            var exception = Assert.Throws<ServerConfigurationException>(() =>
                MiddlewareRegistration.Prepare([new ServerConfiguration.Middleware { Handler = reference }]));

            Assert.StartsWith("middlewares[0].handler:", exception.Message);
            Assert.Contains(message, exception.Message);
            Assert.DoesNotContain(reference, exception.Message);
        }
        [Theory]
        [InlineData(typeof(AbstractMiddleware), "public, concrete class")]
        [InlineData(typeof(IMiddleware), "public, concrete class")]
        [InlineData(typeof(System.Text.StringBuilder), "Invoke or InvokeAsync")]
        [InlineData(typeof(FactoryMiddleware), "IMiddleware factory activation is unsupported")]
        [InlineData(typeof(InvalidInvokeMiddleware), "Invoke or InvokeAsync")]
        [InlineData(typeof(AmbiguousConstructorMiddleware), "single public middleware constructor")]
        [InlineData(typeof(MismatchedOptionsMiddleware), "unambiguous constructor parameter")]
        public void Prepare_RejectsUnsupportedConventions(Type type, string message) {
            var exception = Assert.Throws<ServerConfigurationException>(() => MiddlewareRegistration.Prepare([Declaration(type)]));

            Assert.StartsWith("middlewares[0].", exception.Message);
            Assert.Contains(message, exception.Message);
        }
        [Theory]
        [InlineData("""{"message":42}""", "middlewares[1].options.message")]
        [InlineData("""{"unknown":"private-marker"}""", "middlewares[1].options.unknown")]
        [InlineData("""{"message":null}""", "middlewares[1].options.message")]
        public void Prepare_RejectsInvalidOptionsWithTheirDeclarationPath(string options, string path) {
            var exception = Assert.Throws<ServerConfigurationException>(() => MiddlewareRegistration.Prepare([
                Declaration(typeof(NoOptionsMiddleware)), Declaration(typeof(ExampleMiddleware), options)
            ]));

            Assert.Contains(path, exception.Message);
            Assert.DoesNotContain("private-marker", exception.Message);
        }
        [Theory]
        [InlineData(typeof(ExampleMiddleware), """{"message":"private-marker","message":"second"}""")]
        [InlineData(typeof(DProjects.XShell.Middlewares.AppMiddleware),
            """{"client":{"example.settings":{"name":"private-marker","name":"second"}}}""")]
        public void Prepare_RejectsDuplicatePropertiesInProgrammaticOptions(Type handler, string options) {
            var exception = Assert.Throws<ServerConfigurationException>(() =>
                MiddlewareRegistration.Prepare([Declaration(typeof(NoOptionsMiddleware)), Declaration(handler, options)]));

            Assert.Contains("middlewares[1].options", exception.Message);
            Assert.DoesNotContain("private-marker", exception.Message);
        }
        [Fact]
        public void Prepare_RejectsOptionsForMiddlewareWithoutAnOptionsClass() {
            var exception = Assert.Throws<ServerConfigurationException>(() =>
                MiddlewareRegistration.Prepare([Declaration(typeof(NoOptionsMiddleware), """{"message":"private-marker"}""")]));

            Assert.Contains("middlewares[0].options: This middleware does not accept configuration options.", exception.Message);
            Assert.DoesNotContain("private-marker", exception.Message);
        }
        [Fact]
        public void Prepare_ReportsMissingEnvironmentVariableInTypedOptions() {
            var name = "XSHELL_MIDDLEWARE_TEST_" + Guid.NewGuid().ToString("N");
            var exception = Assert.Throws<ServerConfigurationException>(() =>
                MiddlewareRegistration.Prepare([Declaration(typeof(ExampleMiddleware), $$"""{"message":"${env:{{name}}}"}""")]));

            Assert.StartsWith("middlewares[0].options.message:", exception.Message);
            Assert.Contains(name, exception.Message);
        }
        [Fact]
        public async Task UseXShell_ActivatesInDeclarationOrderWithIndependentOptionsAndNativeDi() {
            // Use the real hosting pipeline and exercise both constructor and request-scoped DI.
            var variable = "XSHELL_MIDDLEWARE_TEST_" + Guid.NewGuid().ToString("N");
            Environment.SetEnvironmentVariable(variable, "first");
            try {
                var config = Configuration([
                    Declaration(typeof(NoOptionsMiddleware)),
                    Declaration(typeof(ExampleMiddleware), $$"""{"message":"${env:{{variable}}}"}""", "/handled"),
                    Declaration(typeof(ExampleMiddleware)),
                    Declaration(typeof(ExampleMiddleware)),
                    Declaration(typeof(DProjects.XShell.Middlewares.AppMiddleware),
                        """{"module":"module:x-demo:0.9.0","repositories":["/repository/index.json"]}""")
                ]);
                var builder = CreateBuilder();
                builder.Services.AddSingleton<ActivationLog>();
                builder.Services.AddScoped<RequestDependency>();
                builder.AddXShell(config);
                await using var app = builder.Build();
                app.UseXShell();
                var token = TestContext.Current.CancellationToken;
                await app.StartAsync(token);
                using var client = app.GetTestClient();

                // A handled request bypasses later middleware and XShell's SPA fallback.
                using var handled = await client.GetAsync("/handled", token);
                Assert.Equal("first from DI", await handled.Content.ReadAsStringAsync(token));
                Assert.Equal(["no-options", "first"], handled.Headers.GetValues("X-Example"));

                // Unhandled requests see all middleware in declaration order and reach bootstrap.
                using var fallback = await client.GetAsync("/friendly-route", token);
                var html = await fallback.Content.ReadAsStringAsync(token);
                Assert.Contains("xshell:app.module", html);
                Assert.DoesNotContain(typeof(ExampleMiddleware).FullName!, html);
                Assert.Equal(["no-options", "default", "default"], fallback.Headers.GetValues("X-Example"));
                var options = app.Services.GetRequiredService<ActivationLog>().Options;
                Assert.Equal(3, options.Count);
                Assert.Equal(3, options.Distinct().Count());
            } finally {
                Environment.SetEnvironmentVariable(variable, null);
            }
        }
        [Theory]
        [InlineData(false, "Invoke or InvokeAsync dependencies")]
        [InlineData(true, "constructor dependencies and options")]
        public async Task UseXShell_ReportsMissingDependenciesBeforeServingRequests(bool registerInvocationDependency, string message) {
            var builder = CreateBuilder();
            if (registerInvocationDependency) builder.Services.AddScoped<RequestDependency>();
            builder.AddXShell(Configuration([Declaration(typeof(ExampleMiddleware))]));
            await using var app = builder.Build();
            var exception = await Assert.ThrowsAsync<ServerConfigurationException>(async () => {
                app.UseXShell();
                await app.StartAsync(TestContext.Current.CancellationToken);
            });

            Assert.StartsWith("middlewares[0].handler:", exception.Message);
            Assert.Contains(message, exception.Message);
            Assert.Null(exception.InnerException);
        }

        // methods private
        private static WebApplicationBuilder CreateBuilder() {
            var builder = WebApplication.CreateBuilder(new WebApplicationOptions { EnvironmentName = "Development" });
            builder.WebHost.UseTestServer();
            return builder;
        }
        private static ServerConfiguration Configuration(ServerConfiguration.Middleware[] declarations) => new() {
            Middlewares = declarations
        };
        private static ServerConfiguration.Middleware Declaration(Type type, string? options = null, string path = "") {
            var reference = type.AssemblyQualifiedName!;
            if (options == null) return new ServerConfiguration.Middleware { Handler = reference, Path = path };
            return new ServerConfiguration.Middleware { Handler = reference, Path = path, Options = JsonSerializer.Deserialize<JsonElement>(options) };
        }
    }
}
