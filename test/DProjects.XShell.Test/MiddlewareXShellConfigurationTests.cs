using System.Text.Json;
using DProjects.XShell.Configuration;
using DProjects.XShell.Endpoints;
using DProjects.XShell.Middlewares;
using DProjects.XShell.Services;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;
using Microsoft.Extensions.DependencyInjection;

namespace DProjects.XShell.Test {

    // Checks collection, validation, and composition of XShell configuration contributed by middleware.
    public sealed class MiddlewareXShellConfigurationTests {

        // inner classes
        // Minimal middleware fixtures exercise discovery without starting a server.
        public abstract class ForwardingMiddleware(RequestDelegate next) {
            public Task InvokeAsync(HttpContext context) {
                // Forward the request unchanged to the next middleware.
                return next(context);
            }
        }
        public sealed class NoContribution(RequestDelegate next) : ForwardingMiddleware(next);
        public sealed class LifecyclePublisher(RequestDelegate next, LifecyclePublisher.Options options) {
            public sealed class Options {
                public string Key { get; init; } = "";
                internal int Calls { get; set; }
            }

            public static Dictionary<string, object?> GetXShellConfiguration(string path, Options options) {
                // Record contribution collection on the options instance shared with request handling.
                options.Calls++;
                return new() { ["example"] = new Dictionary<string, object?> { [options.Key] = path } };
            }
            public Task InvokeAsync(HttpContext context) {
                // Pass the request to the next handler so middleware order can be observed.
                context.Response.Headers["X-Contribution-Calls"] = options.Calls.ToString();
                return next(context);
            }
        }
        public sealed class ValuePublisher : ForwardingMiddleware {
            public sealed class Options {
                public string Key { get; init; } = "";
                public JsonElement Value { get; init; }
            }

            public ValuePublisher(RequestDelegate next, Options options) : base(next) { }

            public static Dictionary<string, object?> GetXShellConfiguration(string path, Options options) {
                // Publish the fixture's client options so the test can inspect the resulting snapshot.
                return new() { [options.Key] = options.Value };
            }
        }
        public sealed class RichPublisher(RequestDelegate next) : ForwardingMiddleware(next) {
            public sealed record Example(string PublicName);

            internal static List<int> Source { get; set; } = [];
            internal static JsonElement Element { get; set; }

            public static Dictionary<string, object?> GetXShellConfiguration(string path) {
                // Supply several JSON value kinds for the contribution snapshot assertions.
                return new() { ["example"] = new Dictionary<string, object?> {
                    ["path"] = path, ["string"] = "true", ["number"] = 100, ["boolean"] = true, ["null"] = null,
                    ["array"] = Source, ["object"] = new { Features = Source }, ["dictionary"] = new Dictionary<string, string> { ["MixedCase"] = "mixed" },
                    ["record"] = new Example("example"), ["element"] = Element
                } };
            }
        }
        public sealed class InvalidSignature(RequestDelegate next) : ForwardingMiddleware(next) {
            public object GetXShellConfiguration(string path) {
                // Supply an unsupported contribution signature for the registration test.
                return new();
            }
        }
        public sealed class AmbiguousPublisher(RequestDelegate next) : ForwardingMiddleware(next) {
            public static Dictionary<string, object?> GetXShellConfiguration(string path) {
                // Contribute an overload so the collector must reject an ambiguous method.
                return new();
            }

