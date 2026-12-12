using System.Text.RegularExpressions;

namespace DProjects.XShell.Services {

    internal static partial class PhysicalPaths {

        // methods
        internal static string ResolvePhysicalDirectory(string directory, string baseDirectory) {
            // Resolve physical paths only and keep provider URLs out of this option.
            ArgumentException.ThrowIfNullOrWhiteSpace(directory);
            if (directory.Contains("://", StringComparison.Ordinal) || HasUriScheme(directory)) {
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

        internal static bool HasUriScheme(string path) {
            // Recognize rooted Windows drive paths before treating a prefix as a scheme.
            var drivePath = OperatingSystem.IsWindows() && path.Length > 2 && path[1] == ':' && (path[2] == '/' || path[2] == '\\');
            return !drivePath && Scheme().IsMatch(path);
        }

        // methods (private)
        [GeneratedRegex(@"\A[a-zA-Z][a-zA-Z0-9+.-]*:")]
        private static partial Regex Scheme();
    }
}
