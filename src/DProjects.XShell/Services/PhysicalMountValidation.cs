using DProjects.Fs.Http;
using DProjects.Utils;
using DProjects.XShell.Configuration;
using DProjects.XShell.Endpoints;
using DProjects.XShell.Middlewares;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;

namespace DProjects.XShell.Services {

    // Checks physical mounts for private storage exposure and consistent authorization for shared files.
    internal static class PhysicalMountValidation {

        // methods
        internal static void Validate(IServiceProvider services, MiddlewareRegistration[] middlewares, EndpointRegistration[] endpoints) {
            // Check both kinds of mount for physical aliases and always check hosted filesystems for private configuration.
            var configuration = services.GetService<ServerConfigurationContext>();
            var hasProtectedMounts = middlewares.Any(middleware => middleware.Authorization != null) || endpoints.Any(endpoint => endpoint.Authorization != null);
            var tempOptions = endpoints.Select(endpoint => endpoint.Options).OfType<TempEndpoint.Options>().ToArray();
            if (tempOptions.Length != tempOptions.Select(options => options.Name).Distinct(StringComparer.Ordinal).Count())
                throw new ServerConfigurationException("Duplicate Temp provider publication name.");
            if (!hasProtectedMounts && configuration == null && tempOptions.Length == 0) return;
            var environment = services.GetRequiredService<IHostEnvironment>();
            var baseDirectory = configuration?.DirectoryPath ?? environment.ContentRootPath;
            var mounts = middlewares.Select(middleware => (middleware.Options, middleware.Authorization))
                .Concat(endpoints.Select(endpoint => (endpoint.Options, endpoint.Authorization)));

            var roots = new List<(string Directory, string? Policy, bool Temp)>();
            foreach (var (options, authorization) in mounts) {
                var filesystem = options is FilesystemHttpEndpoint.Options;
                var temp = options is TempEndpoint.Options;
                if (!hasProtectedMounts && !filesystem && tempOptions.Length == 0) continue;

                // Compare both the selected and resolved locations to keep private configuration out of hosted filesystems.
                try {
                    foreach (var directory in GetDirectories(options, environment.IsDevelopment(), tempOptions.Length != 0)) {
                        var absolutePath = PhysicalPaths.ResolvePhysicalDirectory(directory, baseDirectory);
                        var physicalPath = PhysicalPaths.ResolveLinks(File.Exists(absolutePath) ? new FileInfo(absolutePath) : new DirectoryInfo(absolutePath));
                        if (filesystem && configuration != null && (PhysicalPaths.IsInside(configuration.SelectedPath, absolutePath) ||
                            PhysicalPaths.IsInside(configuration.FilePath, physicalPath))) {
                            throw new ServerConfigurationException("A hosted filesystem must not contain the private server configuration file.");
                        }
                        foreach (var root in roots) ValidateOverlap((physicalPath, authorization, temp), root, hasProtectedMounts);
                        roots.Add((physicalPath, authorization, temp));
                    }
                } catch (Exception exception) when (exception is IOException or ArgumentException or UnauthorizedAccessException or NotSupportedException) {
                    throw new ServerConfigurationException("Could not validate a middleware resource directory or endpoint storage.");
                }
            }
        }

