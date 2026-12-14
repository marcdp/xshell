using System.Diagnostics;
using System.Net;
using System.Reflection;
using System.Security.Cryptography;
using System.Security.Cryptography.X509Certificates;
using System.Text.Json;
using DProjects.XShell.Services.Auth.Passwords;

namespace DProjects.XShell.Test {

    // Exercises the checked-in authentication example through the command line and a real HTTPS connection.
    public sealed partial class ServerSecurityTests {

        // methods
        [Fact]
        public async Task StandaloneAuthenticationExampleRunsItsCompleteHttpsLifecycle() {
            // Provision separate signing keys with the CLI and trust only the fixture TLS certificate in this client.
            var directory = Directory.CreateTempSubdirectory("xshell-auth-example-");
            try {
                var accessPath = Path.Combine(directory.FullName, "access.json");
                var refreshPath = Path.Combine(directory.FullName, "refresh.json");
                foreach (var path in new[] { accessPath, refreshPath }) {
                    var generated = await GenerateKeyTests.RunAsync("--algorithm", "ES256", "--format", "json", "--include-private", "--output", path);
                    Assert.True(generated.ExitCode == 0, generated.Err);
                    Assert.Empty(generated.Out);
                }
                using var deadline = CancellationTokenSource.CreateLinkedTokenSource(TestContext.Current.CancellationToken);
                deadline.CancelAfter(TimeSpan.FromSeconds(30));
                var cancellationToken = deadline.Token;
                using var access = JsonDocument.Parse(await File.ReadAllTextAsync(accessPath, cancellationToken));
                using var refresh = JsonDocument.Parse(await File.ReadAllTextAsync(refreshPath, cancellationToken));
                Assert.NotEqual(access.RootElement.GetProperty("keyId").GetString(), refresh.RootElement.GetProperty("keyId").GetString());
                using var certificate = CreateCertificate(X509KeyStorageFlags.Exportable);
                var certPath = Path.Combine(directory.FullName, "tls.pfx");
                var certPassword = Convert.ToHexString(RandomNumberGenerator.GetBytes(18));
                await File.WriteAllBytesAsync(certPath, certificate.Export(X509ContentType.Pkcs12, certPassword), cancellationToken);
                var assembly = typeof(XShellExtensions).Assembly;
                var project = assembly.GetCustomAttributes<AssemblyMetadataAttribute>().Single(item => item.Key == "ProjectDirectory").Value!;
                var config = Path.GetFullPath(Path.Combine(project, "..", "..", "config", "server.auth.jsonc"));
                var password = Convert.ToHexString(RandomNumberGenerator.GetBytes(18));
                var start = new ProcessStartInfo(Environment.GetEnvironmentVariable("DOTNET_HOST_PATH") ?? "dotnet") {
                    RedirectStandardOutput = true, RedirectStandardError = true, UseShellExecute = false, CreateNoWindow = true
                };
                foreach (var argument in new[] { assembly.Location, "server", "--config", config }) start.ArgumentList.Add(argument);
                start.Environment["DOTNET_ENVIRONMENT"] = "Production";
                start.Environment["ASPNETCORE_URLS"] = "https://127.0.0.1:0";
                start.Environment["ASPNETCORE_Kestrel__Certificates__Default__Path"] = certPath;
                start.Environment["ASPNETCORE_Kestrel__Certificates__Default__Password"] = certPassword;
                start.Environment["XSHELL_AUTH_PASSWORD_HASH"] = PasswordValidator.HashPassword(password);
                start.Environment["XSHELL_AUTH_ACCESS_PRIVATE_KEY"] = access.RootElement.GetProperty("privateKeyPem").GetString();
                start.Environment["XSHELL_AUTH_ACCESS_PUBLIC_KEY"] = access.RootElement.GetProperty("publicKeyPem").GetString();
                start.Environment["XSHELL_AUTH_REFRESH_PRIVATE_KEY"] = refresh.RootElement.GetProperty("privateKeyPem").GetString();

                // Start the executable host and complete the lifecycle against its dynamically assigned HTTPS port.
                using var host = Process.Start(start)!;
                var errors = host.StandardError.ReadToEndAsync(TestContext.Current.CancellationToken);
                Task<string>? remainingOutput = null;
                try {
                    const string marker = "Now listening on: ";
                    Uri? origin = null;
                    while (await host.StandardOutput.ReadLineAsync(cancellationToken) is { } line) {
                        var index = line.IndexOf(marker, StringComparison.Ordinal);
                        if (index >= 0 && Uri.TryCreate(line[(index + marker.Length)..].Trim(), UriKind.Absolute, out origin)) break;
                    }
                    if (origin == null) Assert.Fail("The example host did not start. " + await errors);
                    remainingOutput = host.StandardOutput.ReadToEndAsync(TestContext.Current.CancellationToken);
                    var trust = new X509ChainPolicy { TrustMode = X509ChainTrustMode.CustomRootTrust, RevocationMode = X509RevocationMode.NoCheck };
                    trust.CustomTrustStore.Add(certificate);
                    using var handler = new SocketsHttpHandler { SslOptions = new() { CertificateChainPolicy = trust } };
                    using var client = new HttpClient(handler) { BaseAddress = origin, Timeout = TimeSpan.FromSeconds(5) };
                    await AssertStandaloneFlowAsync(client, password);
                } finally {
                    if (!host.HasExited) host.Kill(entireProcessTree: true);
                    await host.WaitForExitAsync(CancellationToken.None);
                    if (remainingOutput != null) await remainingOutput;
                    await errors;
                }
            } finally {
                directory.Delete(recursive: true);
            }
        }

