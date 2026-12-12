using System.Buffers.Binary;
using System.IO.Compression;
using System.Globalization;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;

using DProjects.XShell.Services.Compilation;
using DProjects.XShell.Services.Modules;

namespace DProjects.XShell.Services.Packaging {

    internal sealed record SourceModule(string Id, string Version, string DescriptorPath, JsonObject Configuration, DescriptorKind Kind,
        IReadOnlyList<KeyValuePair<string, string>> Dependencies);
    internal sealed record BuiltPackage(string Id, string Version, string Hash, IReadOnlyList<KeyValuePair<string, string>> Dependencies,
        string StagedDirectory, string ManifestIntegrity) {

        // props
        public string RelativeDirectory => Path.Combine(Id, $"{Version}.{Hash}");
        public DescriptorKind Kind => Id == "xshell" ? DescriptorKind.XShell : DescriptorKind.Module;
    }

    // Builds immutable module generations and verifies their manifests and archives.
    internal sealed class PackageBuilder {

        // fields
        internal const string ArchiveName = "module.zip";
        private const long MaxZipEntrySize = 256L * 1024 * 1024;
        private static readonly JsonSerializerOptions JsonOptions = new() { WriteIndented = true };

        // methods
        internal async Task<SourceModule> ReadSourceAsync(string descriptorPath, CancellationToken cancellationToken) {
            // reject immutable packages as source inputs
            descriptorPath = Path.GetFullPath(descriptorPath);
            var directory = Path.GetDirectoryName(descriptorPath)!;
            if (File.Exists(Path.Combine(directory, ArchiveName))) {
                throw new InvalidOperationException($"Immutable package '{descriptorPath}' cannot be used as module source.");
            }

            // use the authored identity and validate descriptor ownership before staging
            var kind = DescriptorClassifier.GetKind(descriptorPath);
            var document = await ModuleManifest.ReadManifestDocumentAsync(descriptorPath, cancellationToken);
            var info = ModuleManifest.ReadManifest(document, descriptorPath, kind, requireMatchingDirectoryName: false);
            var root = JsonObject.Create(document)!;
            if (root.ContainsKey("app")) throw new InvalidOperationException($"Authored configuration '{descriptorPath}' must not define top-level app.");
            if (kind == DescriptorKind.XShell) ValidateFrameworkDescriptor(root);
            else ValidateModuleDescriptor(root, info.Module, descriptorPath);
            return new SourceModule(info.Module, info.Version, descriptorPath, root, kind, info.Dependencies);
        }
        internal async Task<BuiltPackage> BuildAsync(SourceModule module, string stagingPath, CancellationToken cancellationToken) {
            // stage the source and prepare the canonical descriptor
            cancellationToken.ThrowIfCancellationRequested();
            var workPath = Path.Combine(stagingPath, "work", module.Id);
            CopyDirectory(Path.GetDirectoryName(module.DescriptorPath)!, workPath, cancellationToken);
            var stagedDescriptor = Path.Combine(workPath, ManifestFileNames.Json);
            var sourceOwner = GetOwner(module.Configuration, module.Kind, module.Id)!;
            var root = (JsonObject)Canonicalize(module.Configuration, sourceOwner["dependencies"] as JsonObject)!;
            DescriptorInventory.RemovePublicationIntegrity(root);
            var owner = GetOwner(root, module.Kind, module.Id)!;
            if (module.Kind == DescriptorKind.Module) {
                foreach (var item in (JsonObject)root["modules"]!) (item.Value as JsonObject)?.Remove("builtAt");
            } else {
                owner.Remove("builtAt");
            }
            owner.Remove("files");
            owner["hash"] = "";
            await File.WriteAllTextAsync(stagedDescriptor, root.ToJsonString(JsonOptions), cancellationToken);
            var jsoncPath = Path.Combine(workPath, ManifestFileNames.Jsonc);
            if (File.Exists(jsoncPath)) File.Delete(jsoncPath);

            // compile normal modules and generate the owning definition's inventory from the staged files
            if (module.Kind == DescriptorKind.Module) await CompileResourcesAsync(workPath, stagedDescriptor, cancellationToken);
            var inventory = await new FilesIndexer().CreateAsync(workPath, cancellationToken);
            var enrichedInventory = await new ResourceMetadataBuilder().EnrichAsync(workPath, inventory, cancellationToken);
            owner["files"] = DescriptorInventory.CreateJsonArray(enrichedInventory);
            await File.WriteAllTextAsync(stagedDescriptor, root.ToJsonString(JsonOptions), cancellationToken);

            // stage a complete immutable package independently of the destination
            var hash = await ComputeHashAsync(workPath, cancellationToken);
            var packageDirectory = Path.Combine(stagingPath, "packages", module.Id, $"{module.Version}.{hash}");
            Directory.CreateDirectory(packageDirectory);
            var zipPath = Path.Combine(packageDirectory, ArchiveName);
            await CreateZipAsync(workPath, zipPath, cancellationToken);
            if (new FileInfo(zipPath).Length >= uint.MaxValue) {
                throw new InvalidOperationException($"Module '{module.Id}' exceeds the classic ZIP archive size limit required by the Service Worker.");
            }
            if (await ComputeZipHashAsync(zipPath, cancellationToken) != hash) {
                throw new InvalidOperationException($"Generated ZIP for '{module.Id}' does not match its package hash.");
            }

            // Write the external manifest with ZIP integrity, then record the digest of the bytes written.
            owner["hash"] = hash;
            var assets = owner["assets"] as JsonObject ?? new JsonObject();
            assets["url"] = $"url:./{ArchiveName}";
            assets["integrity"] = await ArtifactIntegrity.ComputeFileAsync(zipPath, cancellationToken);
            owner["assets"] = assets;
            owner["builtAt"] = UtcTimestamp();
            var manifestBytes = Encoding.UTF8.GetBytes(root.ToJsonString(JsonOptions));
            await File.WriteAllBytesAsync(Path.Combine(packageDirectory, ManifestFileNames.Json), manifestBytes, cancellationToken);
            return new BuiltPackage(module.Id, module.Version, hash, module.Dependencies, packageDirectory, ArtifactIntegrity.Compute(manifestBytes));
        }
        internal async Task<string> ValidateExistingPackageAsync(string target, BuiltPackage package, string? indexedIntegrity,
            CancellationToken cancellationToken) {
            // Compare logical metadata independently of the original build time and archive representation.
            var (existing, owner, manifestIntegrity, zipIntegrity) = await ReadPublishedPackageAsync(target, package.Id, indexedIntegrity, cancellationToken);
            var expected = await ReadJsonObjectAsync(Path.Combine(package.StagedDirectory, ManifestFileNames.Json), cancellationToken);
            var expectedOwner = GetOwner(expected, package.Kind, package.Id)!;
            owner.Remove("builtAt");
            expectedOwner.Remove("builtAt");
            ((JsonObject)owner["assets"]!).Remove("integrity");
            ((JsonObject)expectedOwner["assets"]!).Remove("integrity");
            if (!JsonNode.DeepEquals(existing, expected) || !MatchesDependencies(owner, package.Dependencies)) {
                throw new InvalidOperationException($"Existing immutable package identity collides with different or damaged content: {target}");
            }

            // Verify the exact ZIP bytes and the canonical package content before reuse.
            var archive = Path.Combine(target, ArchiveName);
            if (await ArtifactIntegrity.ComputeFileAsync(archive, cancellationToken) != zipIntegrity) {
                throw new InvalidOperationException($"Existing immutable package ZIP integrity does not match the published manifest: {archive}");
            }
            try {
                if (await ComputeZipHashAsync(archive, cancellationToken) != package.Hash) {
                    throw new InvalidOperationException($"Existing immutable package identity collides with different or damaged content: {target}");
                }
                await ValidateCanonicalDescriptorAsync(archive, owner, target, package, cancellationToken);
            } catch (InvalidDataException exception) {
                throw new InvalidOperationException($"Existing immutable package has a damaged archive: {archive}", exception);
            }
            return manifestIntegrity;
        }
        internal async Task ValidateSelectedPackageAsync(string target, string id, string version, RepositoryVersionEntry entry, CancellationToken cancellationToken) {
            // validate indexed identity without rehashing an unrelated archive
            var (_, owner, _, _) = await ReadPublishedPackageAsync(target, id, entry.Integrity, cancellationToken);
            if (!JsonNode.DeepEquals(owner["version"], (JsonNode?)version) || !JsonNode.DeepEquals(owner["hash"], (JsonNode?)entry.Hash) ||
                !JsonNode.DeepEquals((owner["assets"] as JsonObject)?["url"], (JsonNode?)$"url:./{ArchiveName}") ||
                !MatchesDependencies(owner, entry.Dependencies)) {
                throw new InvalidOperationException($"Selected immutable package metadata does not match the repository index: {target}");
            }
        }
        internal async Task ValidateCopiedPackageAsync(string target, BuiltPackage package, CancellationToken cancellationToken) {
            // Verify the exact copied manifest and ZIP against the digests produced during the build.
            var (_, _, _, zipIntegrity) = await ReadPublishedPackageAsync(target, package.Id, package.ManifestIntegrity, cancellationToken);
            var archive = Path.Combine(target, ArchiveName);
            if (await ArtifactIntegrity.ComputeFileAsync(archive, cancellationToken) != zipIntegrity) {
                throw new InvalidOperationException($"Copied package ZIP integrity does not match the published manifest: {archive}");
            }
        }
        internal static void ValidatePackageFiles(string path) {
            // both staged and selected generations use the same immutable representation
            if (!File.Exists(Path.Combine(path, ManifestFileNames.Json)) || !File.Exists(Path.Combine(path, ArchiveName)) ||
                Directory.EnumerateFileSystemEntries(path).Count() != 2) {
                throw new InvalidOperationException($"Immutable package has an incomplete or unrecognized representation: {path}");
            }
        }

