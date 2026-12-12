using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;

using DProjects.Commands;

namespace DProjects.XShell {

    // Builds the host used for command discovery and dispatches the requested XShell command.
    public static class Program {

        // methods
        public static async Task<int> Main(string[] args) {
            // Leave server arguments to the command parser instead of importing them into host settings.
            var builder = Host.CreateApplicationBuilder();

            // Make the commands defined by XShell available to the host's command manager.
            builder.Services.AddCommandsManager(cfg => {
                cfg.AddCommandsFromAssembly(DProjects.XShell.Assembly.Instance);
            });

            var app = builder.Build();
            var commandManager = app.Services.GetRequiredService<CommandsManager>();
            int result = await commandManager.ExecuteAsync(args, CancellationToken.None);
            return result;
        }
    }
}
