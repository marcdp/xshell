namespace DProjects.XShell.Services {

    internal static class RequestPaths {

        // methods
        internal static bool IsRequestBasePath(string? path, bool allowEmpty, bool allowTrailingSlash = false) {
            if (path == "" && allowEmpty) return true;
            return !string.IsNullOrEmpty(path) && path.StartsWith('/') && !path.StartsWith("//", StringComparison.Ordinal) && (allowTrailingSlash || !path.EndsWith('/')) &&
                path.IndexOfAny(['?', '#', '\\']) < 0 && !path.Any(char.IsWhiteSpace);
        }

        internal static bool IsMountPath(string? path) => path == "/" ||
            (IsRequestBasePath(path, true) && !path!.Split('/').Skip(1).Any(segment => segment is "" or "." or ".."));
    }
}