        // methods private
        private static async Task<(JsonObject Manifest, JsonObject Owner, string ManifestIntegrity, string ZipIntegrity)> ReadPublishedPackageAsync(
            string target, string id, string? indexedIntegrity, CancellationToken cancellationToken) {
            // Verify indexed manifest bytes before consuming descriptor metadata.
            ValidatePackageFiles(target);
            var descriptor = Path.Combine(target, ManifestFileNames.Json);
            var bytes = await File.ReadAllBytesAsync(descriptor, cancellationToken);
            var integrity = ArtifactIntegrity.Compute(bytes);
            if (indexedIntegrity != null && integrity != indexedIntegrity) {
                throw new InvalidOperationException($"Existing immutable package manifest integrity does not match the repository index: {descriptor}");
            }
            JsonObject manifest;
            try {
                using var reader = new StreamReader(new MemoryStream(bytes, writable: false));
                manifest = ParseJsonObject(reader.ReadToEnd(), descriptor);
            } catch (JsonException exception) {
                throw new InvalidOperationException($"Existing immutable package has an invalid published manifest: {descriptor}", exception);
            }

            var kind = id == "xshell" ? DescriptorKind.XShell : DescriptorKind.Module;
            var owner = GetOwner(manifest, kind, id);
            if (owner == null || (kind == DescriptorKind.Module && owner.ContainsKey("configUrl"))) {
                throw new InvalidOperationException($"Existing immutable package has no local definition: {target}");
            }
            if (owner.TryGetPropertyValue("builtAt", out var builtAt) &&
                (builtAt is not JsonValue value || !value.TryGetValue<string>(out var timestamp) ||
                !DateTimeOffset.TryParseExact(timestamp, "yyyy-MM-dd'T'HH:mm:ss'Z'", CultureInfo.InvariantCulture,
                    DateTimeStyles.AssumeUniversal, out _))) {
                throw new InvalidOperationException($"Existing immutable package has an invalid builtAt timestamp: {target}");
            }
            // A published descriptor must supply the ZIP digest even when the archive is not reread.
            if (owner["assets"] is not JsonObject assets || !assets.TryGetPropertyValue("integrity", out var declaredIntegrity)) {
                throw new InvalidOperationException($"Existing immutable package lacks ZIP integrity metadata: {descriptor}. " +
                    "Regenerate the production repository from its source versions into a new destination.");
            }
            if (declaredIntegrity is not JsonValue digest || !digest.TryGetValue<string>(out var zipIntegrity) || !ArtifactIntegrity.IsValid(zipIntegrity)) {
                throw new InvalidOperationException($"Existing immutable package has invalid SHA-256 ZIP integrity: {descriptor}");
            }
            return (manifest, owner, integrity, zipIntegrity!);
        }
        private static bool MatchesDependencies(JsonObject owner, IReadOnlyList<KeyValuePair<string, string>> expected) {
            // published manifests may omit an empty declaration
            if (!owner.TryGetPropertyValue("dependencies", out var declared)) return expected.Count == 0;
            return declared is JsonObject dependencies && dependencies.Count == expected.Count &&
                dependencies.Zip(expected).All(pair => pair.First.Key == pair.Second.Key &&
                    JsonNode.DeepEquals(pair.First.Value, (JsonNode?)pair.Second.Value));
        }
        private static JsonObject? GetOwner(JsonObject root, DescriptorKind kind, string id) {
            // Identify the descriptor that owns the input package files.
            return kind == DescriptorKind.XShell ? root["xshell"] as JsonObject : (root["modules"] as JsonObject)?[id] as JsonObject;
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
            var canonicalLocal = GetOwner(canonical, package.Kind, package.Id);
            if (canonicalLocal == null || canonicalLocal["hash"]?.GetValue<string>() != "" || canonicalLocal.ContainsKey("builtAt") ||
                canonicalLocal["files"] is not JsonArray canonicalFiles || publishedLocal["files"] is not JsonArray publishedFiles ||
                !JsonNode.DeepEquals(canonicalFiles, publishedFiles)) {
                throw new InvalidOperationException($"Existing immutable package has an invalid canonical descriptor: {target}");
            }
        }
        private static async Task<string> ReadArchiveTextAsync(ZipArchiveEntry entry, CancellationToken cancellationToken) {
            // Read the named package entry as text.
            using var stream = entry.Open();
            using var reader = new StreamReader(stream, Encoding.UTF8);
            return await reader.ReadToEndAsync(cancellationToken);
        }
        private static string UtcTimestamp() {
            // Format the current UTC time for publication metadata.
            return DateTimeOffset.UtcNow.ToString("yyyy-MM-dd'T'HH:mm:ss'Z'", CultureInfo.InvariantCulture);
        }
        private static async Task<string> ComputeZipHashAsync(string archivePath, CancellationToken cancellationToken) {
            // Compute the generation identity from archive paths and contents.
            using var archive = ZipFile.OpenRead(archivePath);
            using var hash = IncrementalHash.CreateHash(HashAlgorithmName.SHA256);
            // Hash file contents in path order so ZIP metadata does not affect the generation identity.
            var entries = archive.Entries.Where(entry => !entry.FullName.EndsWith('/')).OrderBy(entry => entry.FullName, StringComparer.Ordinal).ToArray();
            if (entries.Select(entry => entry.FullName).Distinct(StringComparer.Ordinal).Count() != entries.Length) {
                throw new InvalidOperationException($"Archive '{archivePath}' contains duplicate entries.");
            }
            foreach (var entry in entries) {
                cancellationToken.ThrowIfCancellationRequested();
                // Prefix paths and contents with their lengths to keep entry boundaries unambiguous.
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
            return Convert.ToHexStringLower(hash.GetHashAndReset());
        }
        private static async Task CreateZipAsync(string sourcePath, string archivePath, CancellationToken cancellationToken) {
            // sorted entries and a fixed ZIP timestamp make archive bytes reproducible
            var files = Directory.EnumerateFiles(sourcePath, "*", SearchOption.AllDirectories)
                .Select(full => (Full: full, Relative: Path.GetRelativePath(sourcePath, full).Replace('\\', '/')))
                .OrderBy(item => item.Relative, StringComparer.Ordinal).ToArray();
            if (files.Length >= ushort.MaxValue) throw new InvalidOperationException("The Service Worker requires fewer than 65,535 entries per ZIP archive.");
            await using var stream = File.Create(archivePath);
            using var archive = new ZipArchive(stream, ZipArchiveMode.Create, leaveOpen: true);
            foreach (var file in files) {
                cancellationToken.ThrowIfCancellationRequested();
                await using var input = File.OpenRead(file.Full);
                ValidateZipEntrySize(file.Relative, input.Length);
                var entry = archive.CreateEntry(file.Relative, CompressionLevel.Optimal);
                entry.LastWriteTime = new DateTimeOffset(1980, 1, 1, 0, 0, 0, TimeSpan.Zero);
                await using var output = entry.Open();
                await input.CopyToAsync(output, cancellationToken);
            }
        }
        private static void ValidateZipEntrySize(string path, long length) {
            // match the Service Worker's extracted-size limit before writing an incompatible package
            if (length > MaxZipEntrySize) throw new InvalidOperationException($"ZIP entry '{path}' exceeds the Service Worker's 256 MiB entry limit.");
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
            return Convert.ToHexStringLower(hash.GetHashAndReset());
        }
        private static async Task CompileResourcesAsync(string workPath, string descriptorPath, CancellationToken cancellationToken) {
            // compile authored resources once and reject conflicting HTML and JavaScript targets
            var resources = Directory.EnumerateFiles(workPath, "*", SearchOption.AllDirectories)
                .Where(file => new[] { ".js", ".html", ".css" }.Contains(Path.GetExtension(file), StringComparer.OrdinalIgnoreCase))
                .OrderBy(file => Path.GetRelativePath(workPath, file), StringComparer.Ordinal).ToArray();
            var runtimePaths = new HashSet<string>(OperatingSystem.IsWindows() ? StringComparer.OrdinalIgnoreCase : StringComparer.Ordinal);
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
            // Load the descriptor and require an object at its root.
            return ParseJsonObject(await File.ReadAllTextAsync(path, cancellationToken), path);
        }
        private static JsonObject ParseJsonObject(string json, string path) {
            // published descriptors are strict JSON and have exactly one value for each property
            return JsonNode.Parse(json, documentOptions: new JsonDocumentOptions {
                AllowDuplicateProperties = false
            }) as JsonObject ?? throw new JsonException($"Descriptor '{path}' must contain a JSON object.");
        }
        private static JsonNode? Canonicalize(JsonNode? node, JsonObject? orderedDependencies) {
            // the owning dependency map controls composition precedence through the module version index
            if (node is JsonObject value) {
                var result = new JsonObject();
                IEnumerable<KeyValuePair<string, JsonNode?>> properties = ReferenceEquals(value, orderedDependencies)
                    ? value : value.OrderBy(item => item.Key, StringComparer.Ordinal);
                foreach (var item in properties) result[item.Key] = Canonicalize(item.Value, orderedDependencies);
                return result;
            }
            if (node is JsonArray array) return new JsonArray(array.Select(item => Canonicalize(item, orderedDependencies)).ToArray());
            return node?.DeepClone();
        }
        private static void CopyDirectory(string source, string destination, CancellationToken cancellationToken) {
            // copy resources into the private work tree before compiling or replacing descriptors
            Directory.CreateDirectory(destination);
            foreach (var file in Directory.EnumerateFiles(source, "*", SearchOption.AllDirectories).OrderBy(file => file, StringComparer.Ordinal)) {
                cancellationToken.ThrowIfCancellationRequested();
                var relative = Path.GetRelativePath(source, file);
                ValidateZipEntrySize(relative, new FileInfo(file).Length);
                var target = Path.Combine(destination, relative);
                Directory.CreateDirectory(Path.GetDirectoryName(target)!);
                File.Copy(file, target);
            }
        }
    }
}
