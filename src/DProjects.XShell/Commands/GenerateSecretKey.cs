using System.Security.Cryptography;
using System.Text.Json;

using DProjects.Commands;
using DProjects.Commands.Attributes;

namespace DProjects.XShell.Commands {

    // Provisions symmetric key material for cryptographic use.
    [Description("Generate a cryptographically secure symmetric key")]
    [Synopsis("xshell generate-secret-key [--length <bytes>]", "Generate a new symmetric key")]
    [Example("xshell generate-secret-key --length 64", "Generate a symmetric key from 64 random bytes")]
    public sealed class GenerateSecretKey(IEnvironment environment) : ICommand {

        // fields
        private static readonly JsonSerializerOptions JsonOptions = new() { WriteIndented = true };

        // props
        [Flag('l', "Number of random bytes (16 to 64)", "32")]
        public int Length { get; init; } = 32;

        // methods
        public async Task<int> ExecuteAsync(CancellationToken cancellationToken) {
            // Validate the byte length before generating key material.
            cancellationToken.ThrowIfCancellationRequested();
            if (Length is < 16 or > 64) {
                await environment.Err.WriteLineAsync("Supply an integer --length from 16 to 64 random bytes.");
                return Errors.ERROR_INVALID_ARGUMENTS;
            }

            // Keep the confidentiality warning separate from the JSON result.
            try {
                cancellationToken.ThrowIfCancellationRequested();
                var secretKey = Convert.ToBase64String(RandomNumberGenerator.GetBytes(Length));
                var json = JsonSerializer.Serialize(new { secretKey }, JsonOptions);
                await environment.Err.WriteLineAsync("Warning: Keep the generated secret key confidential.");
                await environment.Out.CreateTextWriter().WriteLineAsync(json.AsMemory(), cancellationToken);
                return 0;
            } catch (IOException) {
                await environment.Err.WriteLineAsync("Could not write secret key output.");
                return Errors.ERROR_GENERIC;
            } catch (CryptographicException) {
                await environment.Err.WriteLineAsync("Could not generate a secret key.");
                return Errors.ERROR_GENERIC;
            }
        }
    }
}
