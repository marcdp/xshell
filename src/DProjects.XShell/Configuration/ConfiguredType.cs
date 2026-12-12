using System.Reflection;

namespace DProjects.XShell.Configuration {

    internal static class ConfiguredType {

        internal static Type? Resolve(string reference) {
            // Resolve names through the runtime loader and keep file paths and URLs out of configuration.
            if (reference.IndexOfAny(['/', '\\', ':']) >= 0) return null;
            try {
                return Type.GetType(reference, assemblyResolver: null,
                    (assembly, name, ignoreCase) => (assembly ?? typeof(ConfiguredType).Assembly).GetType(name, false, ignoreCase), throwOnError: false);
            } catch (Exception exception) when (exception is ArgumentException or TypeLoadException or IOException or BadImageFormatException or
                NotSupportedException or AmbiguousMatchException) {
                // Loader diagnostics can contain the supplied name or assembly location.
                return null;
            }
        }
    }
}
