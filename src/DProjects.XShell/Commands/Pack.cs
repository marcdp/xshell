using DProjects.Commands;
using DProjects.Commands.Attributes;
using DProjects.XShell.Services;

namespace DProjects.XShell.Commands {

    [Description("Build and incrementally publish a local XShell module repository")]
    [Example("xshell pack ./resources/x-demo ./repository", "Package a single source module")]
    [Example("xshell pack ./resources ./repository", "Package every module in a source repository")]
    [Example("xshell pack ./resources ./repository --tags framework --tags ui", "Publish a repository with ordered tags")]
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

        // methods
        public async Task<int> ExecuteAsync(CancellationToken cancellationToken) {
            // validate paths before touching the destination
            if (string.IsNullOrWhiteSpace(Source)) throw new ArgumentException("Source directory is required.");
            if (string.IsNullOrWhiteSpace(Output)) throw new ArgumentException("Output directory is required.");
            var sourcePath = Path.TrimEndingDirectorySeparator(Path.GetFullPath(Source));
            var outputPath = Path.TrimEndingDirectorySeparator(Path.GetFullPath(Output));
            if (!Directory.Exists(sourcePath)) throw new DirectoryNotFoundException($"Source directory not found: {sourcePath}");
            if (IsSameOrInside(outputPath, sourcePath) || IsSameOrInside(sourcePath, outputPath)) {
                throw new InvalidOperationException("Source and output directories must not contain one another.");
            }

            // validate every source manifest and its identity before staging or publishing packages
            var builder = new PackageBuilder();
            var modules = await FindSourceModulesAsync(sourcePath, builder, cancellationToken);

            // build every canonical package in private staging on the output filesystem
            var parent = Path.GetDirectoryName(outputPath) ?? throw new InvalidOperationException("The repository directory must have a parent for staging and publication.");
            var stagingPath = Path.Combine(parent, $".{Path.GetFileName(outputPath)}-pack-{Guid.NewGuid():N}.tmp");
            Directory.CreateDirectory(stagingPath);
            try {
                var packages = new List<BuiltPackage>();
                foreach (var module in modules) {
                    cancellationToken.ThrowIfCancellationRequested();
                    packages.Add(await builder.BuildAsync(module, stagingPath, cancellationToken));
                }

                // publish the staged generations and report their manifest paths
                string[]? tags = Tags switch { [] => null, [""] => [], _ => Tags };
                var metadata = new RepositoryMetadata(Id.LastOrDefault(), Label.LastOrDefault(), Description.LastOrDefault(), Author.LastOrDefault(),
                    Website.LastOrDefault(), Icon.LastOrDefault(), tags);
                await new RepositoryPublisher().PublishAsync(outputPath, packages, cancellationToken, metadata);
                foreach (var package in packages) {
                    await environment.Out.WriteLineAsync(Path.Combine(outputPath, package.RelativeDirectory, ManifestFileNames.Json));
                }
            } finally {
                if (Directory.Exists(stagingPath)) Directory.Delete(stagingPath, recursive: true);
            }
            return 0;
        }

        // private methods
        private static async Task<SourceModule[]> FindSourceModulesAsync(string sourcePath, PackageBuilder builder, CancellationToken cancellationToken) {
            // a manifest in the source directory takes precedence over its immediate children
            cancellationToken.ThrowIfCancellationRequested();
            var manifest = ModuleIndexBuilder.FindManifest(sourcePath);
            var directories = manifest != null ? [sourcePath] : Directory.GetDirectories(sourcePath).Order(StringComparer.Ordinal).ToArray();
            var modules = new Dictionary<string, SourceModule>(StringComparer.Ordinal);
            foreach (var directory in directories) {
                cancellationToken.ThrowIfCancellationRequested();
                var descriptorPath = manifest ?? ModuleIndexBuilder.FindManifest(directory);
                if (descriptorPath == null) continue;
                var module = await builder.ReadSourceAsync(descriptorPath, cancellationToken);
                if (!modules.TryAdd(module.Id, module)) {
                    throw new InvalidOperationException($"Duplicate source module id '{module.Id}' in '{modules[module.Id].DescriptorPath}' and '{descriptorPath}'.");
                }
            }
            if (modules.Count == 0) throw new InvalidOperationException($"No source modules with {ManifestFileNames.Json} or {ManifestFileNames.Jsonc} found in '{sourcePath}'.");
            return modules.Values.OrderBy(module => module.Id, StringComparer.Ordinal).ToArray();
        }
        private static StringComparer PathComparer() => OperatingSystem.IsWindows() ? StringComparer.OrdinalIgnoreCase : StringComparer.Ordinal;
        private static bool IsSameOrInside(string path, string root) {
            var normalizedPath = Path.TrimEndingDirectorySeparator(Path.GetFullPath(path));
            var normalizedRoot = Path.TrimEndingDirectorySeparator(Path.GetFullPath(root));
            var rootPrefix = Path.EndsInDirectorySeparator(normalizedRoot) ? normalizedRoot : normalizedRoot + Path.DirectorySeparatorChar;
            return PathComparer().Equals(normalizedPath, normalizedRoot) || normalizedPath.StartsWith(rootPrefix,
                OperatingSystem.IsWindows() ? StringComparison.OrdinalIgnoreCase : StringComparison.Ordinal);
        }
    }
}
