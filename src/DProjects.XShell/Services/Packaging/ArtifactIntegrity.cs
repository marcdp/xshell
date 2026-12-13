using System.Security.Cryptography;

namespace DProjects.XShell.Services.Packaging {

    // Computes and validates the SHA-256 integrity values used for production artifacts.
    internal static class ArtifactIntegrity {

        // fields
        private const string Prefix = "sha256-";

        // methods
        internal static string Compute(ReadOnlySpan<byte> bytes) {
            // Hash the artifact bytes before publishing their integrity value.
            return Encode(SHA256.HashData(bytes));
        }
        internal static async Task<string> ComputeFileAsync(string path, CancellationToken cancellationToken) {
            // Hash the artifact stream without loading a ZIP into memory.
            await using var stream = File.OpenRead(path);
            return Encode(await SHA256.HashDataAsync(stream, cancellationToken));
        }
        internal static string FromInventoryHash(string hash) {
            // Encode the binary digest recorded in the canonical file inventory.
            if (!RepositoryIndexBuilder.IsValidGenerationHash(hash)) throw new InvalidOperationException("Invalid canonical file SHA-256 hash.");
            return Encode(Convert.FromHexString(hash));
        }
        internal static bool IsValid(string? value) {
            // Require exactly one full SHA-256 digest in its canonical padded Base64 form.
            if (value is not { Length: 51 } || !value.StartsWith(Prefix, StringComparison.Ordinal)) return false;
            Span<byte> digest = stackalloc byte[SHA256.HashSizeInBytes];
            return Convert.TryFromBase64Chars(value.AsSpan(Prefix.Length), digest, out var length) &&
                length == digest.Length && value == Encode(digest);
        }

        // methods private
        private static string Encode(ReadOnlySpan<byte> digest) {
            // Format the SHA-256 digest for use by Fetch integrity.
            return Prefix + Convert.ToBase64String(digest);
        }
    }
}
