using DProjects.Fs.Http;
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
            // Validate middleware roots first. Include endpoint storage when checking authorized mounts for aliases.
            var configuration = services.GetService<ServerConfigurationContext>();
            var hasProtectedMounts = middlewares.Any(middleware => middleware.Authorization != null) || endpoints.Any(endpoint => endpoint.Authorization != null);
            if (!hasProtectedMounts && configuration == null) return;
            var environment = services.GetRequiredService<IHostEnvironment>();
            var baseDirectory = configuration?.DirectoryPath ?? environment.ContentRootPath;
            var mounts = middlewares.Select(middleware => (middleware.Options, middleware.Authorization));
            if (hasProtectedMounts) mounts = mounts.Concat(endpoints.Select(endpoint => (endpoint.Options, endpoint.Authorization)));

            var roots = new List<(string Directory, string? Policy)>();
            foreach (var (options, authorization) in mounts) {
                var filesystem = options is FilesystemHttpMiddleware.Options;
                if (!hasProtectedMounts && !filesystem) continue;

                // Compare both the selected and resolved locations to keep private configuration out of hosted filesystems.
                string physicalPath;
                try {
                    var directory = GetDirectory(options, environment.IsDevelopment());
                    if (directory == null) continue;
                    var absolutePath = PhysicalPaths.ResolvePhysicalDirectory(directory, baseDirectory);
                    physicalPath = PhysicalPaths.ResolveLinks(new DirectoryInfo(absolutePath));
                    if (filesystem && configuration != null && (PhysicalPaths.IsInside(configuration.SelectedPath, absolutePath) ||
                        PhysicalPaths.IsInside(configuration.FilePath, physicalPath))) {
                        throw new ServerConfigurationException("A hosted filesystem must not contain the private server configuration file.");
                    }
                } catch (Exception exception) when (exception is IOException or ArgumentException or UnauthorizedAccessException or NotSupportedException) {
                    throw new ServerConfigurationException("Could not validate a middleware resource directory.");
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
                FilesystemHttpMiddleware.Options filesystem when filesystem.FilesystemUrl?.StartsWith("file:", StringComparison.OrdinalIgnoreCase) == true &&
                    Uri.TryCreate(filesystem.FilesystemUrl, UriKind.Absolute, out var uri) && uri.IsFile =>
                    Path.Combine(uri.LocalPath, filesystem.FilesystemPath?.TrimStart('/', '\\') ?? ""),
                _ => null
            };
        }
    }
}
