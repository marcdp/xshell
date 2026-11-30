using DProjects.Commands;
using DProjects.Commands.Attributes;
using DProjects.XShell.Services;

namespace DProjects.XShell.Commands {

    [Description("Build reusable XShell module packages in a local filesystem repository")]
    [Example("xshell pack ./resources/x-demo ./repository", "Package a single source module")]
    [Example("xshell pack ./resources ./repository", "Package every module in a source repository")]
    public class Pack(IEnvironment environment) : ICommand {

        // props
        [Argument(0, "Source module or source repository directory", "")]
        public string Source { get; init; } = "";
        [Argument(1, "Destination local package repository directory", "")]
        public string Output { get; init; } = "";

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
            var stagingPath = Path.Combine(Path.GetDirectoryName(outputPath)!, $".{Path.GetFileName(outputPath)}-pack-{Guid.NewGuid():N}.tmp");
            Directory.CreateDirectory(stagingPath);
            try {
                var packages = new List<BuiltPackage>();
                foreach (var module in modules) {
                    cancellationToken.ThrowIfCancellationRequested();
                    packages.Add(await builder.BuildAsync(module, stagingPath, outputPath, cancellationToken));
                }

                // publish the staged generations and report their manifest paths
                await PublishAsync(outputPath, builder, packages, cancellationToken);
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
        private static async Task PublishAsync(string outputPath, PackageBuilder builder, IReadOnlyList<BuiltPackage> packages, CancellationToken cancellationToken) {
            // validate every existing identity under the publication lock before installing new generations
            cancellationToken.ThrowIfCancellationRequested();
            Directory.CreateDirectory(outputPath);
            var lockPath = Path.Combine(outputPath, ".pack.lock");
            using var publicationLock = AcquirePublicationLock(lockPath);
            try {
                var pending = new List<(string Source, string Target)>();
                foreach (var package in packages) {
                    cancellationToken.ThrowIfCancellationRequested();
                    var source = package.StagedDirectory;
                    var target = Path.Combine(outputPath, package.RelativeDirectory);
                    if (Directory.Exists(target)) {
                        await builder.ValidateExistingPackageAsync(target, package, cancellationToken);
                        continue;
                    }
                    if (File.Exists(target) || File.Exists(Path.GetDirectoryName(target)!)) {
                        throw new IOException($"Cannot publish immutable package '{target}': a file occupies its path.");
                    }
                    if (!File.Exists(Path.Combine(source, PackageBuilder.ArchiveName))) {
                        throw new IOException($"Previously published package '{target}' disappeared before installation; no staged ZIP is available.");
                    }
                    pending.Add((source, target));
                }

                // install each complete package with a directory move on the destination filesystem
                foreach (var (source, target) in pending) {
                    cancellationToken.ThrowIfCancellationRequested();
                    Directory.CreateDirectory(Path.GetDirectoryName(target)!);
                    Directory.Move(source, target);
                }
            } finally {
                // remove the name while the exclusive handle is held, after publication has finished
                if (File.Exists(lockPath)) File.Delete(lockPath);
            }
        }
        private static FileStream AcquirePublicationLock(string lockPath) {
            try {
                return new FileStream(lockPath, FileMode.OpenOrCreate, FileAccess.ReadWrite, FileShare.Delete);
            } catch (IOException exception) {
                throw new IOException($"Cannot acquire XShell package repository publication lock '{lockPath}'; another pack may be publishing.", exception);
            }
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
