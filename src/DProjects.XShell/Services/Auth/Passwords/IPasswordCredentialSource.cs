using System.Buffers.Binary;
using System.Security.Cryptography;
using Microsoft.AspNetCore.Cryptography.KeyDerivation;

namespace DProjects.XShell.Services.Auth.Passwords {

    /// <summary>Retrieves a password verifier for an exact identity subject.</summary>
    public interface IPasswordCredentialSource {
        ValueTask<PasswordCredential?> FindAsync(string subject, CancellationToken cancellationToken = default);
    }

    // Validates and stores a supported password verifier for a local identity.
    public sealed class PasswordCredential {

        // fields
        internal const int Iterations = 100_000;

        // ctor
        public PasswordCredential(string hash) {
            Span<byte> bytes = stackalloc byte[61];
            // Admit only the fixed-cost Identity V3 format emitted by the provisioning command.
            try {
                if (hash is not { Length: 84 } || !Convert.TryFromBase64String(hash, bytes, out var length) || length != bytes.Length ||
                    hash != Convert.ToBase64String(bytes) || bytes[0] != 1 ||
                    BinaryPrimitives.ReadUInt32BigEndian(bytes[1..]) != (uint)KeyDerivationPrf.HMACSHA512 ||
                    BinaryPrimitives.ReadUInt32BigEndian(bytes[5..]) != Iterations || BinaryPrimitives.ReadUInt32BigEndian(bytes[9..]) != 16) {
                    throw new ArgumentException("Expected a supported ASP.NET Core Identity V3 password hash.", nameof(hash));
                }
            } finally {
                CryptographicOperations.ZeroMemory(bytes);
            }
            Hash = hash;
        }

        // props
        internal string Hash { get; }
    }
}
