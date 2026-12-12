using DProjects.Commands;
using DProjects.Commands.Attributes;
using DProjects.Factories;
using DProjects.Fs;
using DProjects.XShell.Configuration;
using Microsoft.AspNetCore.Builder;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;

namespace DProjects.XShell.Commands {

    // Starts the XShell web host using the selected private server configuration.
    [Description("Launch a web server from a JSONC configuration file")]
    [Synopsis("xshell server --config <file>", "A single JSONC configuration file is required")]
    [Example("xshell server --config config/server.demo.jsonc", "Launch the configured application")]
    public class Server(IEnvironment environment) : ICommand {

        // props
        [Flag('c', "Config file", null)]
        public string Config { get; init; } = default!;

        // methods
        public async Task<int> ExecuteAsync(CancellationToken cancellationToken) {
            // Run the command with the selected configuration and cancellation token.
            try {
                // validate the private configuration before creating the web host
                var (config, configurationContext) = await ServerConfigurationLoader.LoadAsync(Config, cancellationToken);

                // register the dependencies used by XShell middleware
                var builder = WebApplication.CreateBuilder(new WebApplicationOptions {
                    EnvironmentName = string.IsNullOrEmpty(config.Server.Environment) ? null : config.Server.Environment
                });
                builder.AddXShell(config);
                builder.Services.AddSingleton(configurationContext);
                builder.Services.AddAuthorization();
                builder.Services.AddFactoryByUrl<IFilesystem>(options => {
                    // The fs: wrapper needs a host-provided base filesystem, which the CLI does not register.
                    foreach (var factory in typeof(DProjects.Fs.Assembly).Assembly.GetTypes().Where(type =>
                        type != typeof(FilesystemFsFactory) && typeof(IFactoryByUrl<IFilesystem>).IsAssignableFrom(type))) {
                        options.AddFactory(factory);
                    }
                });

                // build and run the configured host
                await using var app = builder.Build();
                app.UseXShell();
                await app.RunAsync(cancellationToken);
                return 0;
            } catch (ServerConfigurationException exception) {
                await environment.Err.WriteLineAsync(exception.Message);
                return Errors.ERROR_INVALID_ARGUMENTS;
            }
        }
    }
}
