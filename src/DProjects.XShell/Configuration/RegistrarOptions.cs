using System.Text.Json;

namespace DProjects.XShell.Configuration {

    /// <summary>Provides private startup configuration to a registrar.</summary>
    public sealed class RegistrarOptions {

        // fields
        private readonly JsonElement mOptions;
        private readonly bool mIncludePropertyPath;

        // ctor
        internal RegistrarOptions(JsonElement options, string path, bool includePropertyPath) {
            mOptions = options;
            Path = path;
            mIncludePropertyPath = includePropertyPath;
        }

        // props
        internal string Path { get; }

        // methods
        /// <summary>Binds private options using the server configuration's validation and environment reference rules.</summary>
        public T Bind<T>() where T : class {
            // Bind the registrar's options using the server configuration rules.
            return (T)ServerConfigurationLoader.Deserialize(mOptions, typeof(T), Path, includePropertyPath: mIncludePropertyPath);
        }
    }
}
