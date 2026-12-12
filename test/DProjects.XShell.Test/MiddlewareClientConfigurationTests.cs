using System.Text.Json;
using DProjects.XShell.Configuration;
using DProjects.XShell.Endpoints;
using DProjects.XShell.Middlewares;
using DProjects.XShell.Services;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;
using Microsoft.Extensions.DependencyInjection;

namespace DProjects.XShell.Test {

    public sealed class MiddlewareClientConfigurationTests {

        // inner classes
        // Minimal middleware fixtures exercise discovery without starting a server.
        public abstract class ForwardingMiddleware(RequestDelegate next) {

            // methods
            public Task InvokeAsync(HttpContext context) => next(context);
        }
        public sealed class NoContribution(RequestDelegate next) : ForwardingMiddleware(next);
        public sealed class LifecyclePublisher(RequestDelegate next, LifecyclePublisher.Options options) {

            // inner classes
            public sealed class Options {

                // props
                public string Key { get; init; } = "";
                internal int Calls { get; set; }
            }

            // methods
            public static Dictionary<string, object?> GetClientConfiguration(string path, Options options) {
                options.Calls++;
                return new() { [options.Key] = path };
            }
            public Task InvokeAsync(HttpContext context) {
                context.Response.Headers["X-Contribution-Calls"] = options.Calls.ToString();
                return next(context);
            }
        }
        public sealed class ValuePublisher : ForwardingMiddleware {

            // inner classes
            public sealed class Options {

                // props
                public string Key { get; init; } = "";
                public JsonElement Value { get; init; }
            }

            // ctor
            public ValuePublisher(RequestDelegate next, Options options) : base(next) { }

            // methods
            public static Dictionary<string, object?> GetClientConfiguration(string path, Options options) => new() { [options.Key] = options.Value };
        }
        public sealed class RichPublisher(RequestDelegate next) : ForwardingMiddleware(next) {

            // inner classes
            public sealed record Example(string PublicName);

            // props
            internal static List<int> Source { get; set; } = [];
            internal static JsonElement Element { get; set; }

            // methods
            public static Dictionary<string, object?> GetClientConfiguration(string path) => new() {
                ["example.path"] = path,
                ["example.string"] = "true",
                ["example.number"] = 100,
                ["example.boolean"] = true,
                ["example.null"] = null,
                ["example.array"] = Source,
                ["example.object"] = new { Features = Source },
                ["example.dictionary"] = new Dictionary<string, string> { ["MixedCase"] = "mixed" },
                ["example.record"] = new Example("example"),
                ["example.element"] = Element
            };
        }
        public sealed class InvalidSignature(RequestDelegate next) : ForwardingMiddleware(next) {

            // methods
            public object GetClientConfiguration(string path) => new();
        }
        public sealed class AmbiguousPublisher(RequestDelegate next) : ForwardingMiddleware(next) {

            // methods
            public static Dictionary<string, object?> GetClientConfiguration(string path) => new();

            // methods private
            private static Dictionary<string, object?> GetClientConfiguration() => new();
        }
        public sealed class NullPublisher(RequestDelegate next) : ForwardingMiddleware(next) {

            // methods
            public static Dictionary<string, object?> GetClientConfiguration(string path) => null!;
        }
        public sealed class FaultingPublisher(RequestDelegate next) : ForwardingMiddleware(next) {

            // methods
            public static Dictionary<string, object?> GetClientConfiguration(string path) => throw new InvalidOperationException("private-marker");
        }
        public sealed class CanceledPublisher(RequestDelegate next) : ForwardingMiddleware(next) {

            // methods
            public static Dictionary<string, object?> GetClientConfiguration(string path) => throw new OperationCanceledException();
        }
        public sealed class UnsupportedPublisher(RequestDelegate next) : ForwardingMiddleware(next) {

            // methods
            public static Dictionary<string, object?> GetClientConfiguration(string path) => new() { ["example.value"] = (Action)(() => { }) };
        }
        public sealed class CyclicPublisher(RequestDelegate next) : ForwardingMiddleware(next) {

            // methods
            public static Dictionary<string, object?> GetClientConfiguration(string path) {
                var cyclic = new List<object>();
                cyclic.Add(cyclic);
                return new() { ["example.value"] = cyclic };
            }
        }

