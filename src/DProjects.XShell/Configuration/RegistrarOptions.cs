using System.Text.Json;

namespace DProjects.XShell.Configuration {

    // Provides private startup configuration to a registrar.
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
        public T Bind<T>() where T : class {
            // Bind the registrar's options using the server configuration rules.
            return (T)ServerConfigurationLoader.Deserialize(mOptions, typeof(T), Path, includePropertyPath: mIncludePropertyPath);
        }
    }
}
