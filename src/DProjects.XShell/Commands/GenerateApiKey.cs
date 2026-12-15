using System.Buffers.Text;
using System.Globalization;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;

using DProjects.Commands;
using DProjects.Commands.Attributes;

namespace DProjects.XShell.Commands {

    // Provisions an API key secret and the verifier used to enroll it.
    [Description("Generate an API key secret and its SHA-256 verifier")]
    [Synopsis("xshell generate-api-key [--length <bytes>]", "Generate a new API key")]
    [Example("xshell generate-api-key --length 48", "Generate an API key from 48 random bytes")]
    public sealed class GenerateApiKey(IEnvironment environment) : ICommand {

        // fields
        private static readonly JsonSerializerOptions JsonOptions = new() { WriteIndented = true };

        // props
        [Flag('l', "Number of random bytes (16 to 64)", "32")]
        public int Length { get; init; } = 32;

        // methods
        public async Task<int> ExecuteAsync(CancellationToken cancellationToken) {
            // Validate the byte length before generating a credential.
            cancellationToken.ThrowIfCancellationRequested();
            if (Length is < 16 or > 64) {
                await environment.Err.WriteLineAsync("Supply an integer --length from 16 to 64 random bytes.");
                return Errors.ERROR_INVALID_ARGUMENTS;
            }
            // Keep the confidentiality warning separate from the JSON result.
            try {
                cancellationToken.ThrowIfCancellationRequested();
                var secret = Base64Url.EncodeToString(RandomNumberGenerator.GetBytes(Length));
                var hash = Convert.ToHexStringLower(SHA256.HashData(Encoding.UTF8.GetBytes(secret)));
                var json = JsonSerializer.Serialize(new { secret, hash }, JsonOptions);
                await environment.Out.CreateTextWriter().WriteLineAsync(json.AsMemory(), cancellationToken);
                return 0;
            } catch (IOException) {
                await environment.Err.WriteLineAsync("Could not write API key output.");
                return Errors.ERROR_GENERIC;
            } catch (CryptographicException) {
                await environment.Err.WriteLineAsync("Could not generate an API key.");
                return Errors.ERROR_GENERIC;
            }
        }
    }
}
