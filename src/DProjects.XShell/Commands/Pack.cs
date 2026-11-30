using System.Buffers.Binary;
using System.IO.Compression;
using System.Globalization;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;

using DProjects.Commands;
using DProjects.Commands.Attributes;
using DProjects.XShell.Services;

namespace DProjects.XShell.Commands {

    [Description("Build reusable XShell module packages in a local filesystem repository")]
    [Example("xshell pack ./resources/x-demo ./repository", "Package a single source module")]
    [Example("xshell pack ./resources ./repository", "Package every module in a source repository")]
    public class Pack(IEnvironment environment) : ICommand {

        // consts
        private const string ArchiveName = "module.zip";
        private static readonly JsonSerializerOptions JsonOptions = new() { WriteIndented = true };

        // inner classes
        private sealed record SourceModule(string Id, string Version, string DescriptorPath, JsonObject Configuration, DescriptorKind Kind);
        private sealed record BuiltPackage(string Id, string Hash, string RelativeDirectory, DescriptorKind Kind);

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
            var modules = await FindSourceModulesAsync(sourcePath, cancellationToken);

            // build every canonical package in private staging on the output filesystem
            var stagingPath = Path.Combine(Path.GetDirectoryName(outputPath)!, $".{Path.GetFileName(outputPath)}-pack-{Guid.NewGuid():N}.tmp");
            Directory.CreateDirectory(stagingPath);
            try {
                var packages = new List<BuiltPackage>();
                foreach (var module in modules) {
                    cancellationToken.ThrowIfCancellationRequested();
                    packages.Add(module.Kind == DescriptorKind.XShell
                        ? await BuildFrameworkAsync(module, stagingPath, outputPath, cancellationToken)
                        : await BuildModuleAsync(module, stagingPath, outputPath, cancellationToken));
                }
                await PublishAsync(outputPath, stagingPath, packages, cancellationToken);
                foreach (var package in packages) {
                    await environment.Out.WriteLineAsync(Path.Combine(outputPath, package.RelativeDirectory, ManifestFileNames.Json));
                }
            } finally {
                if (Directory.Exists(stagingPath)) Directory.Delete(stagingPath, recursive: true);
            }
            return 0;
        }

