namespace DProjects.XShell.Services {

    // Validates logical request paths used as bases or mount prefixes.
    internal static class RequestPaths {

        // methods
        internal static bool IsRequestBasePath(string? path, bool allowEmpty, bool allowTrailingSlash = false) {
            // Validate the path syntax accepted for request mounting.
            if (path == "" && allowEmpty) return true;
            return !string.IsNullOrEmpty(path) && path.StartsWith('/') && !path.StartsWith("//", StringComparison.Ordinal) && (allowTrailingSlash || !path.EndsWith('/')) &&
                path.IndexOfAny(['?', '#', '\\']) < 0 && !path.Any(char.IsWhiteSpace);
        }
        internal static bool IsMountPath(string? path) {
            // Require a rooted mount path without empty or relative segments.
            return path == "/" ||
                (IsRequestBasePath(path, true) && !path!.Split('/').Skip(1).Any(segment => segment is "" or "." or ".."));
        }
    }
}
