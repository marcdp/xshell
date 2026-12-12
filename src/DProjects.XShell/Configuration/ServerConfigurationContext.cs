namespace DProjects.XShell.Configuration {

    public sealed class ServerConfigurationContext {

        // ctor
        internal ServerConfigurationContext(string path, string resolvedPath) {
            DirectoryPath = Path.GetDirectoryName(path)!;
            SelectedPath = path;
            FilePath = resolvedPath;
        }

        // props
        public string DirectoryPath { get; }
        internal string SelectedPath { get; }
        internal string FilePath { get; }
    }
}
