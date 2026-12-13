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
        IReadOnlyList<KeyValuePair<string, string>> Dependencies, IReadOnlyList<string> PublishedFiles);
    internal sealed record BuiltPackage(string Id, string Version, string Hash, IReadOnlyList<KeyValuePair<string, string>> Dependencies,
        string StagedDirectory, FileIndexItem ManifestFile, FileIndexItem ZipFile, IReadOnlyList<string> PublishedFiles, IReadOnlyList<FileIndexItem> PublishedInventory) {

        // props
        public string RelativeDirectory => Path.Combine(Id, $"{Version}.{Hash}");
        public DescriptorKind Kind => Id == "xshell" ? DescriptorKind.XShell : DescriptorKind.Module;
    }

    // Builds immutable module generations and verifies their manifests and archives.
    internal sealed class PackageBuilder {

        // fields
        internal const string ArchiveName = PackagePublication.ArchiveName;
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
            var sourceRoot = PhysicalPaths.ResolveLinks(new DirectoryInfo(directory));
            RequireContainedSourceEntry(new FileInfo(Path.Combine(sourceRoot, Path.GetFileName(descriptorPath))), sourceRoot);
            var kind = DescriptorClassifier.GetKind(descriptorPath);
            var document = await ModuleManifest.ReadManifestDocumentAsync(descriptorPath, cancellationToken);
            var info = ModuleManifest.ReadManifest(document, descriptorPath, kind, requireMatchingDirectoryName: false);
            var root = JsonObject.Create(document)!;
            if (root.ContainsKey("app")) throw new InvalidOperationException($"Authored configuration '{descriptorPath}' must not define top-level app.");
            if (kind == DescriptorKind.XShell) ValidateFrameworkDescriptor(root);
            else ValidateModuleDescriptor(root, info.Module, descriptorPath);
            return new SourceModule(info.Module, info.Version, descriptorPath, root, kind, info.Dependencies, info.PublishedFiles);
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

            // Match exact canonical paths after compilation has finished.
            var publishedInventory = new List<FileIndexItem>();
            if (module.PublishedFiles.Count != 0) {
                var canonicalFiles = inventory.ToDictionary(file => file.Path, StringComparer.Ordinal);
                foreach (var file in module.PublishedFiles) {
                    if (!canonicalFiles.TryGetValue("/" + file, out var item)) {
                        throw new InvalidOperationException($"Module '{module.Id}' package.publish path '/{file}' is not a file in the completed canonical package.");
                    }
                    publishedInventory.Add(item);
                }
            }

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
            var zipFile = await FilesIndexer.ReadFileAsync(zipPath, RepositoryIndexBuilder.ArchivePath, cancellationToken);
            assets["integrity"] = ArtifactIntegrity.FromInventoryHash(zipFile.Hash);
            owner["assets"] = assets;
            owner["builtAt"] = UtcTimestamp();
            var manifestBytes = Encoding.UTF8.GetBytes(root.ToJsonString(JsonOptions));
            await File.WriteAllBytesAsync(Path.Combine(packageDirectory, ManifestFileNames.Json), manifestBytes, cancellationToken);

            // Publish additional physical copies of the same files that went into the ZIP.
            foreach (var file in module.PublishedFiles) {
                cancellationToken.ThrowIfCancellationRequested();
                var target = Path.Combine(packageDirectory, file);
                Directory.CreateDirectory(Path.GetDirectoryName(target)!);
                File.Copy(Path.Combine(workPath, file), target);
            }
            return new BuiltPackage(module.Id, module.Version, hash, module.Dependencies, packageDirectory,
                new FileIndexItem(RepositoryIndexBuilder.ManifestPath, manifestBytes.LongLength, Convert.ToHexStringLower(SHA256.HashData(manifestBytes))),
                zipFile, module.PublishedFiles, publishedInventory);
        }
        internal async Task<(FileIndexItem ManifestFile, FileIndexItem ZipFile)> ValidateExistingPackageAsync(string target, BuiltPackage package, RepositoryFile? indexedManifest,
            CancellationToken cancellationToken) {
            // Compare logical metadata independently of the original build time and archive representation.
            var (existing, owner, manifestFile, zipIntegrity, files) = await ReadPublishedPackageAsync(target, package.Id, indexedManifest, cancellationToken);
            ValidatePublishedInventory(owner, files, package.PublishedInventory, target);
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
            var zipFile = await FilesIndexer.ReadFileAsync(archive, RepositoryIndexBuilder.ArchivePath, cancellationToken);
            if (ArtifactIntegrity.FromInventoryHash(zipFile.Hash) != zipIntegrity) {
                throw new InvalidOperationException($"Existing immutable package ZIP integrity does not match the published manifest: {archive}");
            }
            try {
                if (await ComputeZipHashAsync(archive, cancellationToken) != package.Hash) {
                    throw new InvalidOperationException($"Existing immutable package identity collides with different or damaged content: {target}");
                }
                await ValidateCanonicalArtifactsAsync(archive, owner, target, package.Id, files, cancellationToken);
            } catch (InvalidDataException exception) {
                throw new InvalidOperationException($"Existing immutable package has a damaged archive: {archive}", exception);
            }
            return (manifestFile, zipFile);
        }
        internal async Task ValidateSelectedPackageAsync(string target, string id, string version, RepositoryVersionEntry entry, CancellationToken cancellationToken) {
            // Validate indexed identity before checking separately published representations.
            var (_, owner, _, zipIntegrity, files) = await ReadPublishedPackageAsync(target, id, entry.Files[RepositoryIndexBuilder.ManifestPath], cancellationToken);
            var expectedZip = entry.Files[RepositoryIndexBuilder.ArchivePath];
            var publishedInventory = entry.Files.Values.Where(file => file.Path is not (RepositoryIndexBuilder.ManifestPath or RepositoryIndexBuilder.ArchivePath))
                .Select(file => new FileIndexItem(file.Path, file.Size!.Value, file.Hash!)).ToArray();
            ValidatePublishedInventory(owner, files, publishedInventory, target);
            if (ArtifactIntegrity.FromInventoryHash(expectedZip.Hash!) != zipIntegrity) {
                throw new InvalidOperationException($"Selected immutable package ZIP integrity does not match the repository index: {target}");
            }
            if (!JsonNode.DeepEquals(owner["version"], (JsonNode?)version) || !JsonNode.DeepEquals(owner["hash"], (JsonNode?)entry.Hash) ||
                !JsonNode.DeepEquals((owner["assets"] as JsonObject)?["url"], (JsonNode?)$"url:./{ArchiveName}") ||
                !MatchesDependencies(owner, entry.Dependencies)) {
                throw new InvalidOperationException($"Selected immutable package metadata does not match the repository index: {target}");
            }
            // Check the installed archive even when the generation advertises no authored files.
            var archive = Path.Combine(target, ArchiveName);
            var actualZip = await FilesIndexer.ReadFileAsync(archive, RepositoryIndexBuilder.ArchivePath, cancellationToken);
            if (actualZip.Hash != expectedZip.Hash || actualZip.Size != expectedZip.Size) {
                throw new InvalidOperationException($"Selected immutable package ZIP integrity or size does not match the published manifest or repository index: {archive}");
            }
            if (files.Count != 0) await ValidateCanonicalArtifactsAsync(archive, owner, target, id, files, cancellationToken);
        }
        internal async Task ValidateCopiedPackageAsync(string target, BuiltPackage package, CancellationToken cancellationToken) {
            // Verify the exact copied manifest and ZIP against the digests produced during the build.
            var manifestFile = package.ManifestFile;
            var (_, owner, _, zipIntegrity, files) = await ReadPublishedPackageAsync(target, package.Id,
                new RepositoryFile(manifestFile.Path, manifestFile.Size, manifestFile.Hash), cancellationToken);
            var archive = Path.Combine(target, ArchiveName);
            ValidatePublishedInventory(owner, files, package.PublishedInventory, target);
            var zipFile = await FilesIndexer.ReadFileAsync(archive, RepositoryIndexBuilder.ArchivePath, cancellationToken);
            if (zipFile != package.ZipFile || ArtifactIntegrity.FromInventoryHash(zipFile.Hash) != zipIntegrity) {
                throw new InvalidOperationException($"Copied package ZIP integrity does not match the published manifest: {archive}");
            }
            if (files.Count != 0) await ValidateCanonicalArtifactsAsync(archive, owner, target, package.Id, files, cancellationToken);
        }
        internal static void ValidatePackageFiles(string path, IReadOnlyList<string> files, bool allowIncomplete = false) {
            // Match files and necessary parent directories by their exact canonical names.
            if (!Directory.Exists(path) || PhysicalPaths.HasRedirectedPath(new DirectoryInfo(path))) {
                throw new InvalidOperationException($"Immutable package has an incomplete or unrecognized representation: {path}");
            }
            var expected = new Dictionary<string, bool>(StringComparer.Ordinal) {
                [ManifestFileNames.Json] = false,
                [ArchiveName] = false
            };
            foreach (var file in files) {
                expected.Add(file, false);
                for (var index = file.LastIndexOf('/'); index >= 0; index = file.LastIndexOf('/', index - 1)) expected.TryAdd(file[..index], true);
            }
            var pending = new Stack<(DirectoryInfo Directory, string Prefix)>();
            pending.Push((new DirectoryInfo(path), ""));
            while (pending.TryPop(out var folder)) {
                foreach (var entry in folder.Directory.EnumerateFileSystemInfos()) {
                    var relative = folder.Prefix + entry.Name;
                    if (!expected.Remove(relative, out var isDirectory) || isDirectory != (entry is DirectoryInfo) ||
                        (entry.Attributes & FileAttributes.ReparsePoint) != 0) {
                        throw new InvalidOperationException($"Immutable package has an incomplete or unrecognized representation: {entry.FullName}");
                    }
                    if (entry is DirectoryInfo directory) pending.Push((directory, relative + "/"));
                }
            }
            if (!allowIncomplete && expected.Count != 0) {
                throw new InvalidOperationException($"Immutable package has an incomplete or unrecognized representation: {path}");
            }
        }
        internal static async Task ValidateInterruptedPackageAsync(DirectoryInfo directory, string id, string version, string hash,
            CancellationToken cancellationToken) {
            // A partial manifest is possible only before copying any non-base artifacts.
            IReadOnlyList<string> files = [];
            if (directory.EnumerateFileSystemInfos().Any(entry => entry is not FileInfo || entry.Name is not (ManifestFileNames.Json or ArchiveName))) {
                var path = Path.Combine(directory.FullName, ManifestFileNames.Json);
                var manifest = await ReadJsonObjectAsync(path, cancellationToken);
                var kind = GetKind(id);
                var owner = GetOwner(manifest, kind, id);
                if (owner == null || !JsonNode.DeepEquals(owner["version"], (JsonNode?)version) || !JsonNode.DeepEquals(owner["hash"], (JsonNode?)hash)) {
                    throw new InvalidOperationException($"Staged package manifest does not match the generation identity: {path}");
                }
                files = PackagePublication.Read(manifest, kind, id, path);
            }
            ValidatePackageFiles(directory.FullName, files, allowIncomplete: true);
        }

        // methods private
        private static async Task<(JsonObject Manifest, JsonObject Owner, FileIndexItem ManifestFile, string ZipIntegrity, IReadOnlyList<string> Files)>
            ReadPublishedPackageAsync(string target, string id, RepositoryFile? indexedManifest, CancellationToken cancellationToken) {
            // Verify indexed manifest bytes before consuming descriptor metadata.
            var descriptor = Path.Combine(target, ManifestFileNames.Json);
            if (!Directory.Exists(target) || PhysicalPaths.HasRedirectedPath(new DirectoryInfo(target)) || !File.Exists(descriptor) ||
                (File.GetAttributes(descriptor) & FileAttributes.ReparsePoint) != 0) {
                throw new InvalidOperationException($"Immutable package has an incomplete or unrecognized representation: {target}");
            }
            var bytes = await File.ReadAllBytesAsync(descriptor, cancellationToken);
            var manifestFile = new FileIndexItem(RepositoryIndexBuilder.ManifestPath, bytes.LongLength, Convert.ToHexStringLower(SHA256.HashData(bytes)));
            if (indexedManifest != null && (manifestFile.Hash != indexedManifest.Hash || manifestFile.Size != indexedManifest.Size)) {
                throw new InvalidOperationException($"Existing immutable package manifest integrity or size does not match the repository index: {descriptor}");
            }
            JsonObject manifest;
            try {
                using var reader = new StreamReader(new MemoryStream(bytes, writable: false));
                manifest = ParseJsonObject(reader.ReadToEnd(), descriptor);
            } catch (JsonException exception) {
                throw new InvalidOperationException($"Existing immutable package has an invalid published manifest: {descriptor}", exception);
            }

            var kind = GetKind(id);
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
            var files = PackagePublication.Read(manifest, kind, id, descriptor);
            ValidatePackageFiles(target, files);
            return (manifest, owner, manifestFile, zipIntegrity!, files);
        }
        private static DescriptorKind GetKind(string id) {
            // Published generations carry their module identity in the repository path.
            return id == "xshell" ? DescriptorKind.XShell : DescriptorKind.Module;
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
        private static void ValidatePublishedInventory(JsonObject owner, IReadOnlyList<string> files, IReadOnlyList<FileIndexItem> published, string target) {
            // Derive the exact artifact selection from the owning descriptor and canonical inventory.
            if (published.Count != files.Count) {
                throw new InvalidOperationException($"Published artifacts do not match the repository index: {target}");
            }
            if (files.Count == 0) return;
            var declarations = published.ToDictionary(file => file.Path, StringComparer.Ordinal);
            var inventory = (owner["files"] as JsonArray)?.OfType<JsonObject>().ToLookup(file => file["path"]?.GetValue<string>(), StringComparer.Ordinal);
            foreach (var file in files) {
                var path = "/" + file;
                var canonical = inventory?[path].SingleOrDefault();
                if (!declarations.TryGetValue(path, out var item) || canonical?["hash"]?.GetValue<string>() != item.Hash ||
                    canonical?["size"]?.GetValue<long>() != item.Size) {
                    throw new InvalidOperationException($"Published artifact '{path}' does not match canonical inventory metadata: {target}");
                }
            }
        }
        private static async Task ValidateCanonicalArtifactsAsync(string archivePath, JsonObject publishedLocal, string target, string id,
            IReadOnlyList<string> files, CancellationToken cancellationToken) {
            // Match the canonical inventory and publication declaration with the published descriptor.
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
            var canonicalLocal = GetOwner(canonical, GetKind(id), id);
            if (canonicalLocal == null || canonicalLocal["hash"]?.GetValue<string>() != "" || canonicalLocal.ContainsKey("builtAt") ||
                canonicalLocal["files"] is not JsonArray canonicalFiles || publishedLocal["files"] is not JsonArray publishedFiles ||
                !JsonNode.DeepEquals(canonicalFiles, publishedFiles) || !JsonNode.DeepEquals(canonicalLocal["package"], publishedLocal["package"])) {
                throw new InvalidOperationException($"Existing immutable package has an invalid canonical descriptor: {target}");
            }
            if (files.Count == 0) return;

            // Compare complete streams and reject ambiguous or missing ZIP entries.
            var requested = files.ToHashSet(StringComparer.Ordinal);
            var entries = archive.Entries.Where(entry => requested.Contains(entry.FullName)).ToLookup(entry => entry.FullName, StringComparer.Ordinal);
            var externalBuffer = new byte[81920];
            var canonicalBuffer = new byte[81920];
            var inventory = canonicalFiles.OfType<JsonObject>().ToDictionary(file => file["path"]!.GetValue<string>(), StringComparer.Ordinal);
            foreach (var file in files) {
                var path = Path.Combine(target, file);
                var physical = await FilesIndexer.ReadFileAsync(path, "/" + file, cancellationToken);
                if (!inventory.TryGetValue(physical.Path, out var canonicalFile) || canonicalFile["hash"]?.GetValue<string>() != physical.Hash ||
                    canonicalFile["size"]?.GetValue<long>() != physical.Size) {
                    throw new InvalidOperationException($"Published file '{path}' does not match its canonical ZIP entry or inventory digest.");
                }
                var matches = entries[file];
                if (matches.Count() != 1) throw new InvalidOperationException($"Published file '{path}' must correspond to one canonical ZIP entry.");
                await using var external = File.OpenRead(path);
                await using var archived = matches.Single().Open();
                while (true) {
                    var length = await external.ReadAtLeastAsync(externalBuffer, externalBuffer.Length, false, cancellationToken);
                    var canonicalLength = await archived.ReadAtLeastAsync(canonicalBuffer, canonicalBuffer.Length, false, cancellationToken);
                    if (length != canonicalLength || !externalBuffer.AsSpan(0, length).SequenceEqual(canonicalBuffer.AsSpan(0, canonicalLength))) {
                        throw new InvalidOperationException($"Published file '{path}' does not match its canonical ZIP entry.");
                    }
                    if (length < externalBuffer.Length) break;
                }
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
            // Stage source bytes under logical paths while confining traversal to the physical module tree.
            var root = PhysicalPaths.ResolveLinks(new DirectoryInfo(source));
            var ancestors = new HashSet<string>(OperatingSystem.IsWindows() ? StringComparer.OrdinalIgnoreCase : StringComparer.Ordinal);
            Directory.CreateDirectory(destination);
            CopyTree(root, "");

            void CopyTree(string folder, string prefix) {
                // Detect links that would revisit a physical directory already on this traversal branch.
                if (!ancestors.Add(folder)) throw new InvalidOperationException($"Module source contains a redirected directory cycle: {folder}");
                foreach (var entry in new DirectoryInfo(folder).EnumerateFileSystemInfos()) {
                    cancellationToken.ThrowIfCancellationRequested();
                    var physicalPath = RequireContainedSourceEntry(entry, root);
                    var relative = Path.Combine(prefix, entry.Name);
                    if (entry is DirectoryInfo) {
                        CopyTree(physicalPath, relative);
                        continue;
                    }
                    ValidateZipEntrySize(relative, new FileInfo(physicalPath).Length);
                    var target = Path.Combine(destination, relative);
                    Directory.CreateDirectory(Path.GetDirectoryName(target)!);
                    File.Copy(physicalPath, target);
                }
                ancestors.Remove(folder);
            }
        }
        private static string RequireContainedSourceEntry(FileSystemInfo entry, string root) {
            // Resolve source links before reading bytes, rejecting any target outside the module.
            if ((entry.Attributes & FileAttributes.ReparsePoint) == 0) return entry.FullName;
            var physicalPath = PhysicalPaths.ResolveLinks(entry);
            if (entry.LinkTarget == null || !PhysicalPaths.IsInside(physicalPath, root)) {
                throw new InvalidOperationException($"Module source contains a redirected path outside its physical package tree: {entry.FullName}");
            }
            return physicalPath;
        }
    }
}