            private static Dictionary<string, object?> GetXShellConfiguration() {
                // Contribute an overload so the collector must reject an ambiguous method.
                return new();
            }
        }
        public sealed class NullPublisher(RequestDelegate next) : ForwardingMiddleware(next) {
            public static Dictionary<string, object?> GetXShellConfiguration(string path) {
                // Return a null contribution to exercise the collector's validation.
                return null!;
            }
        }
        public sealed class FaultingPublisher(RequestDelegate next) : ForwardingMiddleware(next) {
            public static Dictionary<string, object?> GetXShellConfiguration(string path) {
                // Make contribution collection fail without returning any options.
                throw new InvalidOperationException("private-marker");
            }
        }
        public sealed class CanceledPublisher(RequestDelegate next) : ForwardingMiddleware(next) {
            public static Dictionary<string, object?> GetXShellConfiguration(string path) {
                // Simulate cancellation while collecting XShell configuration.
                throw new OperationCanceledException();
            }
        }
        public sealed class UnsupportedPublisher(RequestDelegate next) : ForwardingMiddleware(next) {
            public static Dictionary<string, object?> GetXShellConfiguration(string path) {
                // Supply a delegate as a contribution value to exercise JSON validation.
                return new() { ["example"] = (Action)(() => { }) };
            }
        }
        public sealed class CyclicPublisher(RequestDelegate next) : ForwardingMiddleware(next) {
            public static Dictionary<string, object?> GetXShellConfiguration(string path) {
                // Supply a self-referencing value to exercise JSON cycle handling.
                var cyclic = new List<object>();
                cyclic.Add(cyclic);
                return new() { ["example"] = cyclic };
            }
        }

        public sealed class ObsoletePublisher(RequestDelegate next) : ForwardingMiddleware(next) {
            public static Dictionary<string, object?> GetClientConfiguration(string path) {
                // Flag any accidental invocation of the removed publication convention.
                throw new InvalidOperationException("The legacy method must never be invoked.");
            }
        }

