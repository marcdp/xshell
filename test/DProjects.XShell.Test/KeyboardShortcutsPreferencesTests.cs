using System.Text.RegularExpressions;
using DProjects.XShell.Services.XTemplate;

namespace DProjects.XShell.Test {
    // Compiles the shipped keyboard shortcuts preferences template to catch regressions in its bindings.
    public sealed class KeyboardShortcutsPreferencesTests {

        // methods
        [Fact]
        public void KeyboardShortcutsTemplateCompiles() {
            // Compile the actual Page template with the production XTemplate compiler.
            var file = Path.Combine(AppContext.BaseDirectory, "Resources", "DProjects.XShell", "x", "pages", "preferences", "keyboard-shortcuts.js");
            var template = Regex.Match(File.ReadAllText(file), "template:\\s*`([^`]*)`");
            Assert.True(template.Success, $"Missing template in {file}");
            new XTemplateCompiler().Compile(template.Groups[1].Value);
        }
    }
}
