using System.Text.RegularExpressions;

namespace DProjects.XShell.Services {

    // Resolves configured filesystem paths and checks directory boundaries and links.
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
            // Check containment using directory boundaries rather than a path prefix alone.
            return Contains(path, root, includeRoot: true);
        }
        internal static bool IsStrictlyInside(string path, string root) {
            // Require a descendant path and exclude the root itself.
            return Contains(path, root, includeRoot: false);
        }
        internal static string ResolveLinks(FileSystemInfo item) {
            // Resolve parent links as well as a link at the selected path.
            var parent = item is DirectoryInfo directory ? directory.Parent : ((FileInfo)item).Directory;
            if (parent == null) return item.FullName;
            if (item.LinkTarget != null && item.ResolveLinkTarget(true) is FileSystemInfo target) return ResolveLinks(target);
            return Path.Combine(ResolveLinks(parent), item.Name);
        }
        internal static bool HasRedirectedPath(DirectoryInfo directory) {
            // Check ancestors from the filesystem root before inspecting a child path.
            return (directory.Parent is DirectoryInfo parent && HasRedirectedPath(parent)) ||
                (File.GetAttributes(directory.FullName) & FileAttributes.ReparsePoint) != 0;
        }
        internal static bool HasUriScheme(string path) {
            // Recognize rooted Windows drive paths before treating a prefix as a scheme.
            var drivePath = OperatingSystem.IsWindows() && path.Length > 2 && path[1] == ':' && (path[2] == '/' || path[2] == '\\');
            return !drivePath && Scheme().IsMatch(path);
        }

        // methods private
        private static bool Contains(string path, string root, bool includeRoot) {
            // Compare whole directory segments and treat trailing separators as equivalent.
            var comparison = OperatingSystem.IsWindows() ? StringComparison.OrdinalIgnoreCase : StringComparison.Ordinal;
            root = Path.GetFullPath(root).TrimEnd(Path.DirectorySeparatorChar) + Path.DirectorySeparatorChar;
            path = Path.GetFullPath(path).TrimEnd(Path.DirectorySeparatorChar) + Path.DirectorySeparatorChar;
            return (includeRoot || path.Length > root.Length) && path.StartsWith(root, comparison);
        }
        [GeneratedRegex(@"\A[a-zA-Z][a-zA-Z0-9+.-]*:")]
        private static partial Regex Scheme();
    }
}
