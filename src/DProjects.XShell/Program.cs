using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;

using DProjects.Commands;

namespace DProjects.XShell {

    public static class Program {

        // methods
        public static async Task<int> Main(string[] args) {
             
            // Leave server arguments to the command parser instead of importing them into host settings.
            var builder = Host.CreateApplicationBuilder(args.FirstOrDefault() == "server" ? [] : args);

            // commands manager
            builder.Services.AddCommandsManager(cfg => {
                // add commands
                cfg.AddCommandsFromAssembly(DProjects.XShell.Assembly.Instance);
            });

            // build application host
            var app = builder.Build();

            // execute requested command
            var commandManager = app.Services.GetRequiredService<CommandsManager>();
            int result = await commandManager.ExecuteAsync(args, CancellationToken.None);

            // return command exit code
            return result;

        }
    }
}
