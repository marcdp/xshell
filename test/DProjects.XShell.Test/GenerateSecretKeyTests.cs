using System.Text.Json;

using DProjects.Commands;

namespace DProjects.XShell.Test {

    // Checks symmetric key provisioning through the executable command entry point.
    public sealed class GenerateSecretKeyTests {

        // methods
        [Fact]
        public async Task DiscoveryExposesSynopsisAndLengthOption() {
            // Inspect the discovered command without generating a key.
            var result = await GenerateKeyPairTests.RunCommandAsync("generate-secret-key", "--help");
            Assert.Equal(0, result.ExitCode);
            Assert.Empty(result.Err);
            Assert.Contains("generate-secret-key [--length <bytes>]", result.Out);
            Assert.Contains("Number of random bytes (16 to 64)", result.Out);
        }
        [Fact]
        public async Task DefaultInvocationsGenerateIndependent32ByteKeys() {
            // Compare keys from independently started processes using the default length.
            var first = await GenerateAsync(32);
            var second = await GenerateAsync(32);
            Assert.NotEqual(first, second);
        }
        [Theory]
        [InlineData(16, "--length", "16")]
        [InlineData(17, "--length", "17")]
        [InlineData(31, "--length", "31")]
        [InlineData(33, "-l", "33")]
        [InlineData(48, "--length", "48")]
        [InlineData(64, "--length", "64")]
        public async Task LengthControlsRandomBytes(int length, string option, string value) {
            // Exercise the length bounds and all three padding cases.
            await GenerateAsync(length, option, value);
        }
        [Theory]
        [InlineData("--length", "-1")]
        [InlineData("--length", "15")]
        [InlineData("--length", "65")]
        [InlineData("--length", "32.5")]
        [InlineData("--length", "abc")]
        [InlineData("--length", "2147483648")]
        [InlineData("--length")]
        [InlineData("--length=")]
        [InlineData("--algorithm", "hmac-sha256")]
        [InlineData("--format", "json")]
        [InlineData("--output", "key.json")]
        [InlineData("--unknown")]
        public async Task InvalidArgumentsProduceOnlyDiagnostics(params string[] args) {
            // Reject invalid input before the command can emit a key or a success warning.
            var result = await GenerateKeyPairTests.RunCommandAsync("generate-secret-key", args);
            Assert.Equal(Errors.ERROR_INVALID_ARGUMENTS, result.ExitCode);
            Assert.Empty(result.Out);
            Assert.NotEmpty(result.Err);
            Assert.DoesNotContain("Warning", result.Err);
        }
        internal static async Task<string> GenerateAsync(int length, params string[] args) {
            // Parse the entire stdout stream and check that stderr only carries the confidentiality warning.
            var result = await GenerateKeyPairTests.RunCommandAsync("generate-secret-key", args);
            Assert.Equal(0, result.ExitCode);
            using var document = JsonDocument.Parse(result.Out);
            var property = Assert.Single(document.RootElement.EnumerateObject());
            Assert.Equal("secretKey", property.Name);
            var secretKey = property.Value.GetString()!;
            Assert.Equal("Warning: Keep the generated secret key confidential.", result.Err.Trim());
            Assert.DoesNotContain(secretKey, result.Err);

            // Confirm the decoded length, standard Base64 alphabet and exact padding.
            var bytes = Convert.FromBase64String(secretKey);
            Assert.Equal(length, bytes.Length);
            Assert.Equal(Convert.ToBase64String(bytes), secretKey);
            Assert.Equal((3 - length % 3) % 3, secretKey.Count(character => character == '='));
            return secretKey;
        }
    }
}
