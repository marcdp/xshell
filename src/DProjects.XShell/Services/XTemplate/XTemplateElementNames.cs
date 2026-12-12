namespace DProjects.XShell.Services.XTemplate {

    // Validates element names from template bindings and identifies void elements.
    internal static class XTemplateElementNames {

        // fields
        private static readonly HashSet<string> VoidElements = new(StringComparer.OrdinalIgnoreCase) {
            "area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "param", "source", "track", "wbr"
        };

        // methods
        public static bool IsVoid(string name) {
            // Check whether the resolved HTML tag can have child markup.
            return VoidElements.Contains(name);
        }
        public static string Resolve(object? value, string fallback, int offset) {
            // Resolve the dynamic element name and validate it before rendering.
            if (value == null) return fallback;
            if (value is not string name) throw new XTemplateException("x-is requires a string or null element name", offset);
            if (!IsValid(name)) throw new XTemplateException($"Invalid x-is element name '{name}'", offset);
            var normalized = name.ToLowerInvariant();
            if (IsVoid(normalized)) throw new XTemplateException($"x-is cannot resolve to void element <{normalized}>", offset);
            if (normalized is "script" or "style") throw new XTemplateException($"x-is cannot resolve to prohibited element <{normalized}>", offset);
            if (normalized == "slot" && fallback != "slot") throw new XTemplateException("x-is cannot create an undeclared slot element", offset);
            return normalized;
        }
        public static bool IsValid(string value) {
            // Restrict dynamic element names to the supported tag syntax.
            return value.Length > 0 && char.IsAsciiLetter(value[0]) && value.All(character => char.IsAsciiLetterOrDigit(character) || character is '-' or '_' or ':');
        }
    }
}
