using System.Diagnostics;
using System.Security.Cryptography;
using System.Text.Json;

using DProjects.Commands;
using DProjects.XShell.Commands;
using DProjects.XShell.Services.Auth;
using Microsoft.Extensions.DependencyInjection;

namespace DProjects.XShell.Test {

    // Checks key provisioning through the installed command entry point and the caller cancellation contract.
    public sealed class GenerateKeyPairTests {

        // inner classes
        internal sealed record CommandResult(int ExitCode, string Out, string Err);

        // methods
        [Fact]
        public async Task DiscoveryExposesSynopsisAndOptions() {
            // Inspect the options exposed by the discovered command.
            var result = await RunAsync("--help");
            Assert.Equal(0, result.ExitCode);
            Assert.Empty(result.Err);
            Assert.Contains("generate-key-pair [--algorithm ES256] [--format json|pem]", result.Out);
            foreach (var option in new[] { "--algorithm", "--format" }) {
                Assert.Contains(option, result.Out);
            }
            Assert.DoesNotContain("--output", result.Out);
            Assert.DoesNotContain("BEGIN", result.Out);
        }
        [Fact]
        public async Task FormerCommandNameIsRejected() {
            // Verify that command discovery registers only the renamed entry point.
            var result = await RunCommandAsync("generate-key", "--help");
            Assert.Equal(Errors.ERROR_COMMAND_NOT_FOUND, result.ExitCode);
            Assert.DoesNotContain("BEGIN", result.Out);
        }
        [Theory]
        [InlineData("Unsupported algorithm", "--algorithm", "RS256")]
        [InlineData("Unsupported output format", "--algorithm", "ES256", "--format", "der")]
        [InlineData("invalid", "--include-private")]
        [InlineData("invalid", "--algorithm", "ES256", "--output", "key.json")]
        [InlineData("invalid", "--algorithm", "ES256", "-o", "key.json")]
        [InlineData("invalid", "--algorithm", "ES256", "--unknown")]
        public async Task InvalidArgumentsProduceOnlyDiagnostics(string diagnostic, params string[] args) {
            // Reject invalid arguments without generating machine-readable output or falling back to stdout.
            var result = await RunAsync(args);
            Assert.Equal(Errors.ERROR_INVALID_ARGUMENTS, result.ExitCode);
            Assert.Empty(result.Out);
            Assert.Contains(diagnostic, result.Err);
            Assert.DoesNotContain("BEGIN", result.Err);
        }
        [Fact]
        public async Task PemOutputsPrivateKeyBeforePublicKey() {
            // Verify that PEM emits the PKCS#8 block followed by its matching SPKI block.
            var pair = await RunAsync("--algorithm", "ES256", "--format", "pem");
            Assert.Equal(0, pair.ExitCode);
            Assert.Empty(pair.Err);
            var first = PemEncoding.Find(pair.Out);
            Assert.Equal(0, first.Location.Start.Value);
            Assert.Equal("PRIVATE KEY", pair.Out[first.Label]);
            using var exportedPublicKey = ImportPublicKey(pair.Out[first.Location.End..].Trim());
            using var exportedPrivateKey = ImportPrivateKey(pair.Out[first.Location]);
            AssertMatchingKeys(exportedPrivateKey, exportedPublicKey);
        }
        [Fact]
        public async Task JsonUsesConfigurationNamesAndFingerprintsThePublicDer() {
            // Inspect the exact JSON contract and verify each identifier against its own public key.
            var pair = await RunAsync();
            Assert.Equal(0, pair.ExitCode);
            Assert.Empty(pair.Err);
            Assert.True(pair.Out.Contains("-----BEGIN PRIVATE KEY-----\\n", StringComparison.Ordinal), "The private PEM newline should be JSON-escaped.");
            using var pairDocument = JsonDocument.Parse(pair.Out);
            var root = pairDocument.RootElement;
            Assert.Equal(new[] { "algorithm", "keyId", "privateKeyPem", "publicKeyPem" }, root.EnumerateObject().Select(property => property.Name));
            using var privateKey = ImportPrivateKey(root.GetProperty("privateKeyPem").GetString()!);
            using var publicKey = ImportPublicKey(root.GetProperty("publicKeyPem").GetString()!);
            AssertMatchingKeys(privateKey, publicKey);
            var keyId = AssertFingerprint(root, publicKey);

            var secondPair = await RunAsync("--algorithm", "ES256", "--format", "json");
            Assert.Equal(0, secondPair.ExitCode);
            Assert.Empty(secondPair.Err);
            using var publicDocument = JsonDocument.Parse(secondPair.Out);
            root = publicDocument.RootElement;
            Assert.Equal(new[] { "algorithm", "keyId", "privateKeyPem", "publicKeyPem" }, root.EnumerateObject().Select(property => property.Name));
            using var otherKey = ImportPublicKey(root.GetProperty("publicKeyPem").GetString()!);
            Assert.NotEqual(keyId, AssertFingerprint(root, otherKey));
        }
        [Theory]
        [InlineData("generate-key-pair", "--algorithm", "ES256")]
        [InlineData("generate-api-key")]
        [InlineData("generate-secret-key")]
        public async Task CallerCancellationStopsGeneration(params string[] args) {
            // Dispatch through the command manager with a canceled token before generating credentials.
            var registrations = new ServiceCollection();
            registrations.AddLogging();
            registrations.AddCommandsManager(configuration => configuration.AddCommandsFromAssembly(typeof(GenerateKeyPair).Assembly));
            using var provider = registrations.BuildServiceProvider();
            using var cancellation = new CancellationTokenSource();
            cancellation.Cancel();
            var manager = provider.GetRequiredService<CommandsManager>();
            await Assert.ThrowsAnyAsync<OperationCanceledException>(() => manager.ExecuteAsync(args, cancellation.Token));
        }
        internal static Task<CommandResult> RunAsync(params string[] args) {
            // Run the signing-key command through the executable entry point.
            return RunCommandAsync("generate-key-pair", args);
        }
        internal static async Task<CommandResult> RunCommandAsync(string command, params string[] args) {
            // Start the executable entry point and capture its two streams independently.
            var cancellationToken = TestContext.Current.CancellationToken;
            var startInfo = new ProcessStartInfo(System.Environment.GetEnvironmentVariable("DOTNET_HOST_PATH") ?? "dotnet") {
                RedirectStandardOutput = true, RedirectStandardError = true, UseShellExecute = false
            };
            startInfo.ArgumentList.Add(typeof(GenerateKeyPair).Assembly.Location);
            startInfo.ArgumentList.Add(command);
            foreach (var arg in args) startInfo.ArgumentList.Add(arg);
            using var process = Process.Start(startInfo)!;
            var output = process.StandardOutput.ReadToEndAsync(cancellationToken);
            var error = process.StandardError.ReadToEndAsync(cancellationToken);
            await process.WaitForExitAsync(cancellationToken);
            return new(process.ExitCode, await output, await error);
        }

