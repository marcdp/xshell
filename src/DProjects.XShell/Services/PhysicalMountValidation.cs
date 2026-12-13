using DProjects.Fs.Http;
using DProjects.Utils;
using DProjects.XShell.Configuration;
using DProjects.XShell.Endpoints;
using DProjects.XShell.Middlewares;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;

namespace DProjects.XShell.Services {

    // Checks that physical mounts protect private configuration and enforce consistent authorization for shared files.
    internal static class PhysicalMountValidation {

        // methods
        internal static void Validate(IServiceProvider services, MiddlewareRegistration[] middlewares, EndpointRegistration[] endpoints) {
            // Check both kinds of mount for physical aliases and always check hosted filesystems for private configuration.
            var configuration = services.GetService<ServerConfigurationContext>();
            var hasProtectedMounts = middlewares.Any(middleware => middleware.Authorization != null) || endpoints.Any(endpoint => endpoint.Authorization != null);
            if (!hasProtectedMounts && configuration == null) return;
            var environment = services.GetRequiredService<IHostEnvironment>();
            var baseDirectory = configuration?.DirectoryPath ?? environment.ContentRootPath;
            var mounts = middlewares.Select(middleware => (middleware.Options, middleware.Authorization))
                .Concat(endpoints.Select(endpoint => (endpoint.Options, endpoint.Authorization)));

            var roots = new List<(string Directory, string? Policy)>();
            foreach (var (options, authorization) in mounts) {
                var filesystem = options is FilesystemHttpEndpoint.Options;
                if (!hasProtectedMounts && !filesystem) continue;

                // Compare both the selected and resolved locations to keep private configuration out of hosted filesystems.
                string physicalPath;
                try {
                    var directory = GetDirectory(options, environment.IsDevelopment());
                    if (directory == null) continue;
                    var absolutePath = PhysicalPaths.ResolvePhysicalDirectory(directory, baseDirectory);
                    physicalPath = PhysicalPaths.ResolveLinks(File.Exists(absolutePath) ? new FileInfo(absolutePath) : new DirectoryInfo(absolutePath));
                    if (filesystem && configuration != null && (PhysicalPaths.IsInside(configuration.SelectedPath, absolutePath) ||
                        PhysicalPaths.IsInside(configuration.FilePath, physicalPath))) {
                        throw new ServerConfigurationException("A hosted filesystem must not contain the private server configuration file.");
                    }
                } catch (Exception exception) when (exception is IOException or ArgumentException or UnauthorizedAccessException or NotSupportedException) {
                    throw new ServerConfigurationException("Could not validate a middleware resource directory or endpoint storage.");
                }

                // Require a consistent policy for any two roots that cover the same physical files.
                if (hasProtectedMounts && roots.Any(root => !string.Equals(root.Policy, authorization, StringComparison.OrdinalIgnoreCase) &&
                    (PhysicalPaths.IsInside(physicalPath, root.Directory) || PhysicalPaths.IsInside(root.Directory, physicalPath)))) {
                    throw new ServerConfigurationException("Overlapping middleware resource directories and endpoint storage must use the same authorization policy.");
                }
                roots.Add((physicalPath, authorization));
            }
        }

        // methods private
        private static string? GetDirectory(object? options, bool development) {
            // Match the directory sources used when activating the built-in handlers.
            return options switch {
                StaticFilesMiddleware.Options storage => storage.Directory,
                DevRepositoryMiddleware.Options storage => storage.Directory,
                TempEndpoint.Options storage => storage.Directory,
                AppMiddleware.Options => Path.Combine(AppMiddleware.GetResourcePath(development), "bootstrap"),
                FilesystemHttpEndpoint.Options filesystem when filesystem.FilesystemUrl.StartsWith("file:", StringComparison.OrdinalIgnoreCase) &&
                    Uri.TryCreate(filesystem.FilesystemUrl, UriKind.Absolute, out var uri) && uri.IsFile =>
                    GetFilesystemDirectory(filesystem, uri),
                _ => null
            };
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

            // Reject a native path that would escape the provider root when selecting the exposed subtree.
            var relativePath = PathUtils.NormalizeStrict(options.FilesystemPath).TrimStart('/');
            var directory = Path.GetFullPath(Path.Combine(root, relativePath));
            if (!PhysicalPaths.IsInside(directory, root)) throw new ArgumentException("The configured filesystem path escapes its provider root.");
            return directory;
        }
    }
}
