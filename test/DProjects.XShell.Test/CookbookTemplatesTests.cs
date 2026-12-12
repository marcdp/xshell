using System.Text.RegularExpressions;
using DProjects.XShell.Services.XTemplate;

namespace DProjects.XShell.Test {

    // Compiles the published Cookbook examples to catch invalid templates in the shipped module.
    public sealed class CookbookTemplatesTests {

        // methods
        [Fact]
        public void AllCookbookTemplatesCompile() {
            // Compile the shipped Cookbook templates to catch invalid examples in the source tree.
            var root = Path.Combine(AppContext.BaseDirectory, "Resources", "DProjects.XShell", "x-demo");
            Assert.True(Directory.Exists(root), $"Missing cookbook resources: {root}");
            var compiled = 0;

            foreach (var file in Directory.EnumerateFiles(root, "*.js", SearchOption.AllDirectories)) {
                var source = File.ReadAllText(file);
                var match = Regex.Match(source, "template:\\s*`([^`]*)`", RegexOptions.Singleline);
                if (!match.Success) continue;
                Compile(match.Groups[1].Value, file);
                compiled++;
            }

            foreach (var file in Directory.EnumerateFiles(root, "*.html", SearchOption.AllDirectories)) {
                var source = File.ReadAllText(file);
                var match = Regex.Match(source, "<template>(.*?)</template>", RegexOptions.Singleline);
                Assert.True(match.Success, $"Missing template in {file}");
                Compile(match.Groups[1].Value, file);
                compiled++;
            }
            Assert.True(compiled >= 50, $"Expected cookbook templates, compiled {compiled}");
        }

        // methods private
        private static void Compile(string template, string file) {
            // Compile the supplied fixture markup for comparison with the expected output.
            try {
                new XTemplateCompiler().Compile(template);
            } catch (Exception error) {
                throw new InvalidOperationException($"X Template compilation failed for {file}", error);
            }
        }
    }
}
