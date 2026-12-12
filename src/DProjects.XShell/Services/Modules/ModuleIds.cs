using System.Text.RegularExpressions;

namespace DProjects.XShell.Services.Modules {

    internal static class ModuleIds {

        // fields
        private static readonly Regex Pattern = new(@"\A[a-z][a-z0-9]*(?:-[a-z0-9]+)*\z", RegexOptions.Compiled | RegexOptions.CultureInvariant);

        // methods
        internal static bool IsValid(string? id) => id != null && Pattern.IsMatch(id);

    }
}
