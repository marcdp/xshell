using DProjects.Factories;
using DProjects.Fs;
using DProjects.Fs.Http;
using DProjects.XShell.Configuration;

namespace DProjects.XShell.Endpoints {

    // Exposes the filesystem HTTP protocol through XShell endpoint hosting.
    [OpenApiMetadata("Filesystem API", "1.0.0", Description = "Provides HTTP access to filesystem operations.")]
    public sealed class FilesystemEndpoint : FilesystemHttpEndpoint, IEndpoint {

        // inner classes
        public new sealed class Options : FilesystemHttpEndpoint.Options {
        }

        // ctor
        public FilesystemEndpoint(IFactoryByUrl<IFilesystem> factory, Options options) : base(factory,
            options != null && string.IsNullOrWhiteSpace(options.FilesystemUrl)
                ? throw new ServerConfigurationException("options.filesystemUrl is required and must be a nonempty string.") : options!) {
        }
    }
}
