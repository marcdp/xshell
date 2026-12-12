using System.Text.RegularExpressions;

namespace DProjects.XShell.Services.Modules {

    // Checks that authored identifiers can be used as module names in the repository.
    internal static class ModuleIds {

        // fields
        private static readonly Regex Pattern = new(@"\A[a-z][a-z0-9]*(?:-[a-z0-9]+)*\z", RegexOptions.Compiled | RegexOptions.CultureInvariant);

        // methods
        internal static bool IsValid(string? id) {
            // Validate that the identifier can name a module in the repository.
            return id != null && Pattern.IsMatch(id);
        }
    }
}
