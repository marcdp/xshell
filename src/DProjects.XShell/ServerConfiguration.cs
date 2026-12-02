using System.Text.Json;

namespace DProjects.XShell {

    public sealed class ServerConfiguration {

        // inner classes
        public sealed class ServerOptions {
            public string? Environment { get; init; }
        }

        public sealed class Middleware {
            private static readonly JsonElement EmptyOptions = JsonSerializer.SerializeToElement(new { });

            public string Path { get; init; } = "";
            public string Handler { get; init; } = "";
            public JsonElement Options { get; init; } = EmptyOptions;
        }

        // props
        public ServerOptions Server { get; init; } = new();
        public Middleware[] Middlewares { get; init; } = [];
    }
}
