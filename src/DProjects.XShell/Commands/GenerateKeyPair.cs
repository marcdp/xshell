using System.Security.Cryptography;
using System.Text.Json;
using System.Text.Json.Serialization;

using DProjects.Commands;
using DProjects.Commands.Attributes;

namespace DProjects.XShell.Commands {

    // Provisions independent signing and verification keys for administrators.
    [Description("Generate and export a cryptographic key pair")]
    [Synopsis("xshell generate-key-pair [--algorithm ES256] [--format json|pem]", "Generate a new P-256 key pair")]
    [Example("xshell generate-key-pair --algorithm ES256 --format json", "Emit both keys and their key ID as JSON")]
    public sealed class GenerateKeyPair(IEnvironment environment) : ICommand {

        // fields
        private static readonly JsonSerializerOptions JsonOptions = new() {
            WriteIndented = true,
            DefaultIgnoreCondition = JsonIgnoreCondition.WhenWritingNull
        };

        // props
        [Flag('a', "Cryptographic algorithm (ES256)", "ES256")]
        public string Algorithm { get; init; } = default!;
        [Flag('f', "Output format (pem or json)", "json")]
        public string Format { get; init; } = default!;

        // methods
        public async Task<int> ExecuteAsync(CancellationToken cancellationToken) {
            // Validate all options before generating or exporting any key material.
            cancellationToken.ThrowIfCancellationRequested();
            var error = Algorithm != "ES256" ? "Unsupported algorithm. Use ES256."
                : Format is not ("pem" or "json") ? "Unsupported output format. Use pem or json."
                : null;
            if (error != null) {
                await environment.Err.WriteLineAsync(error);
                return Errors.ERROR_INVALID_ARGUMENTS;
            }

            // Write the key pair to stdout and keep diagnostics separate.
            try {
                cancellationToken.ThrowIfCancellationRequested();
                var representation = GenerateRepresentation();
                await environment.Out.CreateTextWriter().WriteLineAsync(representation.AsMemory(), cancellationToken);
                return 0;
            } catch (IOException) {
                await environment.Err.WriteLineAsync("Could not write key output.");
                return Errors.ERROR_GENERIC;
            } catch (CryptographicException) {
                await environment.Err.WriteLineAsync("Could not generate or export the requested key pair.");
                return Errors.ERROR_GENERIC;
            }
        }

        // methods private
        private string GenerateRepresentation() {
            // Derive the ID from the same public DER encoded in the PEM, independent of the private key.
            using var key = ECDsa.Create(ECCurve.NamedCurves.nistP256);
            var publicKeyDer = key.ExportSubjectPublicKeyInfo();
            var publicKeyPem = PemEncoding.WriteString("PUBLIC KEY", publicKeyDer);
            var privateKeyPem = key.ExportPkcs8PrivateKeyPem() ;
            if (Format == "pem") return privateKeyPem == null ? publicKeyPem : privateKeyPem + "\n" + publicKeyPem;
            var keyId = "p256-" + Convert.ToHexStringLower(SHA256.HashData(publicKeyDer));
            return JsonSerializer.Serialize(new { algorithm = Algorithm, keyId, privateKeyPem, publicKeyPem }, JsonOptions);
        }
    }
}
