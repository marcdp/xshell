using System.Text.RegularExpressions;

namespace DProjects.XShell.Services.Modules {

    // Validates authored resource and repository tag lists.
    internal static class MetadataTags {

        // fields
        private static readonly Regex TagPattern = new(@"\A[a-z][a-z0-9]*(?:-[a-z0-9]+)*\z", RegexOptions.CultureInvariant);

        // methods
        internal static void Validate(IEnumerable<string> tags, string context) {
            // Reject invalid or duplicate identifiers without changing their order or values.
            var unique = new HashSet<string>(StringComparer.Ordinal);
            foreach (var tag in tags) {
                if (tag == null || !TagPattern.IsMatch(tag)) throw new InvalidOperationException(
                    $"{context} contains invalid tag '{tag}'. Tags must use lowercase kebab-case.");
                if (!unique.Add(tag)) throw new InvalidOperationException($"{context} contains duplicate tag '{tag}'.");
            }
        }
    }
}
