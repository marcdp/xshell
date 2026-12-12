namespace DProjects.XShell.Endpoints {

    // Declares the title, version, and description for an endpoint's OpenAPI document.
    [AttributeUsage(AttributeTargets.Class, Inherited = false)]
    public sealed class OpenApiMetadataAttribute(string title, string apiVersion) : Attribute {

        // props
        public string Title { get; } = title;
        public string ApiVersion { get; } = apiVersion;
        public string? Description { get; set; }
    }
}
