using DProjects.Commands;
using DProjects.Commands.Attributes;
using DProjects.Factories;
using DProjects.Fs;
using DProjects.XShell.Services;
using Microsoft.AspNetCore.Builder;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;

namespace DProjects.XShell.Commands {

    [Description("Launch a web server from a JSONC configuration file")]
    [Synopsis("server --config <file>", "A single JSONC configuration file is required")]
    [Example("xshell server --config server.jsonc", "Launch the configured application")]
    public class Server() : ICommand {

        // props
        [Raw("Server arguments", "", true)]
        public string[] Arguments { get; init; } = [];

        // methods
        public async Task<int> ExecuteAsync(CancellationToken cancellationToken) {
            // Require one file and reject legacy flags without printing their values.
            if (Arguments.Length != 2 || Arguments[0] != "--config" || Arguments[1].StartsWith("--", StringComparison.Ordinal)) {
                await Console.Error.WriteLineAsync("server: specify --config <file> exactly once. Use 'xshell server --help' for usage.");
                return Errors.ERROR_INVALID_ARGUMENTS;
            }

            try {
                // validate the private configuration before creating the web host
                var config = await ServerConfigurationLoader.LoadAsync(Arguments[1], cancellationToken);

                // register the dependencies used by XShell middleware
                var builder = WebApplication.CreateBuilder();
                builder.Services.AddAuthorization();
                builder.Services.AddFactoryByUrl<IFilesystem>(options => {
                    options.AddFactoriesFromAssembly<DProjects.Fs.Assembly>();
                });

                // build and run the configured host
                await using var app = builder.Build();
                app.UseXShell(config);
                await app.RunAsync(cancellationToken);
                return 0;
            } catch (ServerConfigurationException exception) {
                await Console.Error.WriteLineAsync($"server: {exception.Message}");
                return Errors.ERROR_INVALID_ARGUMENTS;
            }
        }
    }
}
