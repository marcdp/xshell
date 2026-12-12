using DProjects.XShell.Services;

namespace DProjects.XShell.Test {

    // Checks filesystem containment against directory boundaries and platform-specific case sensitivity.
    public sealed class PhysicalPathsTests {

        // methods
        [Theory]
        [InlineData("storage", "storage", true, false)]
        [InlineData("storage", "storage/", true, false)]
        [InlineData("storage/", "storage", true, false)]
        [InlineData("storage/", "storage/child/", true, true)]
        [InlineData("storage", "storage/child/file.txt", true, true)]
        [InlineData("storage", "elsewhere/file.txt", false, false)]
        [InlineData("storage", "storage-copy/file.txt", false, false)]
        [InlineData("storage", "storage/../elsewhere/file.txt", false, false)]
        public void Containment_RespectsNormalizedBoundaries(string root, string path, bool inclusive, bool strict) {
            // Exercise path comparison without creating files or resolving links.
            var baseDirectory = Path.GetTempPath();
            var absoluteRoot = Path.Combine(baseDirectory, root);
            var absolutePath = Path.Combine(baseDirectory, path);
            Assert.Equal(inclusive, PhysicalPaths.IsInside(absolutePath, absoluteRoot));
            Assert.Equal(strict, PhysicalPaths.IsStrictlyInside(absolutePath, absoluteRoot));
        }
        [Fact]
        public void Containment_UsesPlatformCaseSensitivity() {
            // Windows ignores case for both equality and descendant checks.
            var root = Path.Combine(Path.GetTempPath(), "Storage");
            var differentCase = Path.Combine(Path.GetTempPath(), "storage");
            var descendant = Path.Combine(differentCase, "file.txt");
            Assert.Equal(OperatingSystem.IsWindows(), PhysicalPaths.IsInside(differentCase, root));
            Assert.False(PhysicalPaths.IsStrictlyInside(differentCase, root));
            Assert.Equal(OperatingSystem.IsWindows(), PhysicalPaths.IsInside(descendant, root));
            Assert.Equal(OperatingSystem.IsWindows(), PhysicalPaths.IsStrictlyInside(descendant, root));
        }
    }
}
