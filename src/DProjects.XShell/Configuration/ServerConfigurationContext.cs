using System.Text.RegularExpressions;

namespace DProjects.XShell.Configuration {

    public sealed class ServerConfigurationContext {

        // props
        public string DirectoryPath { get; }
        internal string SelectedPath { get; }
        internal string FilePath { get; }

        // ctor
        internal ServerConfigurationContext(string path, string resolvedPath) {
            DirectoryPath = Path.GetDirectoryName(path)!;
            SelectedPath = path;
            FilePath = resolvedPath;
        }

        // methods
        internal static string ResolvePhysicalDirectory(string directory, string baseDirectory) {
            // Resolve physical paths only and keep provider URLs out of this option.
            ArgumentException.ThrowIfNullOrWhiteSpace(directory);
            var drivePath = OperatingSystem.IsWindows() && directory.Length > 2 && directory[1] == ':' && (directory[2] == '/' || directory[2] == '\\');
            if (directory.Contains("://", StringComparison.Ordinal) || (!drivePath && Regex.IsMatch(directory, @"\A[a-zA-Z][a-zA-Z0-9+.-]*:"))) {
                throw new ArgumentException("Expected a physical directory.", nameof(directory));
            }
            var absolute = Path.GetFullPath(directory, baseDirectory);
            if (absolute[Path.GetPathRoot(absolute)!.Length..].Split(Path.DirectorySeparatorChar)
                .Any(part => part.IndexOfAny(Path.GetInvalidFileNameChars()) >= 0)) throw new ArgumentException("Invalid physical directory.", nameof(directory));
            return absolute;
        }

        internal static bool IsInside(string path, string root) {
            var comparison = OperatingSystem.IsWindows() ? StringComparison.OrdinalIgnoreCase : StringComparison.Ordinal;
            root = Path.GetFullPath(root).TrimEnd(Path.DirectorySeparatorChar) + Path.DirectorySeparatorChar;
            path = Path.GetFullPath(path).TrimEnd(Path.DirectorySeparatorChar) + Path.DirectorySeparatorChar;
            return path.StartsWith(root, comparison);
        }

        internal static string ResolveLinks(FileSystemInfo item) {
            // Resolve parent links as well as a link at the selected path.
            var parent = item is DirectoryInfo directory ? directory.Parent : ((FileInfo)item).Directory;
            if (parent == null) return item.FullName;
            if (item.Exists && item.LinkTarget != null && item.ResolveLinkTarget(true) is FileSystemInfo target) return ResolveLinks(target);
            return Path.Combine(ResolveLinks(parent), item.Name);
        }
    }
}