        // methods private
        private static async Task AssertStandaloneFlowAsync(HttpClient client, string password) {
            // Verify discovery, challenge and issuance before using the protected HTTP responses.
            using var discovery = await Send(client, "/api/login/providers");
            using var catalog = await ReadLoginJson(discovery);
            Assert.Equal("local", Assert.Single(catalog.RootElement.EnumerateArray()).GetProperty("id").GetString());
            using var challenge = await LoginPostAsync(client, "/api/login/providers/local", "{}");
            using var form = await ReadLoginJson(challenge);
            Assert.Equal("challenge", form.RootElement.GetProperty("status").GetString());
            Assert.Equal("form", form.RootElement.GetProperty("challenge").GetProperty("type").GetString());
            using var login = await LoginPostAsync(client, "/api/login/providers/local",
                JsonSerializer.Serialize(new { data = new { username = "test-user", password } }));
            using var credentials = await ReadLoginJson(login);
            Assert.Equal("success", credentials.RootElement.GetProperty("status").GetString());
            var tokens = credentials.RootElement.GetProperty("tokens");
            var access = ReadJwtHttpToken(tokens.GetProperty("access"));
            var refresh = ReadJwtHttpToken(tokens.GetProperty("refresh"));
            using var identity = await Send(client, "/api/me", "Authorization", "Bearer " + access.Value);
            using var identityBody = await ReadIdentity(identity);
            AssertIdentity(identityBody.RootElement, "https://localhost:7443", "test-user", access.ExpiresAt.UtcDateTime,
                ("name", "Test User"), ("scope", "read"), ("scope", "read"));
            using var resource = await Send(client, "/protected/status.json", "Authorization", "Bearer " + access.Value);
            Assert.Equal(HttpStatusCode.OK, resource.StatusCode);
            using var admin = await Send(client, "/api/admin/me", "Authorization", "Bearer " + access.Value);
            Assert.Equal(HttpStatusCode.Forbidden, admin.StatusCode);

            // Renew without an access token and verify the current principal and fixed refresh lifetime.
            using var renewal = await LoginPostAsync(client, "/api/login/refresh", JsonSerializer.Serialize(new { refreshToken = refresh.Value }));
            using var renewalBody = await ReadLoginJson(renewal);
            var next = renewalBody.RootElement.GetProperty("tokens");
            var renewedAccess = ReadJwtHttpToken(next.GetProperty("access"));
            var renewedRefresh = ReadJwtHttpToken(next.GetProperty("refresh"));
            Assert.True(refresh.Value == renewedRefresh.Value);
            Assert.Equal(refresh.ExpiresAt, renewedRefresh.ExpiresAt);
            using var renewedIdentity = await Send(client, "/api/me", "Authorization", "Bearer " + renewedAccess.Value);
            using var renewedBody = await ReadIdentity(renewedIdentity);
            AssertIdentity(renewedBody.RootElement, "https://localhost:7443", "test-user", renewedAccess.ExpiresAt.UtcDateTime,
                ("name", "Test User"), ("scope", "read"), ("scope", "read"));
        }
    }
}
