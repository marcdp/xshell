using System.Text.Json;

using DProjects.Commands;
using DProjects.Commands.Attributes;
using DProjects.XShell.Services;
using DProjects.XShell.Services.Modules;
using DProjects.XShell.Services.Packaging;

namespace DProjects.XShell.Commands {

    // Builds and publishes immutable packages from an authored module or repository directory.
    [Description("Build and incrementally publish a local XShell module repository")]
    [Example("xshell pack ./resources/x-demo ./repository", "Package a single source module")]
    [Example("xshell pack ./resources ./repository", "Package every module in a source repository")]
    [Example("xshell pack ./resources ./repository --keep-generations", "Publish and keep superseded generations")]
    public class Pack(IEnvironment environment) : ICommand {

        // props
        [Argument(0, "Source module or source repository directory", "")]
        public string Source { get; init; } = "";
        [Argument(1, "Destination local package repository directory", "")]
        public string Output { get; init; } = "";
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

            // Classify the owning source index before discovering modules or opening the destination.
            cancellationToken.ThrowIfCancellationRequested();
            var moduleIndexPath = await FindModuleSourceAsync(sourcePath, cancellationToken);
            var metadata = moduleIndexPath == null ? await RepositoryIndexBuilder.ReadAuthoredMetadataAsync(sourcePath, cancellationToken) : null;

            // Pass the source location so publication can protect it before recovering staging.
            var packages = await new RepositoryPublisher().PublishAsync(outputPath, async (workspace, token) => {
                // Validate every module index before building the canonical packages.
                var builder = new PackageBuilder();
                var modules = await FindSourceModulesAsync(sourcePath, moduleIndexPath, builder, token);
                var staged = new List<BuiltPackage>();
                foreach (var module in modules) {
                    token.ThrowIfCancellationRequested();
                    staged.Add(await builder.BuildAsync(module, workspace, token));
                }
                return staged;
            }, cancellationToken, metadata, KeepGenerations, warning => environment.Err.WriteLineAsync(warning), sourcePath);
            foreach (var package in packages) {
                await environment.Out.WriteLineAsync(Path.Combine(outputPath, package.RelativeDirectory, ModuleIndexFileNames.Json));
            }
            return 0;
        }

        // methods private
        private static async Task<string?> FindModuleSourceAsync(string sourcePath, CancellationToken cancellationToken) {
            // Read only the source root discriminator and defer structure validation to the owning reader.
            if (ModuleIndex.FindIndex(sourcePath) is not string path) return null;
            var root = PhysicalPaths.ResolveLinks(new DirectoryInfo(sourcePath));
            if (!PhysicalPaths.IsStrictlyInside(PhysicalPaths.ResolveLinks(new FileInfo(path)), root)) {
                throw new InvalidOperationException($"Index '{path}' must be a file within its source directory.");
            }
            var index = await ModuleIndex.ReadIndexDocumentAsync(path, cancellationToken);
            var type = index.ValueKind == JsonValueKind.Object && index.TryGetProperty("type", out var declared) && declared.ValueKind == JsonValueKind.String
                ? declared.GetString() : null;
            return type switch {
                "module" => path,
                "repository" when Path.GetFileName(path) == ModuleIndexFileNames.Json => null,
                "repository" => throw new InvalidOperationException($"Authored repository index '{path}' must use strict index.json."),
                "application" => throw new InvalidOperationException($"Application index '{path}' cannot be used as a Pack source. Select a module or source repository."),
                _ => throw new InvalidOperationException($"Pack source index '{path}' must declare root-level type 'module' or 'repository'.")
            };
        }
        private static async Task<SourceModule[]> FindSourceModulesAsync(string sourcePath, string? moduleIndexPath, PackageBuilder builder, CancellationToken cancellationToken) {
            // a module index in the source directory takes precedence over its immediate children
            cancellationToken.ThrowIfCancellationRequested();
            var directories = moduleIndexPath != null ? [sourcePath] : Directory.GetDirectories(sourcePath).Order(StringComparer.Ordinal).ToArray();
            var modules = new Dictionary<string, SourceModule>(StringComparer.Ordinal);
            foreach (var directory in directories) {
                cancellationToken.ThrowIfCancellationRequested();
                var descriptorPath = moduleIndexPath ?? ModuleIndex.FindIndex(directory);
                if (descriptorPath == null) continue;
                var module = await builder.ReadSourceAsync(descriptorPath, cancellationToken);
                if (!modules.TryAdd(module.Id, module)) {
                    throw new InvalidOperationException($"Duplicate source module id '{module.Id}' in '{modules[module.Id].DescriptorPath}' and '{descriptorPath}'.");
                }
            }
            if (modules.Count == 0) throw new InvalidOperationException($"No source modules with {ModuleIndexFileNames.Json} or {ModuleIndexFileNames.Jsonc} found in '{sourcePath}'.");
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
