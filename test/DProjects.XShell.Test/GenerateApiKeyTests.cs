using System.Buffers.Text;
using System.Globalization;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;

using DProjects.Commands;
using DProjects.XShell.Services.Auth.Authentication;

namespace DProjects.XShell.Test {

    // Checks API key provisioning through the executable command entry point.
    public sealed class GenerateApiKeyTests {

        // methods
        [Fact]
        public async Task DiscoveryExposesSynopsisAndOptions() {
            // Ask the command manager for help without provisioning a credential.
            var result = await GenerateKeyTests.RunCommandAsync("generate-api-key", "--help");
            Assert.Equal(0, result.ExitCode);
            Assert.Empty(result.Err);
            Assert.Contains("generate-api-key [--length <bytes>]", result.Out);
            Assert.DoesNotContain("--output", result.Out);
        }
        [Fact]
        public async Task DefaultInvocationsGenerateIndependent32ByteSecrets() {
            // Compare two independent invocations using the ordinary defaults.
            var first = await GenerateAsync(32);
            var second = await GenerateAsync(32);
            Assert.Equal(43, first.Secret.Length);
            Assert.NotEqual(first.Secret, second.Secret);
        }
        [Theory]
        [InlineData(16)]
        [InlineData(17)]
        [InlineData(24)]
        [InlineData(31)]
        [InlineData(32)]
        [InlineData(33)]
        [InlineData(48)]
        [InlineData(63)]
        [InlineData(64)]
        public async Task LengthControlsRandomBytes(int length) {
            // Check canonical encoding and the verifier across all Base64URL padding cases.
            await GenerateAsync(length, "-l", length.ToString(CultureInfo.InvariantCulture));
        }
        [Theory]
        [InlineData("--length", "-1")]
        [InlineData("--length", "0")]
        [InlineData("--length", "15")]
        [InlineData("--length", "65")]
        [InlineData("--length", "32.5")]
        [InlineData("--length", "abc")]
        [InlineData("--length", "2147483648")]
        [InlineData("--length")]
        [InlineData("--length=")]
        [InlineData("--algorithm", "SHA-256")]
        [InlineData("--format", "json")]
        [InlineData("--output", "key.json")]
        [InlineData("-o", "key.json")]
        [InlineData("--unknown")]
        public async Task InvalidArgumentsProduceOnlyDiagnostics(params string[] args) {
            // Reject invalid arguments without generating credentials or printing a confidentiality warning.
            var result = await GenerateKeyTests.RunCommandAsync("generate-api-key", args);
            Assert.Equal(Errors.ERROR_INVALID_ARGUMENTS, result.ExitCode);
            Assert.Empty(result.Out);
            Assert.NotEmpty(result.Err);
            Assert.DoesNotContain("Warning", result.Err);
        }
        internal static async Task<(string Secret, string Hash)> GenerateAsync(int length, params string[] args) {
            // Read only JSON from stdout and keep the warning separate from credential material.
            var result = await GenerateKeyTests.RunCommandAsync("generate-api-key", args);
            Assert.Equal(0, result.ExitCode);
            Assert.Contains("Warning", result.Err);
            var credential = ReadCredential(result.Out, length);
            Assert.DoesNotContain(credential.Secret, result.Err);
            Assert.DoesNotContain(credential.Hash, result.Err);
            return credential;
        }

        // methods private
        private static (string Secret, string Hash) ReadCredential(string json, int length) {
            // Validate the full JSON contract, encoded entropy, and digest consumed by authentication.
            using var document = JsonDocument.Parse(json);
            var root = document.RootElement;
            Assert.Equal(new[] { "secret", "hash" }, root.EnumerateObject().Select(property => property.Name));
            var secret = root.GetProperty("secret").GetString()!;
            var hash = root.GetProperty("hash").GetString()!;
            Assert.Matches(@"\A[A-Za-z0-9_-]+\z", secret);
            Assert.Equal((length * 8 + 5) / 6, secret.Length);
            var bytes = Base64Url.DecodeFromChars(secret);
            Assert.Equal(length, bytes.Length);
            Assert.Equal(secret, Base64Url.EncodeToString(bytes));
            Assert.Matches(@"\A[0-9a-f]{64}\z", hash);
            Assert.True(ApiKeyCredential.TryDecodeVerifier(hash, out var verifier));
            Assert.Equal(SHA256.HashData(Encoding.UTF8.GetBytes(secret)), verifier);
            return (secret, hash);
        }
    }
}
