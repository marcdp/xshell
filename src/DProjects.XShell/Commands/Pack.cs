using DProjects.Commands;
using DProjects.Commands.Attributes;
using DProjects.XShell.Services.Modules;
using DProjects.XShell.Services.Packaging;

namespace DProjects.XShell.Commands {

    // Builds and publishes immutable packages from an authored module or repository directory.
    [Description("Build and incrementally publish a local XShell module repository")]
    [Example("xshell pack ./resources/x-demo ./repository", "Package a single source module")]
    [Example("xshell pack ./resources ./repository", "Package every module in a source repository")]
    [Example("xshell pack ./resources ./repository --tags framework --tags ui", "Publish a repository with ordered tags")]
    [Example("xshell pack ./resources ./repository --keep-generations", "Publish and keep superseded generations")]
    public class Pack(IEnvironment environment) : ICommand {

        // props
        [Argument(0, "Source module or source repository directory", "")]
        public string Source { get; init; } = "";
        [Argument(1, "Destination local package repository directory", "")]
        public string Output { get; init; } = "";
        // An empty array represents an omitted flag, leaving an explicit empty string available to clear the value.
        [Flag('r', "Repository ID (pass an empty string to clear it)", new string[] { })]
        public string[] Id { get; init; } = [];
        [Flag('l', "Repository label (pass an empty string to clear it)", new string[] { })]
        public string[] Label { get; init; } = [];
        [Flag('d', "Repository description (pass an empty string to clear it)", new string[] { })]
        public string[] Description { get; init; } = [];
        [Flag('a', "Repository author (pass an empty string to clear it)", new string[] { })]
        public string[] Author { get; init; } = [];
        [Flag('w', "Repository website (pass an empty string to clear it)", new string[] { })]
        public string[] Website { get; init; } = [];
        [Flag('i', "Repository icon (pass an empty string to clear it)", new string[] { })]
        public string[] Icon { get; init; } = [];
        [Flag('t', "Repository tags (repeat for each tag, or use --tags= alone to clear all tags)", new string[] { })]
        public string[] Tags { get; init; } = [];
        [Flag('k', "Keep superseded generations of published versions", false)]
        public bool KeepGenerations { get; init; }

        // methods
        public async Task<int> ExecuteAsync(CancellationToken cancellationToken) {
            // Validate the source and destination before building and publishing the repository packages.
            if (string.IsNullOrWhiteSpace(Source)) throw new ArgumentException("Source directory is required.");
            if (string.IsNullOrWhiteSpace(Output)) throw new ArgumentException("Output directory is required.");
            var sourcePath = Path.TrimEndingDirectorySeparator(Path.GetFullPath(Source));
            var outputPath = Path.TrimEndingDirectorySeparator(Path.GetFullPath(Output));
            if (!Directory.Exists(sourcePath)) throw new DirectoryNotFoundException($"Source directory not found: {sourcePath}");
            if (IsSameOrInside(outputPath, sourcePath) || IsSameOrInside(sourcePath, outputPath)) {
                throw new InvalidOperationException("Source and output directories must not contain one another.");
            }

            // Pass the source location so publication can protect it before recovering staging.
            string[]? tags = Tags switch { [] => null, [""] => [], _ => Tags };
            var metadata = new RepositoryMetadata(Id.LastOrDefault(), Label.LastOrDefault(), Description.LastOrDefault(), Author.LastOrDefault(),
                Website.LastOrDefault(), Icon.LastOrDefault(), tags);
            var packages = await new RepositoryPublisher().PublishAsync(outputPath, async (workspace, token) => {
                // Validate every source manifest before building the canonical packages.
                var builder = new PackageBuilder();
                var modules = await FindSourceModulesAsync(sourcePath, builder, token);
                var staged = new List<BuiltPackage>();
                foreach (var module in modules) {
                    token.ThrowIfCancellationRequested();
                    staged.Add(await builder.BuildAsync(module, workspace, token));
                }
                return staged;
            }, cancellationToken, metadata, KeepGenerations, warning => environment.Err.WriteLineAsync(warning), sourcePath);
            foreach (var package in packages) {
                await environment.Out.WriteLineAsync(Path.Combine(outputPath, package.RelativeDirectory, ManifestFileNames.Json));
            }
            return 0;
        }

        // methods private
        private static async Task<SourceModule[]> FindSourceModulesAsync(string sourcePath, PackageBuilder builder, CancellationToken cancellationToken) {
            // a manifest in the source directory takes precedence over its immediate children
            cancellationToken.ThrowIfCancellationRequested();
            var manifest = ModuleManifest.FindManifest(sourcePath);
            var directories = manifest != null ? [sourcePath] : Directory.GetDirectories(sourcePath).Order(StringComparer.Ordinal).ToArray();
            var modules = new Dictionary<string, SourceModule>(StringComparer.Ordinal);
            foreach (var directory in directories) {
                cancellationToken.ThrowIfCancellationRequested();
                var descriptorPath = manifest ?? ModuleManifest.FindManifest(directory);
                if (descriptorPath == null) continue;
                var module = await builder.ReadSourceAsync(descriptorPath, cancellationToken);
                if (!modules.TryAdd(module.Id, module)) {
                    throw new InvalidOperationException($"Duplicate source module id '{module.Id}' in '{modules[module.Id].DescriptorPath}' and '{descriptorPath}'.");
                }
            }
            if (modules.Count == 0) throw new InvalidOperationException($"No source modules with {ManifestFileNames.Json} or {ManifestFileNames.Jsonc} found in '{sourcePath}'.");
            return modules.Values.OrderBy(module => module.Id, StringComparer.Ordinal).ToArray();
        }
        private static StringComparer PathComparer() {
            // Use the host filesystem's case sensitivity when comparing paths.
            return OperatingSystem.IsWindows() ? StringComparer.OrdinalIgnoreCase : StringComparer.Ordinal;
        }
        private static bool IsSameOrInside(string path, string root) {
            // Accept the root itself and descendants with a complete directory boundary.
            var normalizedPath = Path.TrimEndingDirectorySeparator(Path.GetFullPath(path));
            var normalizedRoot = Path.TrimEndingDirectorySeparator(Path.GetFullPath(root));
            var rootPrefix = Path.EndsInDirectorySeparator(normalizedRoot) ? normalizedRoot : normalizedRoot + Path.DirectorySeparatorChar;
            return PathComparer().Equals(normalizedPath, normalizedRoot) || normalizedPath.StartsWith(rootPrefix,
                OperatingSystem.IsWindows() ? StringComparison.OrdinalIgnoreCase : StringComparison.Ordinal);
        }
    }
}
