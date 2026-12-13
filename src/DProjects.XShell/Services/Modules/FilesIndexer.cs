using System.Security.Cryptography;

namespace DProjects.XShell.Services.Modules {

    internal sealed record FileIndexItem(string Path, long Size, string Hash);

    // Builds the file inventory used by module descriptors and packages.
    internal sealed class FilesIndexer {

        // methods
        public Task<IReadOnlyList<FileIndexItem>> CreateAsync(string path) {
            // Build the file inventory from logical paths and content hashes.
            return CreateAsync(path, CancellationToken.None);
        }
        public Task<IReadOnlyList<FileIndexItem>> CreateAsync(string path, CancellationToken cancellationToken) {
            // Build the file inventory from logical paths and content hashes.
            return CreateAsync(path, cancellationToken, null);
        }
        public async Task<IReadOnlyList<FileIndexItem>> CreateAsync(string path, CancellationToken cancellationToken,
            IReadOnlySet<string>? excludedPaths, bool skipLinks = false) {
            // Index eligible files by logical path, byte length, and content hash.
            var files = new List<FileIndexItem>();
            var entries = skipLinks
                ? Directory.EnumerateFiles(path, "*", new EnumerationOptions { RecurseSubdirectories = true, AttributesToSkip = FileAttributes.ReparsePoint })
                : Directory.EnumerateFiles(path, "*", SearchOption.AllDirectories);
            foreach (var file in entries) {
                cancellationToken.ThrowIfCancellationRequested();
                var relativePath = "/" + Path.GetRelativePath(path, file).Replace('\\', '/');
                if ((excludedPaths?.Contains(relativePath) ?? false) || IsDescriptor(relativePath)) {
                    continue;
                }
                files.Add(await ReadFileAsync(file, relativePath, cancellationToken));
            }
            // Use ordinal path order so identical trees produce identical inventories.
            files.Sort((a, b) => StringComparer.Ordinal.Compare(a.Path, b.Path));
            return files;
        }

        internal static async Task<FileIndexItem> ReadFileAsync(string physicalPath, string logicalPath, CancellationToken cancellationToken) {
            // Hash the byte stream and record the length read from the same file.
            await using var stream = File.OpenRead(physicalPath);
            var hash = await SHA256.HashDataAsync(stream, cancellationToken);
            return new FileIndexItem(logicalPath, stream.Position, Convert.ToHexStringLower(hash));
        }

        // methods private
        private static bool IsDescriptor(string path) {
            // Identify descriptors that belong to the owning directory's metadata.
            return path.Equals("/" + ModuleIndexFileNames.Json, StringComparison.OrdinalIgnoreCase) ||
                path.Equals("/" + ModuleIndexFileNames.Jsonc, StringComparison.OrdinalIgnoreCase);
        }
    }
}
