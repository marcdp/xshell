using DProjects.XShell.Configuration;
using Microsoft.AspNetCore.Http;
using Microsoft.Extensions.Hosting;

namespace DProjects.XShell.Middlewares {

    public sealed class StaticFilesMiddleware {

        // inner classes
        public sealed class Options {

            // props
            public string Directory { get; init; } = "";
        }

        // fields
        private readonly PhysicalFilePipeline mFiles;
        private readonly Func<HttpContext, PathString, Task> mPipeline;

        // ctor
        public StaticFilesMiddleware(RequestDelegate next, IServiceProvider services, Options options, IHostEnvironment environment,
            IHostApplicationLifetime lifetime, ServerConfigurationContext? configuration = null) {
            // Build the native static file pipeline for this directory.
            mFiles = new PhysicalFilePipeline(options.Directory, environment, configuration);
            mPipeline = mFiles.Build(services, next, lifetime);
        }

        // methods
        public Task InvokeAsync(HttpContext context) {
            // Keep the host-provided path local to the configured mount.
            var path = context.Request.Path;
            return mFiles.CheckPath(context, path) ? mPipeline(context, path) : Task.CompletedTask;
        }
    }
}
