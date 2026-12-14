using System.Diagnostics;
using System.Security.AccessControl;
using System.Security.Cryptography;
using System.Security.Principal;
using System.Text.Json;

using DProjects.Commands;
using DProjects.XShell.Commands;
using DProjects.XShell.Services.Auth;
using Microsoft.Extensions.DependencyInjection;

namespace DProjects.XShell.Test {

    // Checks key provisioning through the installed command entry point and the caller cancellation contract.
    public sealed class GenerateKeyTests {

        // inner classes
        internal sealed record CommandResult(int ExitCode, string Out, string Err);

        // methods
        [Fact]
        public async Task DiscoveryExposesSynopsisAndOptions() {
            // Ask the real command manager for help without supplying the required algorithm.
            var result = await RunAsync("--help");
            Assert.Equal(0, result.ExitCode);
            Assert.Empty(result.Err);
            Assert.Contains("generate-key --algorithm ES256", result.Out);
            foreach (var option in new[] { "--algorithm", "--format", "--include-private", "--output" }) {
                Assert.Contains(option, result.Out);
            }
            Assert.DoesNotContain("BEGIN", result.Out);
        }
        [Theory]
        [InlineData("required", "--format", "json")]
        [InlineData("Unsupported algorithm", "--algorithm", "RS256")]
        [InlineData("Unsupported output format", "--algorithm", "ES256", "--format", "der")]
        [InlineData("value required", "--algorithm", "ES256", "--output")]
        [InlineData("single nonempty", "--algorithm", "ES256", "--include-private", "--output=")]
        [InlineData("single nonempty", "--algorithm", "ES256", "--output=one", "--output=two")]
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
        public async Task PemOutputsPublicKeyByDefaultAndPrivateKeyFirstWhenRequested() {
            // Confirm the default emits one SPKI block and explicit export adds one PKCS#8 block before it.
            var publicOnly = await RunAsync("--algorithm", "ES256");
            Assert.Equal(0, publicOnly.ExitCode);
            Assert.Empty(publicOnly.Err);
            using var publicKey = ImportPublicKey(publicOnly.Out);

            var pair = await RunAsync("--algorithm", "ES256", "--format", "pem", "--include-private");
            Assert.Equal(0, pair.ExitCode);
            Assert.Contains("unencrypted private key to standard output", pair.Err);
            Assert.DoesNotContain("BEGIN", pair.Err);
            var first = PemEncoding.Find(pair.Out);
            Assert.Equal(0, first.Location.Start.Value);
            Assert.Equal("PRIVATE KEY", pair.Out[first.Label]);
            using var exportedPublicKey = ImportPublicKey(pair.Out[first.Location.End..].Trim());
            using var exportedPrivateKey = ImportPrivateKey(pair.Out[first.Location]);
            AssertMatchingKeys(exportedPrivateKey, exportedPublicKey);
            Assert.False(publicKey.ExportSubjectPublicKeyInfo().SequenceEqual(exportedPublicKey.ExportSubjectPublicKeyInfo()));
        }
        [Fact]
        public async Task JsonUsesConfigurationNamesAndFingerprintsThePublicDer() {
            // Inspect the exact JSON contract and verify each identifier against its own public key.
            var pair = await RunAsync("--algorithm", "ES256", "--format", "json", "--include-private");
            Assert.Equal(0, pair.ExitCode);
            Assert.Contains("Warning", pair.Err);
            Assert.True(pair.Out.Contains("-----BEGIN PRIVATE KEY-----\\n", StringComparison.Ordinal), "The private PEM newline should be JSON-escaped.");
            using var pairDocument = JsonDocument.Parse(pair.Out);
            var root = pairDocument.RootElement;
            Assert.Equal(new[] { "algorithm", "keyId", "privateKeyPem", "publicKeyPem" }, root.EnumerateObject().Select(property => property.Name));
            using var privateKey = ImportPrivateKey(root.GetProperty("privateKeyPem").GetString()!);
            using var publicKey = ImportPublicKey(root.GetProperty("publicKeyPem").GetString()!);
            AssertMatchingKeys(privateKey, publicKey);
            var keyId = AssertFingerprint(root, publicKey);

            var publicOnly = await RunAsync("--algorithm", "ES256", "--format", "json");
            Assert.Equal(0, publicOnly.ExitCode);
            Assert.Empty(publicOnly.Err);
            using var publicDocument = JsonDocument.Parse(publicOnly.Out);
            root = publicDocument.RootElement;
            Assert.Equal(new[] { "algorithm", "keyId", "publicKeyPem" }, root.EnumerateObject().Select(property => property.Name));
            using var otherKey = ImportPublicKey(root.GetProperty("publicKeyPem").GetString()!);
            Assert.NotEqual(keyId, AssertFingerprint(root, otherKey));
        }
        [Fact]
        public async Task FileOutputProtectsPrivateKeysAndNeverOverwrites() {
            // Create a private file and verify its contents and access controls before trying to reuse its path.
            var directory = Directory.CreateTempSubdirectory("xshell-key-");
            try {
                var path = Path.Combine(directory.FullName, "key pair.json");
                var result = await RunAsync("--algorithm", "ES256", "--format", "json", "--include-private", "--output", path);
                Assert.Equal(0, result.ExitCode);
                Assert.Empty(result.Out);
                Assert.Empty(result.Err);
                if (OperatingSystem.IsWindows()) {
                    using var identity = WindowsIdentity.GetCurrent();
                    var acl = new FileInfo(path).GetAccessControl();
                    Assert.Equal(identity.User, acl.GetOwner(typeof(SecurityIdentifier)));
                    Assert.True(acl.AreAccessRulesProtected);
                    var rule = Assert.Single(acl.GetAccessRules(true, true, typeof(SecurityIdentifier)).Cast<FileSystemAccessRule>());
                    Assert.Equal(identity.User, rule.IdentityReference);
                    Assert.Equal(AccessControlType.Allow, rule.AccessControlType);
                    Assert.Equal(FileSystemRights.FullControl, rule.FileSystemRights);
                } else {
                    Assert.Equal(UnixFileMode.UserRead | UnixFileMode.UserWrite, File.GetUnixFileMode(path));
                }
                using var document = JsonDocument.Parse(await File.ReadAllTextAsync(path, TestContext.Current.CancellationToken));
                Assert.True(document.RootElement.TryGetProperty("privateKeyPem", out _));
                var original = SHA256.HashData(await File.ReadAllBytesAsync(path, TestContext.Current.CancellationToken));
                result = await RunAsync("--algorithm", "ES256", "--include-private", "--output", path);
                Assert.Equal(Errors.ERROR_GENERIC, result.ExitCode);
                Assert.Empty(result.Out);
                Assert.Contains("destination does not exist", result.Err);
                Assert.DoesNotContain("BEGIN", result.Err);
                Assert.Equal(original, SHA256.HashData(await File.ReadAllBytesAsync(path, TestContext.Current.CancellationToken)));

                // An unwritable destination leaves no extra output and never redirects key material to stdout.
                result = await RunAsync("--algorithm", "ES256", "--include-private", "--output", Path.Combine(path, "missing.pem"));
                Assert.Equal(Errors.ERROR_GENERIC, result.ExitCode);
                Assert.Empty(result.Out);
                Assert.DoesNotContain("BEGIN", result.Err);
                Assert.Single(directory.EnumerateFileSystemInfos());
            } finally {
                directory.Delete(recursive: true);
            }
        }
        [Fact]
        public async Task CallerCancellationLeavesNoOutputFile() {
            // Dispatch through the command manager with a canceled token and a path that would otherwise be created.
            var registrations = new ServiceCollection();
            registrations.AddLogging();
            registrations.AddCommandsManager(configuration => configuration.AddCommandsFromAssembly(typeof(GenerateKey).Assembly));
            using var provider = registrations.BuildServiceProvider();
            using var cancellation = new CancellationTokenSource();
            cancellation.Cancel();
            var path = Path.Combine(Path.GetTempPath(), "xshell-key-" + Guid.NewGuid().ToString("N"));
            var manager = provider.GetRequiredService<CommandsManager>();
            await Assert.ThrowsAnyAsync<OperationCanceledException>(() => manager.ExecuteAsync(
                ["generate-key", "--algorithm", "ES256", "--include-private", "--output", path], cancellation.Token));
            Assert.False(File.Exists(path));
        }
        [Theory]
        [InlineData(true)]
        [InlineData(false)]
        public async Task InterruptedPrivateOutputRemovesTheIncompleteFile(bool cancel) {
            // Interrupt protected output after the exclusive create and first flushed bytes.
            var directory = Directory.CreateTempSubdirectory("xshell-key-interrupted-");
            try {
                var path = Path.Combine(directory.FullName, "key.json");
                using var cancellation = CancellationTokenSource.CreateLinkedTokenSource(TestContext.Current.CancellationToken);
                var registrations = new ServiceCollection();
                registrations.AddLogging();
                registrations.AddCommandsManager();
                using var services = registrations.BuildServiceProvider();
                using var scope = services.CreateScope();
                var command = new GenerateKey(scope.ServiceProvider.GetRequiredService<IEnvironment>()) { IncludePrivate = true };
                var expectedFailure = new IOException("Fixture write failure.");
                var wrotePrefix = false;
                var output = command.WriteFileAsync(path, async (writer, token) => {
                    await writer.WriteAsync("fixture prefix".AsMemory(), token);
                    await writer.FlushAsync(token);
                    wrotePrefix = true;
                    if (!cancel) throw expectedFailure;
                    cancellation.Cancel();
                    token.ThrowIfCancellationRequested();
                }, cancellation.Token);
                if (cancel) await Assert.ThrowsAnyAsync<OperationCanceledException>(() => output);
                else Assert.Same(expectedFailure, await Assert.ThrowsAsync<IOException>(() => output));
                Assert.True(wrotePrefix);
                Assert.Empty(directory.EnumerateFileSystemInfos());
            } finally {
                directory.Delete(recursive: true);
            }
        }
        internal static async Task<CommandResult> RunAsync(params string[] args) {
            // Start the executable entry point and capture its two streams independently.
            var cancellationToken = TestContext.Current.CancellationToken;
            var startInfo = new ProcessStartInfo(System.Environment.GetEnvironmentVariable("DOTNET_HOST_PATH") ?? "dotnet") {
                RedirectStandardOutput = true, RedirectStandardError = true, UseShellExecute = false
            };
            startInfo.ArgumentList.Add(typeof(GenerateKey).Assembly.Location);
            startInfo.ArgumentList.Add("generate-key");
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
