using System.Text.Json;

using DProjects.Utils;

namespace DProjects.XShell.Services.Compilation {
    // Selects the compiler for a module resource using the descriptor that owns it.
    internal sealed class ModuleFileCompiler {

        // inner classes
        public sealed class Config {
            public string Id { get; init; } = "";
            public Defaults Defaults { get; init; } = new();
        }
        // Match the bootstrap render convention when compiling an authored descriptor.
        public sealed class PageDefaults {
            public string RenderEngine { get; init; } = "x";
        }
        public sealed class ComponentDefaults {
            public string RenderEngine { get; init; } = "x";
        }
        public sealed class Defaults {
            public PageDefaults Page { get; init; } = new();
            public ComponentDefaults Component { get; init; } = new();
        }
        public sealed class FileContent {
            public string Content { get; init; } = "";
            public string ContentType { get; init; } = "";
        }

        // methods
        public Task<FileContent> CompileAsync(string modulePath, string filePath) {
            // Compile the resource using the descriptor selected by the caller.
            return CompileAsync(modulePath, filePath, CancellationToken.None);
        }
        public async Task<FileContent> CompileAsync(string modulePath, string filePath, CancellationToken cancellationToken) {
            // Compile the resource using the configuration owned by the selected module descriptor.
            var moduleDescriptorPath = Path.GetFullPath(modulePath);
            var config = await ReadConfigAsync(moduleDescriptorPath, cancellationToken);
            var mimeType = MimeTypeUtils.GetMimeType(Path.GetExtension(filePath));

            // Omitted values use the initializers. Explicit nulls and empty engine names are invalid.
            const string defaultsPath = "defaults";
            var defaults = config.Defaults ?? throw new InvalidOperationException($"'{defaultsPath}' must be an object.");
            if (defaults.Component == null) throw new InvalidOperationException($"'{defaultsPath}.component' must be an object.");
            if (defaults.Page == null) throw new InvalidOperationException($"'{defaultsPath}.page' must be an object.");
            if (string.IsNullOrEmpty(defaults.Component.RenderEngine)) throw new InvalidOperationException($"'{defaultsPath}.component.renderEngine' must be a non-empty string.");
            if (string.IsNullOrEmpty(defaults.Page.RenderEngine)) throw new InvalidOperationException($"'{defaultsPath}.page.renderEngine' must be a non-empty string.");

            // create the shared compilation context
            var moduleDirectory = Path.GetDirectoryName(moduleDescriptorPath);
            if (moduleDirectory == null) throw new ArgumentException("Module descriptor path must have a containing directory.", nameof(modulePath));
            var context = new ModuleFileCompilerContext(config, config.Id, moduleDirectory, filePath);

            var content = await File.ReadAllTextAsync(context.FilePath, cancellationToken);

            // compile the file based on its type
            if (Path.GetExtension(filePath).Equals(".html", StringComparison.OrdinalIgnoreCase)) {
                return new ModuleFileCompilerHtmlSfc().Compile(context, content);
            } else if (Path.GetExtension(filePath).Equals(".css", StringComparison.OrdinalIgnoreCase)) {
                return new ModuleFileCompilerCss().Compile(context, content);
            } else if (Path.GetExtension(filePath).Equals(".js", StringComparison.OrdinalIgnoreCase)) {
                return new ModuleFileCompilerJs().Compile(context, content);
            };

            return new FileContent { ContentType = mimeType, Content = content };
        }
        internal static async Task<Config> ReadConfigAsync(string moduleDescriptorPath, CancellationToken cancellationToken) {
            // Read the owning index without requiring a source directory name for staged packages.
            var root = await Modules.ModuleIndex.ReadIndexDocumentAsync(moduleDescriptorPath, cancellationToken);
            Modules.ModuleIndex.ReadIndex(root, moduleDescriptorPath, requireMatchingDirectoryName: false);
            return root.Deserialize<Config>(new JsonSerializerOptions {
                PropertyNamingPolicy = JsonNamingPolicy.CamelCase,
                ReadCommentHandling = JsonCommentHandling.Skip,
                AllowTrailingCommas = true
            })!;
        }
    }
}
