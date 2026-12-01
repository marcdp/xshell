namespace DProjects.XShell {

    public sealed class ServerConfigurationContext {

        // props
        public string DirectoryPath { get; }
        internal string FilePath { get; }

        // ctor
        internal ServerConfigurationContext(string path, string resolvedPath) {
            DirectoryPath = Path.GetDirectoryName(path)!;
            FilePath = resolvedPath;
        }

        // methods
        internal static string ResolveLinks(FileSystemInfo item) {
            // Resolve parent links as well as a link at the selected path.
            var parent = item is DirectoryInfo directory ? directory.Parent : ((FileInfo)item).Directory;
            if (parent == null) return item.FullName;
            if (item.Exists && item.LinkTarget != null && item.ResolveLinkTarget(true) is FileSystemInfo target) return ResolveLinks(target);
            return Path.Combine(ResolveLinks(parent), item.Name);
        }
    }
}