        // methods
        [Fact]
        public async Task Prepare_CollectsOnceFromTheOptionsInstanceUsedForActivation() {
            // Preparation precedes pipeline construction and uses the same bound options.
            var prepared = MiddlewareRegistration.Prepare([
                Declaration<LifecyclePublisher>("/one", """{"key":"first"}"""),
                Declaration<LifecyclePublisher>("/two", """{"key":"second"}"""),
                Declaration<NoContribution>("/")
            ]);
            var example = prepared.XShellConfiguration["example"];
            Assert.Equal(["first", "second"], example.EnumerateObject().Select(property => property.Name));
            Assert.Equal("/one", example.GetProperty("first").GetString());
            Assert.Equal("/two", example.GetProperty("second").GetString());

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
            var values = MiddlewareRegistration.Prepare([Declaration<RichPublisher>("/nested")]).XShellConfiguration["example"];
            source[0] = 99;
            raw.Dispose();

            Assert.Equal("/nested", values.GetProperty("path").GetString());
            Assert.Equal("true", values.GetProperty("string").GetString());
            Assert.Equal(100, values.GetProperty("number").GetInt32());
            Assert.True(values.GetProperty("boolean").GetBoolean());
            Assert.Equal(JsonValueKind.Null, values.GetProperty("null").ValueKind);
            Assert.Equal(2, values.GetProperty("array")[0].GetInt32());
            Assert.Equal(2, values.GetProperty("object").GetProperty("features")[0].GetInt32());
            Assert.Equal("mixed", values.GetProperty("dictionary").GetProperty("MixedCase").GetString());
            Assert.Equal("example", values.GetProperty("record").GetProperty("publicName").GetString());
            Assert.True(values.GetProperty("element").GetProperty("data").GetBoolean());
        }
        [Theory]
        [InlineData(typeof(InvalidSignature), "Expected one public static method")]
        [InlineData(typeof(AmbiguousPublisher), "Expected one public static method")]
        [InlineData(typeof(NullPublisher), "non-null configuration dictionary")]
        [InlineData(typeof(FaultingPublisher), "Could not collect XShell configuration")]
        [InlineData(typeof(UnsupportedPublisher), "could not be serialized as JSON")]
        [InlineData(typeof(CyclicPublisher), "could not be serialized as JSON")]
        public void Prepare_RejectsInvalidConventionsAndValuesWithoutExposingExceptionDetails(Type type, string error) {
            // Verify that the middleware XShell configuration code rejects invalid conventions and values without exposing exception details.
            var exception = Assert.Throws<ServerConfigurationException>(() => MiddlewareRegistration.Prepare([
                new ServerConfiguration.Middleware { Handler = type.AssemblyQualifiedName! }
            ]));

            Assert.StartsWith("middlewares[0].GetXShellConfiguration:", exception.Message);
            Assert.Contains(error, exception.Message);
            Assert.DoesNotContain("private-marker", exception.ToString());
        }
        [Fact]
        public void Prepare_PreservesCancellationFromTheContributionMethod() {
            // Verify that the middleware XShell configuration code preserves cancellation from the contribution method.
            Assert.Throws<OperationCanceledException>(() => MiddlewareRegistration.Prepare([Declaration<CanceledPublisher>()]));
        }
        [Fact]
        public void Prepare_ChecksAllDeclarationsBeforeCollectingContributions() {
            // Verify that the middleware XShell configuration code checks all declarations before collecting contributions.
            var exception = Assert.Throws<ServerConfigurationException>(() =>
                MiddlewareRegistration.Prepare([Declaration<CanceledPublisher>(), Declaration<NoContribution>("/invalid/")]));

            Assert.StartsWith("middlewares[1].path:", exception.Message);
        }
        [Fact]
        public void Prepare_ComposesNestedSiblingsAndAcceptsEqualArrays() {
            // Independent fragments may share object branches and make identical declarations.
            var example = MiddlewareRegistration.Prepare([
                Value("example", """{"settings":{"one":1,"items":[{"id":"one","enabled":true}]}}"""),
                Value("example", """{"settings":{"items":[{"enabled":true,"id":"one"}],"one":1,"two":2},"route.v1":true}""")
            ]).XShellConfiguration["example"];

            Assert.Equal(1, example.GetProperty("settings").GetProperty("one").GetInt32());
            Assert.Equal(2, example.GetProperty("settings").GetProperty("two").GetInt32());
            Assert.Single(example.GetProperty("settings").GetProperty("items").EnumerateArray());
            Assert.True(example.GetProperty("route.v1").GetBoolean());
        }
        [Theory]
        [InlineData("\"private-marker\"", "true")]
        [InlineData("""{"url":"private-marker"}""", "true")]
        [InlineData("true", """{"url":"private-marker"}""")]
        [InlineData("""["private-marker"]""", """[false]""")]
        public void Prepare_RejectsConflictsWithBothSourcesAndTheirLocation(string first, string second) {
            // Reject distinct values at the same leaf while keeping both declarations in the diagnostic.
            var exception = Assert.Throws<ServerConfigurationException>(() => MiddlewareRegistration.Prepare([
                Value("example", """{"untouched":true}"""), Value("example", "{\"settings\":" + first + "}"),
                Value("example", "{\"settings\":" + second + "}")
            ]));

            Assert.Equal("middlewares[2].GetXShellConfiguration: Conflicting contribution at 'example.settings' from middlewares[1].", exception.Message);
            Assert.DoesNotContain("private-marker", exception.ToString());
        }
        [Theory]
        [InlineData("__proto__", "true")]
        [InlineData("example", """{"__proto__":{"unsafe":true}}""")]
        [InlineData("example", """{"nested":[{"constructor":{"unsafe":true}}]}""")]
        [InlineData("example", """[{"nested":{"prototype":{"unsafe":true}}}]""")]
        public void Prepare_RejectsUnsafeKeys(string key, string value) {
            // Reject unsafe keys at any depth, including inside arrays.
            var exception = Assert.Throws<ServerConfigurationException>(() => MiddlewareRegistration.Prepare([Value(key, value)]));

            Assert.Contains("middlewares[0].GetXShellConfiguration: Expected JSON values with safe", exception.Message);
        }
        [Theory]
        [InlineData("app", "{}")]
        [InlineData("xshell", "{}")]
        [InlineData("files", "[]")]
        [InlineData("type", "\"private-marker\"")]
        [InlineData("assets", """{"basePath":"/private-marker"}""")]
        [InlineData("assets", """{"size":123}""")]
        [InlineData("assets", "{}")]
        [InlineData("resolver", """{"esm":{"xshell":{"src":"/private-marker"}}}""")]
        [InlineData("serviceWorker", """{"mappings":[]}""")]
        [InlineData("serviceWorker", "{}")]
        public void Compose_RejectsGeneratedConfigurationForHandlersAndApplications(string key, string json) {
            // Generated infrastructure is reserved across both server publication sources.
            var authored = new Dictionary<string, JsonElement> { [key] = JsonSerializer.Deserialize<JsonElement>(json) };
            var authoredError = Assert.Throws<ServerConfigurationException>(() => XShellConfigurationContributions.Compose(authored, new XShellConfigurationContributions().Snapshot()));
            var handlerError = Assert.Throws<ServerConfigurationException>(() => MiddlewareRegistration.Prepare([Value(key, json)]));

            Assert.Contains("framework-owned configuration", authoredError.Message);
            Assert.Contains("framework-owned configuration", handlerError.Message);
            Assert.DoesNotContain("private-marker", authoredError.ToString());
            Assert.DoesNotContain("private-marker", handlerError.ToString());
        }
        [Fact]
        public void Compose_RejectsUnsafeOrUndefinedApplicationValues() {
            // Programmatic options can supply an undefined JsonElement.
            var published = new XShellConfigurationContributions().Snapshot();
            foreach (var value in new[] { default, JsonSerializer.Deserialize<JsonElement>("""[{"__proto__":"private-marker"}]""") }) {
                var authored = new Dictionary<string, JsonElement> { ["example"] = value };
                var error = Assert.Throws<ServerConfigurationException>(() => XShellConfigurationContributions.Compose(authored, published));
                Assert.StartsWith("AppMiddleware options.xshell: Expected JSON values with safe", error.Message);
                Assert.DoesNotContain("private-marker", error.ToString());
            }
        }
        [Fact]
        public void Compose_UsesApplicationPrecedenceAndMergesArraysById() {
            // Apply the application's higher precedence while preserving untouched handler settings and the published snapshot.
            var published = MiddlewareRegistration.Prepare([Value("example", """
                {"settings":{"keep":true,"replace":[],"clear":"old","items":[{"id":"one","icon":"home","children":[{"id":"child","enabled":true}]},"before",{"id":""}]}}
                """)]).XShellConfiguration;
            var authored = JsonSerializer.Deserialize<Dictionary<string, JsonElement>>("""
                {"example":{"settings":{"replace":50,"clear":null,"items":[{"id":"one","label":"true","children":[{"id":"child","count":1}]},
                    {"id":"two"},{"id":"two","extra":false},{"id":""},"after"]}}}
                """);

            var settings = XShellConfigurationContributions.Compose(authored, published)["example"]!["settings"]!;
            Assert.True(settings["keep"]!.GetValue<bool>());
            Assert.Equal(50, settings["replace"]!.GetValue<int>());
            Assert.Null(settings["clear"]);
            var items = settings["items"]!.AsArray();
            Assert.Equal(6, items.Count);
            Assert.Equal("home", items[0]!["icon"]!.GetValue<string>());
            Assert.Equal("true", items[0]!["label"]!.GetValue<string>());
            Assert.True(items[0]!["children"]![0]!["enabled"]!.GetValue<bool>());
            Assert.Equal(1, items[0]!["children"]![0]!["count"]!.GetValue<int>());
            Assert.Equal("before", items[1]!.GetValue<string>());
            Assert.Equal("two", items[3]!["id"]!.GetValue<string>());
            Assert.False(items[3]!["extra"]!.GetValue<bool>());
            Assert.Equal("after", items[5]!.GetValue<string>());
            Assert.Equal("old", published["example"].GetProperty("settings").GetProperty("clear").GetString());
        }
        [Fact]
        public void Compose_ProtectsIdentityProviderRegistrationsPublishedByHandlers() {
            // Application settings can extend the options of a provider owned by a handler.
            var published = MiddlewareRegistration.Prepare([Value("services", """
                {"identities":{"options":{"providers":{"registered":{"implementation":"/provider.js","options":{"keep":true}}}}}}
                """)]).XShellConfiguration;
            var settings = JsonSerializer.Deserialize<Dictionary<string, JsonElement>>("""
                {"services":{"identities":{"options":{"providers":{"registered":{"options":{"enabled":false}}}}}}}
                """);
            var provider = XShellConfigurationContributions.Compose(settings, published)["services"]!["identities"]!["options"]!["providers"]!["registered"]!;
            Assert.Equal("/provider.js", provider["implementation"]!.GetValue<string>());
            Assert.False(provider["options"]!["enabled"]!.GetValue<bool>());

            foreach (var json in new[] { """{"services":null}""",
                """{"services":{"identities":{"options":{"providers":{"registered":{"implementation":"/private-marker.js"}}}}}}""" }) {
                var authored = JsonSerializer.Deserialize<Dictionary<string, JsonElement>>(json);
                var error = Assert.Throws<ServerConfigurationException>(() => XShellConfigurationContributions.Compose(authored, published));
                Assert.Contains("owned Identity Provider registration", error.Message);
                Assert.DoesNotContain("private-marker", error.ToString());
            }
        }
        [Fact]
        public void Prepare_ComposesMultipleTempEndpointProviderNames() {
            // Native endpoints coexist within the same structured provider dictionary.
            var contributions = new XShellConfigurationContributions();
            var endpoints = EndpointRegistration.Prepare([
                new() { Handler = typeof(TempEndpoint).FullName!, Path = "/temp", Options = JsonSerializer.SerializeToElement(new { directory = "private-marker" }) },
                new() { Handler = typeof(TempEndpoint).FullName!, Path = "/docs/temp", Options = JsonSerializer.SerializeToElement(new { name = "documents", directory = "private-marker" }) }
            ], contributions);

            var providers = contributions.Snapshot()["services"].GetProperty("temp").GetProperty("options").GetProperty("providers");
            Assert.Equal(2, endpoints.Length);
            Assert.Equal(["default", "documents"], providers.EnumerateObject().Select(property => property.Name));
            Assert.Equal("/temp", providers.GetProperty("default").GetProperty("options").GetProperty("url").GetString());
            Assert.Equal("/docs/temp", providers.GetProperty("documents").GetProperty("options").GetProperty("url").GetString());
            Assert.DoesNotContain("private-marker", providers.GetRawText());
        }
        [Fact]
        public void Prepare_RejectsTheObsoletePublicationConvention() {
            // Direct custom handlers to the structured convention without invoking the obsolete method.
            var error = Assert.Throws<ServerConfigurationException>(() => MiddlewareRegistration.Prepare([Declaration<ObsoletePublisher>()]));
            Assert.Contains("Use GetXShellConfiguration", error.Message);
        }

        // methods private
        private static ServerConfiguration.Middleware Declaration<T>(string path = "", string options = "{}") {
            // Build the middleware declaration passed to the test host.
            return new() {
                Handler = typeof(T).AssemblyQualifiedName!,
                Path = path,
                Options = JsonSerializer.Deserialize<JsonElement>(options)
            };
        }
        private static ServerConfiguration.Middleware Value(string key, string json) {
            // Build a middleware declaration that contributes the supplied JSON value under the chosen property.
            return Declaration<ValuePublisher>(options: JsonSerializer.Serialize(new { key, value = JsonSerializer.Deserialize<JsonElement>(json) }));
        }
    }
}