        // methods
        [Fact]
        public async Task Prepare_CollectsOnceFromTheOptionsInstanceUsedForActivation() {
            // Preparation precedes pipeline construction and uses the same bound options.
            var prepared = MiddlewareRegistration.Prepare([
                Declaration<LifecyclePublisher>("/one", """{"key":"example.first"}"""),
                Declaration<LifecyclePublisher>("/two", """{"key":"example.second"}"""),
                Declaration<NoContribution>("/")
            ]);
            Assert.Equal(["example.first", "example.second"], prepared.ClientConfiguration.Keys);
            Assert.Equal("/one", prepared.ClientConfiguration["example.first"].GetString());
            Assert.Equal("/two", prepared.ClientConfiguration["example.second"].GetString());

            using var services = new ServiceCollection().BuildServiceProvider();
            var builder = new ApplicationBuilder(services);
            for (var index = 0; index < prepared.Registrations.Length; index++) prepared.Registrations[index].Register(builder, index);
            var pipeline = builder.Build();
            foreach (var path in new[] { "/one", "/two" }) {
                var context = new DefaultHttpContext();
                context.Request.Path = path;
                await pipeline(context);
                Assert.Equal("1", context.Response.Headers["X-Contribution-Calls"].ToString());
            }
        }
        [Fact]
        public void Prepare_SnapshotsJsonCompatibleValuesFromMiddlewareWithoutOptions() {
            // Mutating or disposing the original data must leave the entire prepared snapshot intact.
            using var raw = JsonDocument.Parse("""{"data":true}""");
            var source = new List<int> { 2, 4 };
            RichPublisher.Source = source;
            RichPublisher.Element = raw.RootElement;
            var values = MiddlewareRegistration.Prepare([Declaration<RichPublisher>("/nested")]).ClientConfiguration;
            source[0] = 99;
            raw.Dispose();

            Assert.Equal("/nested", values["example.path"].GetString());
            Assert.Equal("true", values["example.string"].GetString());
            Assert.Equal(100, values["example.number"].GetInt32());
            Assert.True(values["example.boolean"].GetBoolean());
            Assert.Equal(JsonValueKind.Null, values["example.null"].ValueKind);
            Assert.Equal(2, values["example.array"][0].GetInt32());
            Assert.Equal(2, values["example.object"].GetProperty("features")[0].GetInt32());
            Assert.Equal("mixed", values["example.dictionary"].GetProperty("MixedCase").GetString());
            Assert.Equal("example", values["example.record"].GetProperty("publicName").GetString());
            Assert.True(values["example.element"].GetProperty("data").GetBoolean());
        }
        [Theory]
        [InlineData(typeof(InvalidSignature), "Expected one public static method")]
        [InlineData(typeof(AmbiguousPublisher), "Expected one public static method")]
        [InlineData(typeof(NullPublisher), "non-null configuration dictionary")]
        [InlineData(typeof(FaultingPublisher), "Could not collect client configuration")]
        [InlineData(typeof(UnsupportedPublisher), "could not be serialized as JSON")]
        [InlineData(typeof(CyclicPublisher), "could not be serialized as JSON")]
        public void Prepare_RejectsInvalidConventionsAndValuesWithoutExposingExceptionDetails(Type type, string error) {
            var exception = Assert.Throws<ServerConfigurationException>(() => MiddlewareRegistration.Prepare([
                new ServerConfiguration.Middleware { Handler = type.AssemblyQualifiedName! }
            ]));

            Assert.StartsWith("middlewares[0].GetClientConfiguration:", exception.Message);
            Assert.Contains(error, exception.Message);
            Assert.DoesNotContain("private-marker", exception.ToString());
        }
        [Fact]
        public void Prepare_PreservesCancellationFromTheContributionMethod() {
            Assert.Throws<OperationCanceledException>(() => MiddlewareRegistration.Prepare([Declaration<CanceledPublisher>()]));
        }
        [Fact]
        public void Prepare_ChecksAllDeclarationsBeforeCollectingContributions() {
            var exception = Assert.Throws<ServerConfigurationException>(() =>
                MiddlewareRegistration.Prepare([Declaration<CanceledPublisher>(), Declaration<NoContribution>("/invalid/")]));

            Assert.StartsWith("middlewares[1].path:", exception.Message);
        }
        [Fact]
        public void Prepare_AcceptsEqualValuesRegardlessOfObjectPropertyOrder() {
            var values = MiddlewareRegistration.Prepare([
                Value("example.config", """{"one":1,"two":[2,3]}"""),
                Value("example.config", """{"two":[2,3],"one":1}"""),
                Value("example.other", "true")
            ]).ClientConfiguration;

            Assert.Equal(["example.config", "example.other"], values.Keys);
        }
        [Theory]
        [InlineData("example.options", "example.options", "Conflicting")]
        [InlineData("example.options", "example.options.url", "overlaps")]
        [InlineData("example.options.url", "example.options", "overlaps")]
        public void Prepare_RejectsConflictingContributionsWithBothDeclarationIndexes(string first, string second, string message) {
            var exception = Assert.Throws<ServerConfigurationException>(() => MiddlewareRegistration.Prepare([
                Value(first, """{"url":"private-marker"}"""), Value(second, "true")
            ]));

            Assert.Contains("middlewares[1].GetClientConfiguration", exception.Message);
            Assert.Contains("middlewares[0]", exception.Message);
            Assert.Contains(first, exception.Message);
            Assert.Contains(second, exception.Message);
            Assert.Contains(message, exception.Message);
            Assert.DoesNotContain("private-marker", exception.Message);
        }
        [Theory]
        [InlineData("")]
        [InlineData("example..options")]
        [InlineData("app")]
        [InlineData("app.module")]
        [InlineData("xshell")]
        [InlineData("xshell.services")]
        [InlineData("example.__proto__")]
        [InlineData("constructor.prototype")]
        public void Prepare_RejectsUnsafeContributionPaths(string path) {
            var exception = Assert.Throws<ServerConfigurationException>(() => MiddlewareRegistration.Prepare([Value(path, "true")]));

            Assert.Contains("middlewares[0].GetClientConfiguration: Expected a safe dotted path", exception.Message);
        }
        [Theory]
        [InlineData("""{"__proto__":{"unsafe":true}}""")]
        [InlineData("""{"nested":[{"constructor":{"unsafe":true}}]}""")]
        [InlineData("""[{"nested":{"prototype":{"unsafe":true}}}]""")]
        public void Prepare_RejectsUnsafeNestedKeys(string value) {
            var exception = Assert.Throws<ServerConfigurationException>(() => MiddlewareRegistration.Prepare([Value("example.options", value)]));

            Assert.Contains("contains a forbidden object property", exception.Message);
        }
        [Theory]
        [InlineData("example..options", "true")]
        [InlineData("app.module", "true")]
        [InlineData("xshell", "true")]
        [InlineData("example.constructor", "true")]
        [InlineData("example.options", """{"nested":[{"__proto__":"private-marker"}]}""")]
        [InlineData("example.options", null)]
        public void Merge_RejectsInvalidPathsAndValues(string path, string? json) {
            // Programmatic options can supply an undefined JsonElement.
            Dictionary<string, JsonElement> client = new() { [path] = json == null ? default : JsonSerializer.Deserialize<JsonElement>(json) };
            var contributions = MiddlewareRegistration.Prepare([]).ClientConfiguration;
            var exception = Assert.Throws<ServerConfigurationException>(() => ClientConfiguration.Merge(client, contributions));

            Assert.StartsWith("AppMiddleware options.client: Expected safe dotted paths and JSON values.", exception.Message);
            Assert.DoesNotContain("private-marker", exception.Message);
        }
        [Theory]
        [InlineData("example.options", "example.options.url")]
        [InlineData("example.options.url", "example.options")]
        public void Merge_RejectsOverlapsBetweenApplicationSettingsAndContributions(string appPath, string contributionPath) {
            // Reject parent and child paths regardless of which source supplies the parent.
            var contributions = MiddlewareRegistration.Prepare([Value(contributionPath, "true")]).ClientConfiguration;
            var client = new Dictionary<string, JsonElement> { [appPath] = JsonSerializer.SerializeToElement(false) };
            var exception = Assert.Throws<ServerConfigurationException>(() => ClientConfiguration.Merge(client, contributions));
            Assert.Equal("AppMiddleware options.client: A client setting overlaps a parent or child path.", exception.Message);
        }
        [Theory]
        [InlineData("", "/")]
        [InlineData("/", "/")]
        [InlineData("/uploads", "/uploads")]
        [InlineData("/demo/documents/temp", "/demo/documents/temp")]
        public void Prepare_TempPublishesOnlyItsHttpMount(string mountPath, string expected) {
            var contributions = new Dictionary<string, (JsonElement Value, string Source)>(StringComparer.Ordinal);
            var registrations = EndpointRegistration.Prepare([
                new ServerConfiguration.Endpoint {
                    Handler = typeof(TempEndpoint).FullName!,
                    Path = mountPath,
                    Options = JsonSerializer.SerializeToElement(new { directory = "private-marker" })
                }
            ], contributions);

            var contribution = Assert.Single(ClientConfiguration.Snapshot(contributions));
            Assert.Equal("services.temp.options.url", contribution.Key);
            Assert.Equal(expected, contribution.Value.GetString());
            Assert.Single(registrations);
        }

        // methods private
        private static ServerConfiguration.Middleware Declaration<T>(string path = "", string options = "{}") => new() {
            Handler = typeof(T).AssemblyQualifiedName!,
            Path = path,
            Options = JsonSerializer.Deserialize<JsonElement>(options)
        };
        private static ServerConfiguration.Middleware Value(string key, string json) =>
            Declaration<ValuePublisher>(options: JsonSerializer.Serialize(new { key, value = JsonSerializer.Deserialize<JsonElement>(json) }));
    }
}