        // methods private
        private static ECDsa ImportPublicKey(string pem) {
            // Use the SPKI-specific import to check the wire format and named curve.
            var fields = PemEncoding.Find(pem);
            Assert.Equal("PUBLIC KEY", pem[fields.Label]);
            Assert.Empty(pem[..fields.Location.Start].Trim());
            Assert.Empty(pem[fields.Location.End..].Trim());
            var der = Convert.FromBase64String(pem[fields.Base64Data]);
            var key = ECDsa.Create();
            key.ImportSubjectPublicKeyInfo(der, out var length);
            Assert.Equal(der.Length, length);
            Assert.Equal(ECCurve.NamedCurves.nistP256.Oid.Value, key.ExportParameters(false).Curve.Oid.Value);
            return key;
        }
        private static ECDsa ImportPrivateKey(string pem) {
            // Check that the private PEM decodes and imports as unencrypted PKCS#8.
            var fields = PemEncoding.Find(pem);
            Assert.Equal("PRIVATE KEY", pem[fields.Label]);
            var der = Convert.FromBase64String(pem[fields.Base64Data]);
            var key = ECDsa.Create();
            key.ImportPkcs8PrivateKey(der, out var length);
            Assert.Equal(der.Length, length);
            return key;
        }
        private static string AssertFingerprint(JsonElement root, ECDsa key) {
            // Recompute the identifier from imported public material and check the production validator's vocabulary.
            Assert.Equal("ES256", root.GetProperty("algorithm").GetString());
            var keyId = root.GetProperty("keyId").GetString()!;
            Assert.True(AuthRegistration.IsName(keyId));
            Assert.Equal("p256-" + Convert.ToHexStringLower(SHA256.HashData(key.ExportSubjectPublicKeyInfo())), keyId);
            return keyId;
        }
        private static void AssertMatchingKeys(ECDsa privateKey, ECDsa publicKey) {
            // Verify a fresh signature to prove the exported halves describe one pair.
            var message = "XShell test"u8;
            Assert.True(publicKey.VerifyData(message, privateKey.SignData(message, HashAlgorithmName.SHA256), HashAlgorithmName.SHA256));
        }
    }
}
