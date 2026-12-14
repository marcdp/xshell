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

    internal sealed record SourceModule(string Id, string Version, string DescriptorPath, JsonObject Configuration,
        IReadOnlyList<KeyValuePair<string, string>> Dependencies);
    internal sealed record BuiltPackage(string Id, string Version, string Hash, IReadOnlyList<KeyValuePair<string, string>> Dependencies,
        string StagedDirectory, FileIndexItem ModuleIndexFile, FileIndexItem ZipFile, IReadOnlyList<string> PublishedFiles, IReadOnlyList<FileIndexItem> PublishedInventory) {

        // props
        public string RelativeDirectory => Path.Combine(Id, $"{Version}.{Hash}");
    }

    // Builds immutable module generations and verifies their module indexes and archives.
    internal sealed class PackageBuilder {

        // fields
        internal const string ArchiveName = PackagePublication.ArchiveName;
        private const long MaxZipEntrySize = 256L * 1024 * 1024;
        private static readonly JsonSerializerOptions JsonOptions = new() { WriteIndented = true };
        private readonly string mBootstrapPath;

        // ctor
        internal PackageBuilder(string? bootstrapPath = null) {
            mBootstrapPath = bootstrapPath ?? Path.Combine(BootstrapFilesBuilder.GetResourcePath(false), "bootstrap");
        }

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
            var document = await ModuleIndex.ReadIndexDocumentAsync(descriptorPath, cancellationToken);
            var info = ModuleIndex.ReadIndex(document, descriptorPath, requireMatchingDirectoryName: false);
            var root = JsonObject.Create(document)!;
            return new SourceModule(info.Module, info.Version, descriptorPath, root, info.Dependencies);
        }
        internal async Task<BuiltPackage> BuildAsync(SourceModule module, string stagingPath, CancellationToken cancellationToken) {
            // Stage the source and reserve the Bootstrap archive namespace before compilation.
            cancellationToken.ThrowIfCancellationRequested();
            var workPath = Path.Combine(stagingPath, "work", module.Id);
            var sourcePath = Path.GetDirectoryName(module.DescriptorPath)!;
            CopyDirectory(sourcePath, workPath, cancellationToken);
            var stagedDescriptor = Path.Combine(workPath, ModuleIndexFileNames.Json);
            var owner = (JsonObject)Canonicalize(module.Configuration, module.Configuration["dependencies"] as JsonObject)!;
            owner.Remove("builtAt");
            owner.Remove("files");
            owner["hash"] = "";
            await File.WriteAllTextAsync(stagedDescriptor, owner.ToJsonString(JsonOptions), cancellationToken);
            var jsoncPath = Path.Combine(workPath, ModuleIndexFileNames.Jsonc);
            if (File.Exists(jsoncPath)) File.Delete(jsoncPath);

            // Compile module resources, then add rendered Bootstrap archives to the canonical inputs.
            if (module.Id != "xshell") await CompileResourcesAsync(workPath, stagedDescriptor, cancellationToken);
            var publication = PackagePublication.Read(owner, module.DescriptorPath);
            var publishedFiles = publication.ProductionFiles();
            if (publication.Bootstraps.Count != 0) {
                var templates = BootstrapFilesBuilder.Load(mBootstrapPath, templatesOnly: true);
                var resources = Directory.EnumerateFiles(workPath, "*", SearchOption.AllDirectories)
                    .ToDictionary(file => "/" + Path.GetRelativePath(workPath, file).Replace('\\', '/'), StringComparer.Ordinal);
                foreach (var bootstrap in publication.Bootstraps) {
                    var folder = Path.Combine(stagingPath, "bootstrap", module.Id, bootstrap.Name);
                    await CreateBootstrapArchiveAsync(bootstrap, templates, resources, folder, Path.Combine(workPath, bootstrap.ArchiveName), module.Id, cancellationToken);
                }
            }

            // Inventory the completed module, including all generated archives.
            var inventory = await new FilesIndexer().CreateAsync(workPath, cancellationToken);
            var enrichedInventory = await new ResourceMetadataBuilder().EnrichAsync(workPath, inventory, cancellationToken);
            owner["files"] = DescriptorInventory.CreateJsonArray(enrichedInventory);
            await File.WriteAllTextAsync(stagedDescriptor, owner.ToJsonString(JsonOptions), cancellationToken);

            // Match exact canonical paths after compilation has finished.
            var publishedInventory = new List<FileIndexItem>();
            if (publishedFiles.Length != 0) {
                var canonicalFiles = inventory.ToDictionary(file => file.Path, StringComparer.Ordinal);
                foreach (var file in publishedFiles) {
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

            // Record physical ZIP metadata and write the external module index.
            var zipFile = await FilesIndexer.ReadFileAsync(zipPath, RepositoryIndexBuilder.ArchivePath, cancellationToken);
            owner["hash"] = hash;
            owner["builtAt"] = UtcTimestamp();
            var indexBytes = Encoding.UTF8.GetBytes(owner.ToJsonString(JsonOptions));
            await File.WriteAllBytesAsync(Path.Combine(packageDirectory, ModuleIndexFileNames.Json), indexBytes, cancellationToken);

            // Publish additional physical copies of the same files that went into the ZIP.
            foreach (var file in publishedFiles) {
                cancellationToken.ThrowIfCancellationRequested();
                var target = Path.Combine(packageDirectory, file);
                Directory.CreateDirectory(Path.GetDirectoryName(target)!);
                File.Copy(Path.Combine(workPath, file), target);
            }
            return new BuiltPackage(module.Id, module.Version, hash, module.Dependencies, packageDirectory,
                new FileIndexItem(RepositoryIndexBuilder.ModuleIndexPath, indexBytes.LongLength, Convert.ToHexStringLower(SHA256.HashData(indexBytes))),
                zipFile, publishedFiles, publishedInventory);
        }
        internal async Task<(FileIndexItem ModuleIndexFile, FileIndexItem ZipFile)> ValidateExistingPackageAsync(string target, BuiltPackage package, RepositoryVersionEntry? indexedEntry,
            CancellationToken cancellationToken) {
            // Compare logical metadata independently of the original build time and archive representation.
            var (existing, moduleIndexFile, files) = await ReadPublishedPackageAsync(target, package.Id, indexedEntry?.Files[RepositoryIndexBuilder.ModuleIndexPath], cancellationToken);
            var publishedInventory = indexedEntry == null ? package.PublishedInventory : GetPublishedInventory(indexedEntry);
            ValidatePublishedInventory(existing, files, publishedInventory, target);
            var expected = await ReadJsonObjectAsync(Path.Combine(package.StagedDirectory, ModuleIndexFileNames.Json), cancellationToken);
            existing.Remove("builtAt");
            expected.Remove("builtAt");
            if (!JsonNode.DeepEquals(existing, expected) || !MatchesDependencies(existing, package.Dependencies)) {
                throw new InvalidOperationException($"Existing immutable package identity collides with different or damaged content: {target}");
            }

            // Verify the exact ZIP bytes and the canonical package content before reuse.
            var archive = Path.Combine(target, ArchiveName);
            var zipFile = await FilesIndexer.ReadFileAsync(archive, RepositoryIndexBuilder.ArchivePath, cancellationToken);
            if (indexedEntry != null && !MatchesFile(zipFile, indexedEntry.Files[RepositoryIndexBuilder.ArchivePath])) {
                throw new InvalidOperationException($"Existing immutable package ZIP integrity or size does not match the repository index: {archive}");
            }
            try {
                if (await ComputeZipHashAsync(archive, cancellationToken) != package.Hash) {
                    throw new InvalidOperationException($"Existing immutable package identity collides with different or damaged content: {target}");
                }
                await ValidateCanonicalArtifactsAsync(archive, existing, target, package.Id, files, cancellationToken);
            } catch (InvalidDataException exception) {
                throw new InvalidOperationException($"Existing immutable package has a damaged archive: {archive}", exception);
            }
            return (moduleIndexFile, zipFile);
        }
        internal async Task ValidateSelectedPackageAsync(string target, string id, string version, RepositoryVersionEntry entry, CancellationToken cancellationToken) {
            // Validate indexed identity before checking separately published representations.
            var (published, _, files) = await ReadPublishedPackageAsync(target, id, entry.Files[RepositoryIndexBuilder.ModuleIndexPath], cancellationToken);
            var expectedZip = entry.Files[RepositoryIndexBuilder.ArchivePath];
            ValidatePublishedInventory(published, files, GetPublishedInventory(entry), target);
            if (!JsonNode.DeepEquals(published["version"], (JsonNode?)version) || !JsonNode.DeepEquals(published["hash"], (JsonNode?)entry.Hash) ||
                !MatchesDependencies(published, entry.Dependencies)) {
                throw new InvalidOperationException($"Selected immutable package metadata does not match the repository index: {target}");
            }
            // Check the installed archive even when the generation advertises no authored files.
            var archive = Path.Combine(target, ArchiveName);
            var actualZip = await FilesIndexer.ReadFileAsync(archive, RepositoryIndexBuilder.ArchivePath, cancellationToken);
            if (!MatchesFile(actualZip, expectedZip)) {
                throw new InvalidOperationException($"Selected immutable package ZIP integrity or size does not match the repository index: {archive}");
            }
            await ValidateCanonicalArtifactsAsync(archive, published, target, id, files, cancellationToken);
            if (await ComputeZipHashAsync(archive, cancellationToken) != entry.Hash) {
                throw new InvalidOperationException($"Selected immutable package generation hash does not match the repository index: {archive}");
            }
        }
        internal async Task ValidateCopiedPackageAsync(string target, BuiltPackage package, CancellationToken cancellationToken) {
            // Verify the exact copied module index and ZIP against the digests produced during the build.
            var moduleIndexFile = package.ModuleIndexFile;
            var (published, _, files) = await ReadPublishedPackageAsync(target, package.Id,
                new RepositoryFile(moduleIndexFile.Path, moduleIndexFile.Size, moduleIndexFile.Hash), cancellationToken);
            var archive = Path.Combine(target, ArchiveName);
            ValidatePublishedInventory(published, files, package.PublishedInventory, target);
            var zipFile = await FilesIndexer.ReadFileAsync(archive, RepositoryIndexBuilder.ArchivePath, cancellationToken);
            if (zipFile != package.ZipFile) {
                throw new InvalidOperationException($"Copied package ZIP integrity or size does not match the completed build: {archive}");
            }
            if (files.Count != 0) await ValidateCanonicalArtifactsAsync(archive, published, target, package.Id, files, cancellationToken);
        }
        internal static void ValidatePackageFiles(string path, IReadOnlyList<string> files, bool allowIncomplete = false) {
            // Match files and necessary parent directories by their exact canonical names.
            if (!Directory.Exists(path) || PhysicalPaths.HasRedirectedPath(new DirectoryInfo(path))) {
                throw new InvalidOperationException($"Immutable package has an incomplete or unrecognized representation: {path}");
            }
            var expected = new Dictionary<string, bool>(StringComparer.Ordinal) {
                [ModuleIndexFileNames.Json] = false,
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
            // A partial module index is possible only before copying any non-base artifacts.
            IReadOnlyList<string> files = [];
            if (directory.EnumerateFileSystemInfos().Any(entry => entry is not FileInfo || entry.Name is not (ModuleIndexFileNames.Json or ArchiveName))) {
                var path = Path.Combine(directory.FullName, ModuleIndexFileNames.Json);
                var moduleIndex = await ReadJsonObjectAsync(path, cancellationToken);
                if (ModuleIndex.ValidateDefinition(moduleIndex, path) != id || !JsonNode.DeepEquals(moduleIndex["version"], (JsonNode?)version) || !JsonNode.DeepEquals(moduleIndex["hash"], (JsonNode?)hash)) {
                    throw new InvalidOperationException($"Staged package module index does not match the generation identity: {path}");
                }
                files = PackagePublication.Read(moduleIndex, path).ProductionFiles();
            }
            ValidatePackageFiles(directory.FullName, files, allowIncomplete: true);
        }

        // methods private
        private static async Task<(JsonObject ModuleIndex, FileIndexItem ModuleIndexFile, IReadOnlyList<string> Files)>
            ReadPublishedPackageAsync(string target, string id, RepositoryFile? indexedModuleIndex, CancellationToken cancellationToken) {
            // Verify indexed module index bytes before consuming descriptor metadata.
            var descriptor = Path.Combine(target, ModuleIndexFileNames.Json);
            if (!Directory.Exists(target) || PhysicalPaths.HasRedirectedPath(new DirectoryInfo(target)) || !File.Exists(descriptor) ||
                (File.GetAttributes(descriptor) & FileAttributes.ReparsePoint) != 0) {
                throw new InvalidOperationException($"Immutable package has an incomplete or unrecognized representation: {target}");
            }
            var bytes = await File.ReadAllBytesAsync(descriptor, cancellationToken);
            var moduleIndexFile = new FileIndexItem(RepositoryIndexBuilder.ModuleIndexPath, bytes.LongLength, Convert.ToHexStringLower(SHA256.HashData(bytes)));
            if (indexedModuleIndex != null && !MatchesFile(moduleIndexFile, indexedModuleIndex)) {
                throw new InvalidOperationException($"Existing immutable package module index integrity or size does not match the repository index: {descriptor}");
            }
            JsonObject moduleIndex;
            try {
                using var reader = new StreamReader(new MemoryStream(bytes, writable: false));
                moduleIndex = ParseJsonObject(reader.ReadToEnd(), descriptor);
            } catch (JsonException exception) {
                throw new InvalidOperationException($"Existing immutable package has an invalid published module index: {descriptor}", exception);
            }

            if (ModuleIndex.ValidateDefinition(moduleIndex, descriptor) != id) {
                throw new InvalidOperationException($"Existing immutable package module index identity does not match the repository: {target}");
            }
            if (moduleIndex.TryGetPropertyValue("builtAt", out var builtAt) &&
                (builtAt is not JsonValue value || !value.TryGetValue<string>(out var timestamp) ||
                !DateTimeOffset.TryParseExact(timestamp, "yyyy-MM-dd'T'HH:mm:ss'Z'", CultureInfo.InvariantCulture,
                    DateTimeStyles.AssumeUniversal, out _))) {
                throw new InvalidOperationException($"Existing immutable package has an invalid builtAt timestamp: {target}");
            }
            var files = PackagePublication.Read(moduleIndex, descriptor).ProductionFiles();
            ValidatePackageFiles(target, files);
            return (moduleIndex, moduleIndexFile, files);
        }
        private static async Task CreateBootstrapArchiveAsync(NamedBootstrap bootstrap, Dictionary<string, string> templates,
            Dictionary<string, string> resources, string folder, string archive, string moduleId, CancellationToken cancellationToken) {
            // Render the same application files as the middleware, using only the named configuration.
            var files = new Dictionary<string, string>(templates, StringComparer.Ordinal) {
                ["/index.html"] = BootstrapFilesBuilder.RenderIndex(templates["/index.html"], bootstrap.Description,
                    bootstrap.ContentSecurityPolicy, bootstrap.BasePath, bootstrap.Manifest != null),
                ["/index.js"] = BootstrapFilesBuilder.RenderBootstrap(templates["/index.js"], bootstrap.Application),
                ["/sw.js"] = BootstrapFilesBuilder.RenderWorker(templates["/sw.js"], bootstrap.Application)
            };
            if (bootstrap.Manifest != null) {
                var name = string.IsNullOrWhiteSpace(bootstrap.Description) ? moduleId : bootstrap.Description;
                files.Add(BootstrapManifest.Path, bootstrap.Manifest.Render(bootstrap.BasePath, name));
            }
            PackagePublication.ValidateArtifactPaths(files.Keys.Concat(bootstrap.LocalIcons), $"Bootstrap '{bootstrap.Name}'");

            // Preserve icon bytes and application-relative paths, then use the canonical ZIP writer.
            Directory.CreateDirectory(folder);
            foreach (var (path, content) in files) {
                var target = Path.Combine(folder, path[1..]);
                Directory.CreateDirectory(Path.GetDirectoryName(target)!);
                await File.WriteAllTextAsync(target, content, cancellationToken);
            }
            foreach (var icon in bootstrap.LocalIcons) {
                if (!resources.TryGetValue(icon, out var source)) {
                    throw new InvalidOperationException($"Module '{moduleId}' Bootstrap '{bootstrap.Name}' icon '{icon}' must match an existing module resource.");
                }
                var target = Path.Combine(folder, icon[1..]);
                Directory.CreateDirectory(Path.GetDirectoryName(target)!);
                File.Copy(source, target);
            }
            await CreateZipAsync(folder, archive, cancellationToken);
        }
        private static IReadOnlyList<FileIndexItem> GetPublishedInventory(RepositoryVersionEntry entry) {
            // Select the repository metadata for individually published canonical resources.
            return entry.Files.Values.Where(file => file.Path is not (RepositoryIndexBuilder.ModuleIndexPath or RepositoryIndexBuilder.ArchivePath))
                .Select(file => new FileIndexItem(file.Path, file.Size!.Value, file.Hash!)).ToArray();
        }
        private static bool MatchesFile(FileIndexItem actual, RepositoryFile expected) {
            // Compare exact physical artifact metadata.
            return actual.Size == expected.Size && actual.Hash == expected.Hash;
        }
        private static bool MatchesDependencies(JsonObject owner, IReadOnlyList<KeyValuePair<string, string>> expected) {
            // published module indexes may omit an empty declaration
            if (!owner.TryGetPropertyValue("dependencies", out var declared)) return expected.Count == 0;
            return declared is JsonObject dependencies && dependencies.Count == expected.Count &&
                dependencies.Zip(expected).All(pair => pair.First.Key == pair.Second.Key &&
                    JsonNode.DeepEquals(pair.First.Value, (JsonNode?)pair.Second.Value));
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
        private static async Task ValidateCanonicalArtifactsAsync(string archivePath, JsonObject published, string target, string id,
            IReadOnlyList<string> files, CancellationToken cancellationToken) {
            // Match the canonical inventory and publication declaration with the published descriptor.
            using var archive = ZipFile.OpenRead(archivePath);
            var descriptorEntry = archive.GetEntry(ModuleIndexFileNames.Json) ??
                throw new InvalidOperationException($"Existing immutable package has an incomplete canonical archive: {target}");
            JsonObject canonical;
            try {
                canonical = JsonNode.Parse(await ReadArchiveTextAsync(descriptorEntry, cancellationToken)) as JsonObject ??
                    throw new JsonException("Canonical descriptor root must be an object.");
            } catch (JsonException exception) {
                throw new InvalidOperationException($"Existing immutable package has an invalid canonical descriptor: {target}", exception);
            }
            if (ModuleIndex.ValidateDefinition(canonical, archivePath) != id || canonical["hash"]?.GetValue<string>() != "" || canonical.ContainsKey("builtAt") ||
                canonical["files"] is not JsonArray canonicalFiles) {
                throw new InvalidOperationException($"Existing immutable package has an invalid canonical descriptor: {target}");
            }
            // Remove differences specific to external publication before comparing the descriptors.
            var normalized = published.DeepClone().AsObject();
            normalized["hash"] = "";
            normalized.Remove("builtAt");
            if (!JsonNode.DeepEquals(canonical, normalized)) {
                throw new InvalidOperationException($"Existing immutable package module index does not match its canonical ZIP descriptor: {target}");
            }
            // Reject undeclared Bootstrap archives and reserved directory prefixes inside the canonical ZIP.
            var expected = files.ToHashSet(StringComparer.Ordinal);
            if (archive.Entries.Any(entry => PackagePublication.IsBootstrapArchiveName(entry.FullName.Split('/')[0]) && !expected.Contains(entry.FullName)) ||
                canonicalFiles.OfType<JsonObject>().Any(file => file["path"]?.GetValue<string>() is { } path && path.StartsWith('/') &&
                    PackagePublication.IsBootstrapArchiveName(path[1..].Split('/')[0]) && !expected.Contains(path[1..]))) {
                throw new InvalidOperationException($"Existing immutable package contains an unexpected Bootstrap archive: {target}");
            }
            if (files.Count == 0) return;

            // Compare complete streams and reject ambiguous or missing ZIP entries.
            var entries = archive.Entries.Where(entry => expected.Contains(entry.FullName)).ToLookup(entry => entry.FullName, StringComparer.Ordinal);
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
            await using var stream = new FileStream(archivePath, FileMode.CreateNew, FileAccess.Write);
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
                    if (prefix.Length == 0) PackagePublication.ValidateSourceArchiveName(entry.FullName);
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
