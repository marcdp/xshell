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
    [Synopsis("xshell server --config <file>", "A single JSONC configuration file is required")]
    [Example("xshell server --config ../configs/server.demo.json", "Launch the configured application")]
    public class Server(IEnvironment environment) : ICommand {

        // props
        [Flag('c', "Config file", null)]
        public string Config { get; init; } = default!;

        // methods
        public async Task<int> ExecuteAsync(CancellationToken cancellationToken) {
            try {
                // validate the private configuration before creating the web host
                var (config, configurationContext) = await ServerConfigurationLoader.LoadAsync(Config, cancellationToken);
                var middlewares = MiddlewareRegistration.Prepare(config.Middlewares);

                // register the dependencies used by XShell middleware
                var builder = WebApplication.CreateBuilder();
                builder.Services.AddSingleton(configurationContext);
                builder.Services.AddAuthorization();
                builder.Services.AddFactoryByUrl<IFilesystem>(options => {
                    options.AddFactoriesFromAssembly<DProjects.Fs.Assembly>();
                });

                // build and run the configured host
                await using var app = builder.Build();
                app.UseXShell(config, middlewares);
                await app.RunAsync(cancellationToken);

                // return
                return 0;
            } catch (ServerConfigurationException exception) {
                // error
                await environment.Err.WriteLineAsync(exception.Message);
                // return
                return Errors.ERROR_INVALID_ARGUMENTS;
            }
        }
    }
}
