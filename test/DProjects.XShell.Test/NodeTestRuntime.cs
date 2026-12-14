using System.ComponentModel;
using System.Diagnostics;
using System.Text;

namespace DProjects.XShell.Test {

    // Starts the configured Node.js executable for client-runtime and compiler conformance tests.
    internal static class NodeTestRuntime {

        // methods
        public static Process Start(string modulePath, string[]? arguments = null, bool redirectInput = false,
            IReadOnlyDictionary<string, string>? environment = null) {
            // Use the CI-selected executable when supplied and resolve Node from PATH for local runs.
            var configuredExecutable = Environment.GetEnvironmentVariable("XSHELL_NODE_EXE");
            var executable = string.IsNullOrWhiteSpace(configuredExecutable) ? "node" : configuredExecutable;
            var startInfo = new ProcessStartInfo(executable) {
                RedirectStandardInput = redirectInput,
                RedirectStandardOutput = true,
                RedirectStandardError = true,
                StandardOutputEncoding = Encoding.UTF8,
                StandardErrorEncoding = Encoding.UTF8,
                UseShellExecute = false
            };
            startInfo.ArgumentList.Add(modulePath);
            foreach (var argument in arguments ?? []) startInfo.ArgumentList.Add(argument);
            if (environment != null) {
                foreach (var (name, value) in environment) startInfo.Environment[name] = value;
            }
            try {
                return Process.Start(startInfo) ?? throw new InvalidOperationException($"Node.js process '{executable}' did not start.");
            } catch (Win32Exception exception) {
                throw new InvalidOperationException(
                    $"Unable to start Node.js using '{executable}'. Install Node.js 24.5 or later and add it to PATH, or set XSHELL_NODE_EXE.",
                    exception);
            }
        }
    }
}