        // methods private
        private static void ValidateOverlap((string Directory, string? Policy, bool Temp) mount,
            (string Directory, string? Policy, bool Temp) other, bool hasProtectedMounts) {
            // Compare resolved roots before activation, even for an unprotected host.
            if (mount.Temp && other.Temp && Overlaps(mount.Directory, other.Directory))
                throw new ServerConfigurationException("Temp endpoint storage directories must be separate and non-overlapping.");
            if (hasProtectedMounts && Overlaps(mount.Directory, other.Directory) &&
                !string.Equals(mount.Policy, other.Policy, StringComparison.OrdinalIgnoreCase)) {
                throw new ServerConfigurationException("Overlapping middleware resource directories and endpoint storage must use the same authorization policy.");
            }
            if (mount.Temp != other.Temp) {
                var privateUploads = Path.Combine(mount.Temp ? mount.Directory : other.Directory, TempEndpoint.UploadDirectoryName);
                var published = mount.Temp ? other.Directory : mount.Directory;
                if (Overlaps(privateUploads, published))
                    throw new ServerConfigurationException("A resource mount must not expose private Temp upload storage.");
            }
        }
        private static bool Overlaps(string first, string second) {
            // Treat a shared root and an ancestor mount as overlapping.
            return PhysicalPaths.IsInside(first, second) || PhysicalPaths.IsInside(second, first);
        }
        private static IEnumerable<string> GetDirectories(object? options, bool development, bool hasTemp) {
            // Match the directory sources used when activating the built-in handlers.
            if (hasTemp && options is FilesystemHttpEndpoint.Options filesystem && Uri.TryCreate(filesystem.FilesystemUrl, UriKind.Absolute, out var url)) {
                if (url.Scheme == "os") return GetOsDirectories(filesystem.FilesystemPath);
                if (url.Scheme == "os-folder" && Enum.TryParse<Environment.SpecialFolder>(url.Host, true, out var folder)) {
                    var root = Path.GetFullPath(Path.Combine(Environment.GetFolderPath(folder), UrlUtils.UrlDecode(url.AbsolutePath).TrimStart('/')));
                    return [GetFilesystemSubtree(root, filesystem.FilesystemPath)];
                }
            }
            var directory = options switch {
                StaticFilesMiddleware.Options storage => storage.Directory,
                DevRepositoryMiddleware.Options storage => storage.Directory,
                TempEndpoint.Options storage => storage.Directory,
                AppMiddleware.Options => Path.Combine(AppMiddleware.GetResourcePath(development), "bootstrap"),
                FilesystemHttpEndpoint.Options file when file.FilesystemUrl.StartsWith("file:", StringComparison.OrdinalIgnoreCase) &&
                    Uri.TryCreate(file.FilesystemUrl, UriKind.Absolute, out var uri) && uri.IsFile =>
                    GetFilesystemDirectory(file, uri),
                _ => null
            };
            return directory == null ? [] : [directory];
        }
        private static IEnumerable<string> GetOsDirectories(string filesystemPath) {
            // The Windows OS provider mounts each physical drive below its drive letter.
            if (!OperatingSystem.IsWindows()) return [GetFilesystemSubtree("/", filesystemPath)];
            var parts = PathUtils.NormalizeStrict(filesystemPath).TrimStart('/').Split('/', 2);
            var drives = DriveInfo.GetDrives().Select(drive => drive.RootDirectory.FullName);
            if (parts[0].Length == 0) return drives;
            return drives.Where(drive => parts[0].Equals(drive[..1], StringComparison.OrdinalIgnoreCase))
                .Select(drive => GetFilesystemSubtree(drive, parts.Length == 1 ? "/" : "/" + parts[1]));
        }
        private static string GetFilesystemDirectory(FilesystemHttpEndpoint.Options options, Uri uri) {
            // Resolve the local provider's URL formats, including Windows drive aliases and UNC paths.
            var root = UrlUtils.UrlDecode(uri.AbsolutePath);
            if (uri.Host.Length != 0) {
                root = $"\\\\{uri.Host}{root.Replace('/', '\\')}";
            } else if (OperatingSystem.IsWindows()) {
                if (root.StartsWith('/')) root = root[1..];
                if (root.Length == 1) root += ":/";
                else if (root.Length > 1 && root[1] == '/') root = root.Insert(1, ":");
                if (!Path.IsPathRooted(root)) root = Path.Combine(Directory.GetCurrentDirectory(), root);
            }
            root = Path.GetFullPath(new DirectoryInfo(root).FullName.Replace('\\', Path.DirectorySeparatorChar));
            return GetFilesystemSubtree(root, options.FilesystemPath);
        }
        private static string GetFilesystemSubtree(string root, string filesystemPath) {
            // Reject a native path that would escape the provider root when selecting the exposed subtree.
            var relativePath = PathUtils.NormalizeStrict(filesystemPath).TrimStart('/');
            var directory = Path.GetFullPath(Path.Combine(root, relativePath));
            if (!PhysicalPaths.IsInside(directory, root)) throw new ArgumentException("The configured filesystem path escapes its provider root.");
            return directory;
        }
    }
}