        // private methods
        private static async Task<SourceModule[]> FindSourceModulesAsync(string sourcePath, CancellationToken cancellationToken) {
            // a manifest in the source directory takes precedence over its immediate children
            cancellationToken.ThrowIfCancellationRequested();
            var manifest = ModuleIndexBuilder.FindManifest(sourcePath);
            var directories = manifest != null ? [sourcePath] : Directory.GetDirectories(sourcePath).Order(StringComparer.Ordinal).ToArray();
            var modules = new Dictionary<string, SourceModule>(StringComparer.Ordinal);
            foreach (var directory in directories) {
                cancellationToken.ThrowIfCancellationRequested();
                var descriptorPath = manifest ?? ModuleIndexBuilder.FindManifest(directory);
                if (descriptorPath == null) continue;
                if (File.Exists(Path.Combine(directory, ArchiveName))) {
                    throw new InvalidOperationException($"Immutable package '{descriptorPath}' cannot be used as module source.");
                }

                // package paths use the authored identity, including when the source directory has another name
                var kind = DescriptorClassifier.GetKind(descriptorPath);
                var document = await ModuleIndexBuilder.ReadManifestDocumentAsync(descriptorPath, cancellationToken);
                var info = ModuleIndexBuilder.ReadManifest(document, descriptorPath, kind, requireMatchingDirectoryName: false);
                var root = JsonObject.Create(document)!;
                if (root.ContainsKey("app")) throw new InvalidOperationException($"Authored configuration '{descriptorPath}' must not define top-level app.");
                if (kind == DescriptorKind.XShell) ValidateFrameworkDescriptor(root);
                else ValidateModuleDescriptor(root, info.Module, descriptorPath);

                if (!modules.TryAdd(info.Module, new SourceModule(info.Module, info.Version, descriptorPath, root, kind))) {
                    throw new InvalidOperationException($"Duplicate source module id '{info.Module}' in '{modules[info.Module].DescriptorPath}' and '{descriptorPath}'.");
                }
            }
            if (modules.Count == 0) throw new InvalidOperationException($"No source modules with {ManifestFileNames.Json} or {ManifestFileNames.Jsonc} found in '{sourcePath}'.");
            return modules.Values.OrderBy(module => module.Id, StringComparer.Ordinal).ToArray();
        }
        private static void ValidateModuleDescriptor(JsonObject root, string id, string descriptorPath) {
            // only the local definition owns asset and inventory metadata
            if (root["xshell"] is JsonObject xshell && xshell.ContainsKey("files")) {
                throw new InvalidOperationException($"Module configuration '{descriptorPath}' cannot define xshell.files; files are generated by the XShell framework descriptor.");
            }
            var modules = (JsonObject)root["modules"]!;
            var local = (JsonObject)modules[id]!;
            if (local.ContainsKey("assetsUrl")) throw new InvalidOperationException($"Module '{id}' uses obsolete assetsUrl; use assets.url.");
            if (local.ContainsKey("assetsPath")) throw new InvalidOperationException($"Module '{id}' uses obsolete generated assetsPath; assets.path is generated.");
            if (local["assets"] is JsonObject assets) {
                if (assets.ContainsKey("path")) throw new InvalidOperationException($"Module '{id}' cannot author assets.path; it is generated.");
                if (assets.ContainsKey("basePath")) throw new InvalidOperationException($"Module '{id}' cannot author assets.basePath.");
            } else if (local.ContainsKey("assets")) {
                throw new InvalidOperationException($"Module '{id}' assets must be an object.");
            }

            // validate authored contributions without interpreting their URLs as dependencies
            foreach (var item in modules) {
                if (item.Key == id) continue;
                if (!ModuleIds.IsValid(item.Key) || item.Key == "xshell") throw new InvalidOperationException($"Invalid or reserved module id '{item.Key}'.");
                var reference = (JsonObject)item.Value!;
                if (reference.ContainsKey("assets")) throw new InvalidOperationException($"Module reference '{item.Key}' cannot override assets; it is owned by the local definition.");
                if (reference.ContainsKey("files")) throw new InvalidOperationException($"Module reference '{item.Key}' cannot define files; files are generated by the referenced local definition.");
                if (reference.ContainsKey("assetsUrl")) throw new InvalidOperationException($"Module reference '{item.Key}' uses obsolete assetsUrl; references cannot override assets.");
                if (reference.ContainsKey("assetsPath")) throw new InvalidOperationException($"Module reference '{item.Key}' uses obsolete generated assetsPath; references cannot override assets.");
                if (reference["configUrl"] is not JsonValue url || !url.TryGetValue<string>(out var value) || string.IsNullOrWhiteSpace(value)) {
                    throw new InvalidOperationException($"Module reference '{item.Key}' in '{descriptorPath}' must declare a non-empty configUrl.");
                }
            }
        }
        private static async Task<BuiltPackage> BuildModuleAsync(SourceModule module, string stagingPath, string outputPath, CancellationToken cancellationToken) {
            // prepare a staged canonical descriptor for resource compilation
            var workPath = Path.Combine(stagingPath, "work", module.Id);
            CopyDirectory(Path.GetDirectoryName(module.DescriptorPath)!, workPath, cancellationToken);
            var stagedDescriptor = Path.Combine(workPath, ManifestFileNames.Json);
            var root = (JsonObject)Canonicalize(module.Configuration)!;
            var modules = (JsonObject)root["modules"]!;
            foreach (var item in modules) (item.Value as JsonObject)?.Remove("builtAt");
            var localModule = (JsonObject)modules[module.Id]!;
            localModule.Remove("files");
            localModule["hash"] = "";
            await File.WriteAllTextAsync(stagedDescriptor, root.ToJsonString(JsonOptions), cancellationToken);
            var jsoncPath = Path.Combine(workPath, ManifestFileNames.Jsonc);
            if (File.Exists(jsoncPath)) File.Delete(jsoncPath);
            await CompileResourcesAsync(workPath, stagedDescriptor, cancellationToken);

            // inventory and hash the compiled module tree
            var inventory = await new FilesIndexer().CreateAsync(workPath, cancellationToken);
            var enrichedInventory = await new ResourceMetadataBuilder().EnrichAsync(workPath, inventory, cancellationToken);
            localModule["files"] = DescriptorInventory.CreateJsonArray(enrichedInventory);
            await File.WriteAllTextAsync(stagedDescriptor, root.ToJsonString(JsonOptions), cancellationToken);
            var hash = await ComputeHashAsync(workPath, cancellationToken);
            var relativeDirectory = Path.Combine(module.Id, $"{module.Version}.{hash}");
            var packagePath = Path.Combine(stagingPath, "packages", relativeDirectory);
            Directory.CreateDirectory(packagePath);

            // stage the ZIP for new identities and the descriptor for either installation or reuse
            if (!Directory.Exists(Path.Combine(outputPath, relativeDirectory))) {
                var zipPath = Path.Combine(packagePath, ArchiveName);
                await CreateZipAsync(workPath, zipPath, cancellationToken);
                if (await ComputeZipHashAsync(zipPath, cancellationToken) != hash) throw new InvalidOperationException($"Generated ZIP for '{module.Id}' does not match its package hash.");
            }
            localModule["hash"] = hash;
            var assets = localModule["assets"] as JsonObject ?? new JsonObject();
            assets["url"] = $"url:./{ArchiveName}";
            localModule["assets"] = assets;
            localModule["builtAt"] = UtcTimestamp();
            await File.WriteAllTextAsync(Path.Combine(packagePath, ManifestFileNames.Json), root.ToJsonString(JsonOptions), cancellationToken);
            return new BuiltPackage(module.Id, hash, relativeDirectory, module.Kind);
        }
        private static void ValidateFrameworkDescriptor(JsonObject root) {
            // enforce framework asset ownership and reject obsolete generated fields
            var framework = (JsonObject)root["xshell"]!;
            if (framework.ContainsKey("assetsBasePath")) throw new InvalidOperationException("XShell configuration uses obsolete xshell.assetsBasePath; use xshell.assets.basePath.");
            if (framework.ContainsKey("assetsPath")) throw new InvalidOperationException("XShell configuration uses obsolete generated xshell.assetsPath; xshell.assets.path is generated.");
            if (framework.ContainsKey("assetsUrl")) throw new InvalidOperationException("XShell configuration uses obsolete xshell.assetsUrl; use xshell.assets.url.");
            if (framework["assets"] is JsonObject frameworkAssets) {
                if (frameworkAssets.ContainsKey("path")) throw new InvalidOperationException("XShell configuration cannot author xshell.assets.path; it is generated.");
            } else if (framework.ContainsKey("assets")) {
                throw new InvalidOperationException("XShell configuration xshell.assets must be an object.");
            }
        }
        private static async Task<BuiltPackage> BuildFrameworkAsync(SourceModule module, string stagingPath, string outputPath, CancellationToken cancellationToken) {
            // preserve framework resources and its separate descriptor and inventory
            var root = (JsonObject)Canonicalize(module.Configuration)!;
            var framework = (JsonObject)root["xshell"]!;
            framework.Remove("builtAt");
            framework.Remove("files");
            var workPath = Path.Combine(stagingPath, "work", module.Id);
            CopyDirectory(Path.GetDirectoryName(module.DescriptorPath)!, workPath, cancellationToken);
            framework["hash"] = "";
            await File.WriteAllTextAsync(Path.Combine(workPath, ManifestFileNames.Json), root.ToJsonString(JsonOptions), cancellationToken);
            var jsonc = Path.Combine(workPath, ManifestFileNames.Jsonc);
            if (File.Exists(jsonc)) File.Delete(jsonc);
            var inventory = await new FilesIndexer().CreateAsync(workPath, cancellationToken);
            var enrichedInventory = await new ResourceMetadataBuilder().EnrichAsync(workPath, inventory, cancellationToken);
            framework["files"] = DescriptorInventory.CreateJsonArray(enrichedInventory);
            await File.WriteAllTextAsync(Path.Combine(workPath, ManifestFileNames.Json), root.ToJsonString(JsonOptions), cancellationToken);
            var hash = await ComputeHashAsync(workPath, cancellationToken);
            var relativeDirectory = Path.Combine(module.Id, $"{module.Version}.{hash}");
            var packagePath = Path.Combine(stagingPath, "packages", relativeDirectory);
            Directory.CreateDirectory(packagePath);

            // use the same physical representation as a normal module package
            if (!Directory.Exists(Path.Combine(outputPath, relativeDirectory))) {
                var zipPath = Path.Combine(packagePath, ArchiveName);
                await CreateZipAsync(workPath, zipPath, cancellationToken);
                if (await ComputeZipHashAsync(zipPath, cancellationToken) != hash) throw new InvalidOperationException("Generated XShell ZIP does not match its package hash.");
            }
            framework["hash"] = hash;
            var assets = framework["assets"] as JsonObject ?? new JsonObject();
            assets["url"] = $"url:./{ArchiveName}";
            framework["assets"] = assets;
            framework["builtAt"] = UtcTimestamp();
            await File.WriteAllTextAsync(Path.Combine(packagePath, ManifestFileNames.Json), root.ToJsonString(JsonOptions), cancellationToken);
            return new BuiltPackage(module.Id, hash, relativeDirectory, module.Kind);
        }
        private static async Task PublishAsync(string outputPath, string stagingPath, List<BuiltPackage> packages, CancellationToken cancellationToken) {
            // validate every existing identity under the publication lock before installing new generations
            cancellationToken.ThrowIfCancellationRequested();
            Directory.CreateDirectory(outputPath);
            var lockPath = Path.Combine(outputPath, ".pack.lock");
            using var publicationLock = AcquirePublicationLock(lockPath);
            try {
                var pending = new List<(string Source, string Target)>();
                foreach (var package in packages) {
                    cancellationToken.ThrowIfCancellationRequested();
                    var source = Path.Combine(stagingPath, "packages", package.RelativeDirectory);
                    var target = Path.Combine(outputPath, package.RelativeDirectory);
                    if (Directory.Exists(target)) {
                        await ValidateExistingPackageAsync(target, source, package, cancellationToken);
                        continue;
                    }
                    if (File.Exists(target) || File.Exists(Path.GetDirectoryName(target)!)) {
                        throw new IOException($"Cannot publish immutable package '{target}': a file occupies its path.");
                    }
                    if (!File.Exists(Path.Combine(source, ArchiveName))) {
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
        private static async Task ValidateExistingPackageAsync(string target, string source, BuiltPackage package, CancellationToken cancellationToken) {
            // compare canonical archive contents and all external metadata except the original package build time
            var descriptor = Path.Combine(target, ManifestFileNames.Json);
            var archive = Path.Combine(target, ArchiveName);
            if (!File.Exists(descriptor) || !File.Exists(archive) || Directory.EnumerateFileSystemEntries(target).Count() != 2) {
                throw new InvalidOperationException($"Existing immutable package has an incomplete or unrecognized representation: {target}");
            }
            JsonObject existing;
            try {
                existing = await ReadJsonObjectAsync(descriptor, cancellationToken);
            } catch (JsonException exception) {
                throw new InvalidOperationException($"Existing immutable package identity collides with different or damaged content: {target}", exception);
            }
            var expected = await ReadJsonObjectAsync(Path.Combine(source, ManifestFileNames.Json), cancellationToken);
            var existingLocal = package.Kind == DescriptorKind.XShell ? existing["xshell"] as JsonObject : (existing["modules"] as JsonObject)?[package.Id] as JsonObject;
            if (existingLocal == null) throw new InvalidOperationException($"Existing immutable package has no local definition: {target}");
            if (existingLocal.TryGetPropertyValue("builtAt", out var builtAt) &&
                (builtAt is not JsonValue value || !value.TryGetValue<string>(out var timestamp) ||
                !DateTimeOffset.TryParseExact(timestamp, "yyyy-MM-dd'T'HH:mm:ss'Z'", CultureInfo.InvariantCulture,
                    DateTimeStyles.AssumeUniversal, out _))) {
                throw new InvalidOperationException($"Existing immutable package has an invalid builtAt timestamp: {target}");
            }
            existingLocal.Remove("builtAt");
            var expectedLocal = package.Kind == DescriptorKind.XShell ? (JsonObject)expected["xshell"]! : (JsonObject)((JsonObject)expected["modules"]!)[package.Id]!;
            expectedLocal.Remove("builtAt");
            if (!JsonNode.DeepEquals(existing, expected) || await ComputeZipHashAsync(archive, cancellationToken) != package.Hash) {
                throw new InvalidOperationException($"Existing immutable package identity collides with different or damaged content: {target}");
            }
            await ValidateCanonicalDescriptorAsync(archive, existingLocal, target, package, cancellationToken);
        }
        private static async Task ValidateCanonicalDescriptorAsync(string archivePath, JsonObject publishedLocal, string target, BuiltPackage package,
            CancellationToken cancellationToken) {
            // validate descriptor-embedded inventory and canonical publication fields for every reused package
            using var archive = ZipFile.OpenRead(archivePath);
            var descriptorEntry = archive.GetEntry(ManifestFileNames.Json) ??
                throw new InvalidOperationException($"Existing immutable package has an incomplete canonical archive: {target}");
            JsonObject canonical;
            try {
                canonical = JsonNode.Parse(await ReadArchiveTextAsync(descriptorEntry, cancellationToken)) as JsonObject ??
                    throw new JsonException("Canonical descriptor root must be an object.");
            } catch (JsonException exception) {
                throw new InvalidOperationException($"Existing immutable package has an invalid canonical descriptor: {target}", exception);
            }
            var canonicalLocal = package.Kind == DescriptorKind.XShell ? canonical["xshell"] as JsonObject :
                (canonical["modules"] as JsonObject)?[package.Id] as JsonObject;
            if (canonicalLocal == null || canonicalLocal["hash"]?.GetValue<string>() != "" || canonicalLocal.ContainsKey("builtAt") ||
                canonicalLocal["files"] is not JsonArray canonicalFiles || publishedLocal["files"] is not JsonArray publishedFiles ||
                !JsonNode.DeepEquals(canonicalFiles, publishedFiles)) {
                throw new InvalidOperationException($"Existing immutable package has an invalid canonical descriptor: {target}");
            }
        }
        private static async Task<string> ReadArchiveTextAsync(ZipArchiveEntry entry, CancellationToken cancellationToken) {
            using var stream = entry.Open();
            using var reader = new StreamReader(stream, Encoding.UTF8);
            return await reader.ReadToEndAsync(cancellationToken);
        }
        private static string UtcTimestamp() => DateTimeOffset.UtcNow.ToString("yyyy-MM-dd'T'HH:mm:ss'Z'", CultureInfo.InvariantCulture);
        private static FileStream AcquirePublicationLock(string lockPath) {
            try {
                return new FileStream(lockPath, FileMode.OpenOrCreate, FileAccess.ReadWrite, FileShare.Delete);
            } catch (IOException exception) {
                throw new IOException($"Cannot acquire XShell package repository publication lock '{lockPath}'; another pack may be publishing.", exception);
            }
        }
        private static async Task<string> ComputeZipHashAsync(string archivePath, CancellationToken cancellationToken) {
            using var archive = ZipFile.OpenRead(archivePath);
            using var hash = IncrementalHash.CreateHash(HashAlgorithmName.SHA256);
            var entries = archive.Entries.Where(entry => !entry.FullName.EndsWith('/')).OrderBy(entry => entry.FullName, StringComparer.Ordinal).ToArray();
            if (entries.Select(entry => entry.FullName).Distinct(StringComparer.Ordinal).Count() != entries.Length) {
                throw new InvalidOperationException($"Archive '{archivePath}' contains duplicate entries.");
            }
            foreach (var entry in entries) {
                cancellationToken.ThrowIfCancellationRequested();
                var pathBytes = Encoding.UTF8.GetBytes(entry.FullName);
                var pathLength = new byte[4];
                var fileLength = new byte[8];
                BinaryPrimitives.WriteInt32LittleEndian(pathLength, pathBytes.Length);
                BinaryPrimitives.WriteInt64LittleEndian(fileLength, entry.Length);
                hash.AppendData(pathLength);
                hash.AppendData(pathBytes);
                hash.AppendData(fileLength);
                await using var stream = entry.Open();
                var buffer = new byte[81920];
                int read;
                while ((read = await stream.ReadAsync(buffer, cancellationToken)) > 0) hash.AppendData(buffer.AsSpan(0, read));
            }
            return Convert.ToHexString(hash.GetHashAndReset()).ToLowerInvariant()[..16];
        }
        private static async Task CreateZipAsync(string sourcePath, string archivePath, CancellationToken cancellationToken) {
            // sorted entries and a fixed ZIP timestamp make archive bytes reproducible
            await using var stream = File.Create(archivePath);
            using var archive = new ZipArchive(stream, ZipArchiveMode.Create, leaveOpen: true);
            foreach (var file in Directory.EnumerateFiles(sourcePath, "*", SearchOption.AllDirectories)
                .Select(full => (Full: full, Relative: Path.GetRelativePath(sourcePath, full).Replace('\\', '/')))
                .OrderBy(item => item.Relative, StringComparer.Ordinal)) {
                cancellationToken.ThrowIfCancellationRequested();
                var entry = archive.CreateEntry(file.Relative, CompressionLevel.Optimal);
                entry.LastWriteTime = new DateTimeOffset(1980, 1, 1, 0, 0, 0, TimeSpan.Zero);
                await using var input = File.OpenRead(file.Full);
                await using var output = entry.Open();
                await input.CopyToAsync(output, cancellationToken);
            }
        }
        private static async Task<string> ComputeHashAsync(string path, CancellationToken cancellationToken) {
            // hash canonical package paths and bytes, independent of ZIP metadata and staging location
            using var hash = IncrementalHash.CreateHash(HashAlgorithmName.SHA256);
            foreach (var file in Directory.EnumerateFiles(path, "*", SearchOption.AllDirectories)
                .Select(full => (Full: full, Relative: Path.GetRelativePath(path, full).Replace('\\', '/')))
                .OrderBy(item => item.Relative, StringComparer.Ordinal)) {
                cancellationToken.ThrowIfCancellationRequested();
                var pathBytes = Encoding.UTF8.GetBytes(file.Relative);
                var pathLength = new byte[4];
                var fileLength = new byte[8];
                BinaryPrimitives.WriteInt32LittleEndian(pathLength, pathBytes.Length);
                hash.AppendData(pathLength);
                hash.AppendData(pathBytes);
                await using var stream = File.OpenRead(file.Full);
                BinaryPrimitives.WriteInt64LittleEndian(fileLength, stream.Length);
                hash.AppendData(fileLength);
                var buffer = new byte[81920];
                int read;
                while ((read = await stream.ReadAsync(buffer, cancellationToken)) > 0) hash.AppendData(buffer.AsSpan(0, read));
            }
            return Convert.ToHexString(hash.GetHashAndReset()).ToLowerInvariant()[..16];
        }
        private static async Task CompileResourcesAsync(string workPath, string descriptorPath, CancellationToken cancellationToken) {
            // compile authored resources once and reject conflicting HTML and JavaScript targets
            var resources = Directory.EnumerateFiles(workPath, "*", SearchOption.AllDirectories)
                .Where(file => new[] { ".js", ".html", ".css" }.Contains(Path.GetExtension(file), StringComparer.OrdinalIgnoreCase))
                .OrderBy(file => Path.GetRelativePath(workPath, file), StringComparer.Ordinal).ToArray();
            var runtimePaths = new HashSet<string>(PathComparer());
            foreach (var resource in resources) {
                var target = Path.GetExtension(resource).Equals(".html", StringComparison.OrdinalIgnoreCase) ? Path.ChangeExtension(resource, ".js") : resource;
                if (!runtimePaths.Add(target)) throw new InvalidOperationException($"Conflicting module resources target '{Path.GetRelativePath(workPath, target)}'.");
            }
            var compiler = new ModuleFileCompiler();
            foreach (var resource in resources) {
                cancellationToken.ThrowIfCancellationRequested();
                var compiled = await compiler.CompileAsync(descriptorPath, resource, cancellationToken);
                if (Path.GetExtension(resource).Equals(".html", StringComparison.OrdinalIgnoreCase)) {
                    await File.WriteAllTextAsync(Path.ChangeExtension(resource, ".js"), compiled.Content, cancellationToken);
                    File.Delete(resource);
                } else await File.WriteAllTextAsync(resource, compiled.Content, cancellationToken);
            }
        }
        private static async Task<JsonObject> ReadJsonObjectAsync(string path, CancellationToken cancellationToken) {
            return JsonNode.Parse(await File.ReadAllTextAsync(path, cancellationToken), documentOptions: new JsonDocumentOptions {
                CommentHandling = JsonCommentHandling.Skip, AllowTrailingCommas = true
            }) as JsonObject ?? throw new InvalidOperationException($"Invalid configuration '{path}'.");
        }
        private static JsonNode? Canonicalize(JsonNode? node) {
            // object key order is authored formatting, not part of package semantics
            if (node is JsonObject value) {
                var result = new JsonObject();
                foreach (var item in value.OrderBy(item => item.Key, StringComparer.Ordinal)) result[item.Key] = Canonicalize(item.Value);
                return result;
            }
            if (node is JsonArray array) return new JsonArray(array.Select(Canonicalize).ToArray());
            return node?.DeepClone();
        }
        private static StringComparer PathComparer() => OperatingSystem.IsWindows() ? StringComparer.OrdinalIgnoreCase : StringComparer.Ordinal;
        private static bool IsSameOrInside(string path, string root) {
            var normalizedPath = Path.TrimEndingDirectorySeparator(Path.GetFullPath(path));
            var normalizedRoot = Path.TrimEndingDirectorySeparator(Path.GetFullPath(root));
            var rootPrefix = Path.EndsInDirectorySeparator(normalizedRoot) ? normalizedRoot : normalizedRoot + Path.DirectorySeparatorChar;
            return PathComparer().Equals(normalizedPath, normalizedRoot) || normalizedPath.StartsWith(rootPrefix,
                OperatingSystem.IsWindows() ? StringComparison.OrdinalIgnoreCase : StringComparison.Ordinal);
        }
        private static void CopyDirectory(string source, string destination, CancellationToken cancellationToken) {
            Directory.CreateDirectory(destination);
            foreach (var file in Directory.EnumerateFiles(source, "*", SearchOption.AllDirectories).OrderBy(file => file, StringComparer.Ordinal)) {
                cancellationToken.ThrowIfCancellationRequested();
                var target = Path.Combine(destination, Path.GetRelativePath(source, file));
                Directory.CreateDirectory(Path.GetDirectoryName(target)!);
                File.Copy(file, target);
            }
        }
    }
}
