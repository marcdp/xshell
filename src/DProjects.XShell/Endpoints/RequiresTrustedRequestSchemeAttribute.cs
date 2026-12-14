namespace DProjects.XShell.Endpoints {

    // Marks endpoint handlers whose transport checks require an explicitly trusted request scheme.
    [AttributeUsage(AttributeTargets.Class, Inherited = false)]
    internal sealed class RequiresTrustedRequestSchemeAttribute : Attribute;
}
